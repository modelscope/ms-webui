// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Bot, ChevronDown, ChevronLeft, Code, Download, FileText, Pause, Play, PowerOff, Save, Settings2, Square, Terminal, TriangleAlert, Workflow } from 'lucide-react';
import { stringify as stringifyYaml } from 'yaml';
import { NodeCanvas } from './NodeCanvas';
import { NodePalette } from './NodePalette';
import { NodeInspector } from './NodeInspector';
import type { InspectorTab } from './NodeInspector';
import { FlowAssistant } from './FlowAssistant';
import type { RunState } from './FlowAssistant';
import type { AiAction } from './aiAssist';
import { NODE_TYPES, NODE_W, findPort, findPortOf, nodeDefOf, nodeDisplayName, nodeLabel, paramsOf, serializeNodeParams } from './nodeTypes';
import type { TFn } from './nodeTypes';
import type { GraphEdge, GraphFrame, GraphNode } from './nodeTypes';
import { useT } from '@/i18n';
import { DEFAULT_PRESET, PRESETS, buildPreset, clonePreset, type TrainType } from './presets';
import { getWorkflowLog, getWorkflowSession, getWorkflowSessionByKey, pauseWorkflowRun, prewarmWorkflowSession, releaseWorkflowSession, resumeWorkflowRun, startWorkflowRun, stopWorkflowRun } from '../../api/workflow';
import type { WorkflowEvent, WorkflowResourceDecl, WorkflowRunSubmission, WorkflowSessionSnapshot } from '../../api/workflow';
import { createFlow, getFlow, saveFlow } from '../../api/flows';
import type { FlowGraph } from '../../api/flows';
import { upgradeWorkflowGraph } from '../../api/workflow';
import type { WorkflowNodeDecl, WorkflowUpgradePreview } from '../../api/workflow';
import { listModels, listMsModels, mergeMsModels, type ModelConfig } from '../../api/models';

import { CodeBlock } from '@/components/CodeBlock';
import { LogViewer } from '@/components/LogViewer';
import { Hint } from '@/components/Hint';
import { SegmentedControl } from '@/components/FormField';
import { EMPTY_GPU_SELECTION, GpuPicker, type GpuSelection } from '@/components/GpuPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { contentHeight } from '@/layout/metrics';
import { useSettings } from '@/settings/SettingsContext';
import { useRemoteModels } from '@/hooks/useRemoteListing';
import { MODULES } from '@/theme/modules';

/** Name each node so it can be referenced in YAML and code. A numeric suffix is added only when the type repeats — a single loss is named loss, not loss_1. */
function stepNames(nodes: GraphNode[]): Map<string, string> {
  const seen: Record<string, number> = {};
  return new Map(
    nodes.map((n) => {
      seen[n.type] = (seen[n.type] ?? 0) + 1;
      return [n.id, seen[n.type] > 1 ? `${n.type}_${seen[n.type]}` : n.type];
    }),
  );
}

/** Upstream names of a node. YAML needs: and code needs= share this */
function upstream(edges: GraphEdge[], nameOf: Map<string, string>, id: string): string[] {
  return edges
    .filter((e) => e.to === id)
    .map((e) => nameOf.get(e.from))
    .filter((n): n is string => !!n);
}

/** Pure semantics of landing an edge: an input accepts one wire, reconnect replaces it; many ports are the exception (multiple wires = multiple slots; the slot is the consumer-side param name, initially named after the source node id and editable in the inspector, same semantics as the backend explicit upgrader's name_slot). Shared by hand-drawn wires and AI proposals; the node table comes from the caller — when the AI lands a new node, the table already contains it so the many check sees the new node's ports. */
function appendEdge(
  es: GraphEdge[], allNodes: GraphNode[],
  from: string, fromPort: string, to: string, toPort: string, id: string,
): GraphEdge[] {
  const many = findPortOf(allNodes.find((n) => n.id === to), toPort, 'in')?.many ?? false;
  const kept = many ? es : es.filter((e) => !(e.to === to && e.toPort === toPort));
  if (es.some((e) => e.from === from && e.fromPort === fromPort && e.to === to && e.toPort === toPort)) {
    return es;
  }
  const slot = many ? from : undefined;
  return [...kept, { id, from, fromPort, to, toPort, ...(slot ? { slot } : {}) }];
}

/* GraphUpgrade copy (declaration form) -> canvas author format. params dict -> NodeParam[] (panel values are always text; objects/arrays go through JSON — inverse of the serializeGraph boundary); edge field names match the python declaration; coordinates are presentational only: old ids keep position, upgrade-inserted nodes line up under the main chain for the user to drag. */
function canvasNodesFromDeclaration(
  declNodes: WorkflowNodeDecl[],
  original: GraphNode[],
): GraphNode[] {
  const positionOf = (id: string, index: number): { x: number; y: number } => {
    const prior = original.find((n) => n.id === id);
    if (prior) return { x: prior.x, y: prior.y };
    return { x: 262, y: 900 + 130 * index };
  };
  return declNodes.map((n, index) => {
    const prior = original.find((m) => m.id === n.id);
    const { x, y } = positionOf(n.id, index);
    return {
      id: n.id, type: n.type, x, y, status: 'idle' as const,
      params: Object.entries(n.params ?? {}).map(([label, value]) => ({
        label,
        value: value === null || value === undefined
          ? ''
          : typeof value === 'object' ? JSON.stringify(value) : String(value),
        ptype: NODE_TYPES[n.type]?.params.find((p) => p.label === label)?.ptype,
      })),
      ...(n.code ? { code: n.code } : {}),
      /* Custom names live only on the canvas (not in the declaration): carried over from old nodes on upgrade rebuild */
      ...(prior?.name ? { name: prior.name } : {}),
    };
  });
}

function canvasEdgesFromDeclaration(declEdges: NonNullable<WorkflowUpgradePreview['candidate']>['edges']): GraphEdge[] {
  return declEdges.map((e) => ({
    id: e.id ?? `${e.source}:${e.source_port}-${e.target}:${e.target_port}`,
    from: e.source,
    fromPort: e.source_port,
    to: e.target,
    toPort: e.target_port,
    ...(e.slot ? { slot: e.slot } : {}),
  }));
}

function canvasFramesFromDeclaration(
  declFrames: NonNullable<WorkflowUpgradePreview['candidate']>['frames'],
  original: GraphFrame[],
): GraphFrame[] {
  return (declFrames ?? []).map((f) => {
    const prior = original.find((g) => g.id === f.id);
    return {
      id: f.id,
      label: (f.name || 'wf.frameTrainLoop') as GraphFrame['label'],
      x: prior?.x ?? 222,
      y: prior?.y ?? -40,
      w: prior?.w ?? 1560,
      h: prior?.h ?? 760,
      memberIds: [...(f.members ?? [])],
    };
  });
}

/** Graph -> YAML. The graph is the single source of truth; YAML and code are generated from it */
function graphToYaml(
  nodes: GraphNode[],
  edges: GraphEdge[],
  frames: GraphFrame[],
  name: string,
  t: TFn,
): string {
  const nameOf = stepNames(nodes);
  const lines = [
    '# workflow.yaml —— 图形编辑器的序列化产物（定义，可反复运行）',
    `name: ${name}`,
  ];
  /* Loop frames are only visual groups on the canvas, so they become comments in YAML */
  frames.forEach((f) => {
    lines.push(`# ${t(f.label)}：${f.note ? t(f.note) : ''}`);
  });
  lines.push('steps:');
  nodes.forEach((n) => {
    const def = NODE_TYPES[n.type];
    const needs = upstream(edges, nameOf, n.id);
    lines.push(`  - id: ${nameOf.get(n.id)}`);
    lines.push(`    run: ${n.type}`);
    if (needs.length) lines.push(`    needs: [${needs.join(', ')}]`);
    if (def.lockedPorts) lines.push('    locked: true  # 连线不允许改，只能改参数');
    paramsOf(n).forEach((p) => lines.push(`    ${p.label}: ${p.value}`));
    /* Code nodes: carry the snippet verbatim, otherwise only a type name remains */
    const code = n.code ?? def.code;
    if (code) {
      lines.push('    code: |');
      code.split('\n').forEach((l) => lines.push(`      ${l}`));
    }
  });
  return lines.join('\n');
}

function graphToCode(nodes: GraphNode[], edges: GraphEdge[], name: string): string {
  const nameOf = stepNames(nodes);
  const out = [
    '# 由 workflow.yaml 生成（generated）',
    '# 手改本文件后，图形与代码将不再一致，UI 会给出提示',
    'from swift.workflow import Workflow',
    '',
  ];
  /* Code node function bodies are defined first so later assembly statements can reference them */
  nodes.forEach((n) => {
    const code = n.code ?? NODE_TYPES[n.type].code;
    if (!code) return;
    out.push(`# 代码节点 ${nameOf.get(n.id)}`, code, '');
  });
  out.push(`wf = Workflow("${name}")`);
  nodes.forEach((n) => {
    const needs = upstream(edges, nameOf, n.id);
    const args = needs.length ? `needs=[${needs.join(', ')}]` : '';
    out.push(`${nameOf.get(n.id)} = wf.${n.type}(${args})`);
  });
  out.push('', 'if __name__ == "__main__":', '    wf.run()');
  return out.join('\n');
}

type ViewKey = 'graph' | 'yaml' | 'code';

const VIEWS = [
  { value: 'graph', labelKey: 'wf.viewGraph' },
  { value: 'yaml', labelKey: null },
  { value: 'code', labelKey: 'wf.viewCode' },
] as const;

/** Workflow editor with graph / YAML / code views; the graph is the source of truth. Graph edits regenerate YAML and code; a fingerprint mismatch after manual code edits shows an inconsistency prompt and further graph edits ask fork or overwrite. No code -> graph parsing. */
export function WorkflowEditorPage() {
  const mod = MODULES.workflow;
  const { settings, update, mode } = useSettings();
  const { t } = useT();
  const navigate = useNavigate();
  /** Experiment id on the route (/workflow/:id/edit). /workflow/new has none: the scaffold is the initial canvas and the first record is written on save */
  const { id: flowId } = useParams();
  const [view, setView] = useState<ViewKey>('graph');
  const [preset, setPreset] = useState(DEFAULT_PRESET);
  /** Training type of the scaffold: switching either rebuilds the whole graph (LoRA: one model, reference = policy with adapter disabled; full: a separate frozen reference) */
  const [trainType, setTrainType] = useState<TrainType>('lora');
  const [graph, setGraph] = useState(() => clonePreset(DEFAULT_PRESET));
  /** Experiment name: shown in the list and used as the persisted name. Empty falls back to the source scaffold's name (reflected in the placeholder) */
  const [flowName, setFlowName] = useState('');
  /* Experiment just created in this instance: no need to re-read the freshly written graph from storage on route jump */
  const createdLocally = useRef(false);
  /** Whether the saved experiment finished loading: no autosave writes before it completes — GpuPicker auto-checks the first free GPU on mount, and a write before the getFlow backfill would overwrite the user's last GPU choice */
  const flowLoaded = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [codeDirty, setCodeDirty] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** Right inspector panel: open state + current tab. The tab is decided by the entry point on the node */
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('params');
  const [assistantOpen, setAssistantOpen] = useState(false);
  /* Editor-page AI session (shared by the graph drawer and node panel): the model list is fetched once on mount, the column is user-chosen; the session anchor is fixed per flow experiment (wf-<flowId>) so reopening the canvas resumes the conversation. Single assistant stream (history is model-independent, fixed '*' bucket). Unsaved experiments (no flowId) create a temporary session on first send. */
  const [modelConfigs, setModelConfigs] = useState<ModelConfig[]>([]);
  const [aiModel, setAiModel] = useState('');
  /* Same source as the chat page: with an MS token configured, the official default model is prepended to the list and sends carry the token for auth (they are not in models.json; the server checks the default list via the x-swift-api-key header) */
  const msToken = settings.msToken;
  const [msModelIds, setMsModelIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    void (async () => {
      try {
        const [configs, ms] = await Promise.all([
          listModels(),
          msToken ? listMsModels({ apiKey: msToken }).catch(() => null) : Promise.resolve(null),
        ]);
        setMsModelIds(new Set((ms?.models ?? []).map((m) => m.model)));
        /* Merge manually added MS inference entries with the popularity list, deduplicated */
        const merged = mergeMsModels(ms, configs);
        setModelConfigs(merged);
        setAiModel((prev) => prev || ms?.default || merged[0]?.id || '');
      } catch {
        /* Model list unreachable: the AI panel shows no available model and send falls back to the offline script */
      }
    })();
  }, [msToken]);
  /* Model selection is global memory: restore the last choice after settings load (only if still in the list); this page writes back via onModelChange so all assistants share it */
  useEffect(() => {
    if (settings.aiModel && modelConfigs.some((c) => c.id === settings.aiModel)) {
      setAiModel(settings.aiModel);
    }
  }, [settings.aiModel, modelConfigs]);
  const aiBaseConv = flowId ? `wf-${flowId}` : '';
  const aiModelOptions = modelConfigs.map((m) => ({ value: m.id, label: m.id }));
  const aiApiKey = msModelIds.has(aiModel) ? msToken : undefined;
  const [runState, setRunState] = useState<RunState>('idle');
  /** Current resident session id (key of the vite session table). Kept after a run ends: the output page's preview targets this session (run_end carries no outputs); only discarded on example switch. */
  const [runId, setRunId] = useState<string | null>(null);
  /** Pending upgrade proposal for an old graph (copy produced after reading a pre-v5 flow): until confirmed the canvas shows the original graph with run entries disabled; while pending items remain, confirmation only exposes readable unknown nodes and never silently replaces user code. */
  const [upgradeOffer, setUpgradeOffer] = useState<WorkflowUpgradePreview | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  /** Run log: fetched with the state; on failure this is the only place to see why */
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** Pending submit target node ('' = whole graph): during session cold start HTTP has not returned and node lights (polling-driven) have not started — the clicked node gets a spinner and a log placeholder so it does not look unclicked */
  const [submitTarget, setSubmitTarget] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const activeRun = useRef<WorkflowRunSubmission | null>(null);
  const [activeEdges, setActiveEdges] = useState<string[] | null>(null);
  const [usedEdges, setUsedEdges] = useState<string[]>([]);
  /** Single in-flight poll; the generation counter invalidates responses sent before a graph switch. */
  const pollRef = useRef<number | undefined>(undefined);
  const pollGeneration = useRef(0);
  const stopPoll = () => {
    pollGeneration.current += 1;
    if (pollRef.current !== undefined) {
      clearTimeout(pollRef.current);
      pollRef.current = undefined;
    }
  };
  useEffect(() => stopPoll, []);

  /* Load the experiment by route :id: the scaffold is only the initial state; the experiment itself (canvas + name) comes from the flows store and survives refresh. The default canvas is shown before loading completes and then replaced wholesale — a brief flash on first mount of a saved experiment in exchange for not drawing a loading state. */
  useEffect(() => {
    if (!flowId || createdLocally.current) {
      /* Experiment just created in this instance: the graph is already in state (just written), no re-read; autosave passes through */
      if (flowId) flowLoaded.current = true;
      createdLocally.current = false;
      return;
    }
    flowLoaded.current = false;
    let cancelled = false;
    void (async () => {
      try {
        const flow = await getFlow(flowId);
        if (cancelled) return;
        setFlowName(flow.name);
        /* Historical graph older than the current version (missing version counts as v4): go through the backend upgrade service for a copy rather than treating label/value edit state as an execution declaration — declaration conversion lives in the backend normalizeGraph. */
        const rawVersion = typeof flow.graph.version === 'number' && Number.isInteger(flow.graph.version)
          ? flow.graph.version : 4;
        if (rawVersion < 6) {
          try {
            const preview = await upgradeWorkflowGraph({ ...flow.graph, version: rawVersion });
            if (cancelled) return;
            if ('error' in preview) {
              toast.error(t('wf.upgradeFailed', { detail: preview.error }));
            } else {
              setUpgradeOffer(preview);
              setUpgradeOpen(true);
            }
          } catch (error) {
            if (!cancelled) toast.error(String(error));
          }
        }
        /* The graph state is shaped as Preset (canvas triple + scaffold meta): only swap the triple. version records the canvas's real declaration version — save/submit write it back before the upgrade copy is applied, so re-reading triggers the upgrade again and the fallback is not burned by a version stamp. */
        setGraph((g) => ({
          ...g,
          version: rawVersion,
          nodes: Array.isArray(flow.graph.nodes) ? (flow.graph.nodes as GraphNode[]) : [],
          edges: Array.isArray(flow.graph.edges) ? (flow.graph.edges as GraphEdge[]) : [],
          frames: Array.isArray(flow.graph.frames) ? (flow.graph.frames as GraphFrame[]) : [],
        }));
        reseedSeq(
          Array.isArray(flow.graph.nodes) ? (flow.graph.nodes as GraphNode[]) : [],
          Array.isArray(flow.graph.edges) ? (flow.graph.edges as GraphEdge[]) : [],
          Array.isArray(flow.graph.frames) ? (flow.graph.frames as GraphFrame[]) : [],
        );
        const p = PRESETS.find((x) => x.key === flow.preset);
        if (p) setPreset(p);
        setFitSignal((s) => s + 1);
        flowLoaded.current = true;
        /* The resource page backfills from the persisted declaration: GPU selection persists with the experiment across restarts. Record the source so session snapshot backfill no longer overrides it (the snapshot is the stale declaration of the last run). */
        const res = flow.graph.resource;
        if (res?.mode === 'cluster') {
          setGpuSel({ ...EMPTY_GPU_SELECTION, mode: 'cluster', count: res.cluster_gpus });
          setClusterAddress(res.cluster_address ?? '');
          resourceFromGraph.current = true;
        } else if (res?.mode === 'remote' && res.server_url) {
          setGpuSel({
            ...EMPTY_GPU_SELECTION, mode: 'remote',
            serverUrl: res.server_url, serverApiKey: res.server_api_key ?? '',
          });
          resourceFromGraph.current = true;
        } else if (res?.mode === 'local' && Array.isArray(res.cards)) {
          setGpuSel({ ...EMPTY_GPU_SELECTION, mode: 'local', cards: res.cards });
          resourceFromGraph.current = true;
        }
        /* Take over the session once the canvas is in place: setNodes restore must land on the loaded nodes */
        restoreSession(flowId);
      } catch (error) {
        if (!cancelled) toast.error(String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flowId]);

  /* Unsaved edits (/workflow/new): take over the session keyed by the current scaffold key (switching scaffold changes the key, same path) */
  useEffect(() => {
    if (flowId) return;
    restoreSession(preset.key);
  }, [flowId, preset.key]);
  /** Bump to re-fit the canvas; used when switching examples */
  const [fitSignal, setFitSignal] = useState(0);
  const seq = useRef(100);
  /* After a wholesale graph replacement (loading a saved experiment / upgrade copy / scaffold switch), continue the id counter past the largest numeric suffix in the graph: seq starts at 100, and an existing graph with n100 would collide on reopen (observed: a new model_forward sharing id n100, new edges bound to the ambiguous id). n/e/f ids share one counter. */
  const reseedSeq = (ns: GraphNode[], es: GraphEdge[], fs: GraphFrame[]) => {
    let max = 99;
    for (const id of [...ns.map((n) => n.id), ...es.map((e) => e.id), ...fs.map((f) => f.id)]) {
      const m = /^[a-z](\d+)$/.exec(id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    seq.current = max + 1;
  };
  /** The canvas writes the viewport center here so palette-added nodes land in view */
  const viewCenter = useRef({ x: 380, y: 260 });

  const { nodes, edges, frames = [] } = graph;
  const selectedNode = nodes.find((n) => n.id === selected) ?? null;
  /** Experiment name shared by display and serialization: the user's name wins, falling back to the source scaffold's name */
  const displayName = flowName.trim() || t(preset.label);
  const setNodes = (fn: (ns: GraphNode[]) => GraphNode[]) =>
    setGraph((g) => ({ ...g, nodes: fn(g.nodes) }));
  const setEdges = (fn: (es: GraphEdge[]) => GraphEdge[]) =>
    setGraph((g) => ({ ...g, edges: fn(g.edges) }));

  const yaml = useMemo(
    () => graphToYaml(nodes, edges, frames, displayName, t),
    [nodes, edges, frames, displayName, t],
  );
  const code = useMemo(() => graphToCode(nodes, edges, displayName), [nodes, edges, displayName]);

  /** Floating global config: resource page (local GPU pick / cluster address + GPU count), entering the declaration's resource section */
  const [gpuSel, setGpuSel] = useState<GpuSelection>(EMPTY_GPU_SELECTION);
  const [clusterAddress, setClusterAddress] = useState('');
  /** The resource declaration has been backfilled from the persisted graph: the session snapshot's stale declaration no longer overrides it (see the load effect) */
  const resourceFromGraph = useRef(false);
  /* Remote resource: the models the server can train become suggestions of the model node's id field.
     Endpoint follows the run declaration (the picker's server_url, else the settings default); in expo
     mode the visitor's token must be present - it is sent per request and never stored server-side. */
  const remoteSessionToken = msToken && msToken !== '***' ? msToken : '';
  const remoteModels = useRemoteModels(
    gpuSel.mode === 'remote' && (mode !== 'expo' || !!remoteSessionToken),
    { token: remoteSessionToken, base: gpuSel.serverUrl.trim() || settings.serverBaseUrl },
  );

  /** The single conversion for resource page declarations, shared by run submit (serializeGraph) and save (graphOut) */
  const resourceDecl = (): WorkflowResourceDecl => gpuSel.mode === 'cluster'
    ? { mode: 'cluster', cluster_address: clusterAddress.trim(), cluster_gpus: gpuSel.count ?? 1 }
    : gpuSel.mode === 'remote'
      ? { mode: 'remote', server_url: gpuSel.serverUrl.trim(), server_api_key: gpuSel.serverApiKey.trim() }
      : { mode: 'local', cards: gpuSel.cards };

  /* Demo-mode lock: the local tier is entirely unselectable (the server-side tier guard rejects it too); a local declaration restored from the persisted graph or a session snapshot converges to the cluster tier on mount. Depends only on mode, so convergence is one-shot — later manual switches are not pulled back. */
  useEffect(() => {
    if (mode === 'expo') {
      setGpuSel((s) => (s.mode === 'local' ? { ...s, mode: 'cluster' } : s));
    }
  }, [mode]);

  /** Persisted form of the canvas triple + resource declaration (no frames key when empty; version is the canvas's real version — an unupgraded old graph is saved back still old so the upgrade flow takes over again on re-read instead of being stamped v5) */
  const graphOut = (): FlowGraph => ({
    version: graph.version ?? 6,
    /* Run lights are runtime state, not graph structure: always stripped to idle on persist, no stale lights after refresh/restart */
    nodes: nodes.map((n) => ({ ...n, status: 'idle' as const })),
    edges,
    ...(frames.length ? { frames } : {}),
    /* GPU / cluster declarations persist with the experiment: backfilled on re-entering the editor, independent of the session being alive */
    resource: resourceDecl(),
  });

  /* Autosave: debounce 1s after canvas structure changes, then write back to the flows store (saved experiments only; /workflow/new keeps 'first record on save' semantics). The structure fingerprint strips run lights — light changes do not trigger writes; while an upgrade proposal is pending the canvas is the original placeholder and is not written. Manual save and pre-run save keep their immediate paths; this only covers 'edited, forgot to save, lost on refresh'. */
  const structuralKey = useMemo(
    () => JSON.stringify({ nodes: nodes.map(({ status, ...rest }) => rest), edges, frames, resource: resourceDecl() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, edges, frames, gpuSel, clusterAddress],
  );
  useEffect(() => {
    if (!flowId || upgradeOffer || !flowLoaded.current) return;
    const name = flowName.trim();
    const handle = window.setTimeout(() => {
      saveFlow(flowId, { ...(name ? { name } : {}), graph: graphOut() })
        .catch((error) => toast.error(String(error)));
    }, 1000);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structuralKey, flowName, flowId, upgradeOffer, gpuSel, clusterAddress]);

  /* Save experiment: write canvas + name back to the flows store. Routes with :id overwrite directly; /workflow/new (no id) creates a new record and redirects in place to its edit URL — the same instance keeps editing, and saves settle on overwrite. */
  /* Share: export the YAML project file (import lives on the workflow list page next to 'new workflow'). Uses the full graphOut form (coordinates / port sides / slots / loop frames) for a complete round-trip; the run-definition YAML (preview tab) is for the python session, has no canvas geometry, and is not for sharing. */
  const exportYamlFile = async () => {
    const text = stringifyYaml({ name: displayName, ...graphOut() });
    const fileName = `${displayName.replace(/[\\/:*?"<>|]/g, '_')}.yaml`;
    /* Prefer the File System Access API: native save dialog where the user picks file name and directory (Chromium). Cancelling (AbortError) ends here with no download; unsupported environments (Firefox/Safari/non-secure context) fall back to direct download. */
    const picker = (window as unknown as {
      showSaveFilePicker?: (opts: {
        suggestedName?: string;
        types?: { description?: string; accept: Record<string, string[]> }[];
      }) => Promise<{
        createWritable: () => Promise<{ write: (d: string) => Promise<void>; close: () => Promise<void> }>;
      }>;
    }).showSaveFilePicker;
    if (picker) {
      let handle: Awaited<ReturnType<NonNullable<typeof picker>>>;
      try {
        handle = await picker.call(window, {
          suggestedName: fileName,
          types: [{ description: 'YAML', accept: { 'application/x-yaml': ['.yaml'] } }],
        });
      } catch {
        return;
      }
      try {
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        toast.success(t('wf.exportedToast', { name: fileName }));
      } catch (error) {
        toast.error(String(error));
      }
      return;
    }
    const blob = new Blob([text], { type: 'application/x-yaml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };
  const saveFlowNow = () => {
    const name = flowName.trim();
    if (flowId) {
      saveFlow(flowId, { ...(name ? { name } : {}), graph: graphOut() })
        .then(() => toast.success(t('wf.savedToast')))
        .catch((error) => toast.error(String(error)));
      return;
    }
    createFlow(graphOut(), { name: name || t(preset.label), preset: preset.key })
      .then((id) => {
        createdLocally.current = true;
        navigate(`/workflow/${id}/edit`, { replace: true });
        toast.success(t('wf.savedToast'));
      })
      .catch((error) => toast.error(String(error)));
  };

  /* Apply the upgrade copy: the editing state is replaced only after confirmation. Coordinates / frame geometry are presentational; old nodes keep position. While pending items remain the copy still has unknown-type nodes, rendered as fallback cards, and the session-side declaration validation gates the run — the user handles them and saves again. Replacing does not auto-persist: saving stays explicit. */
  const acceptUpgrade = () => {
    if (!upgradeOffer) return;
    const upNodes = canvasNodesFromDeclaration(upgradeOffer.candidate.nodes, graph.nodes);
    const upEdges = canvasEdgesFromDeclaration(upgradeOffer.candidate.edges);
    const upFrames = canvasFramesFromDeclaration(upgradeOffer.candidate.frames, graph.frames ?? []);
    setGraph((g) => ({
      ...g,
      version: upgradeOffer.candidate.version,
      nodes: upNodes,
      edges: upEdges,
      frames: upFrames,
    }));
    reseedSeq(upNodes, upEdges, upFrames);
    setUpgradeOffer(null);
    setUpgradeOpen(false);
    setFitSignal((s) => s + 1);
    toast.success(t('wf.upgradeApplied'));
  };

  /** Switch example: replace the whole graph and re-fit (a running run does not follow — its artifacts stay in its own run dir) */
  const loadPreset = (key: string, train: TrainType = trainType) => {
    const p = buildPreset(key, train);
    setTrainType(train);
    stopPoll();
    activeRun.current = null;
    submittingRef.current = false;
    setSubmitting(false);
    setRunId(null);
    setActiveEdges(null);
    setUsedEdges([]);
    setPreset(p);
    const fresh = clonePreset(p);
    setGraph(fresh);
    reseedSeq(fresh.nodes, fresh.edges, fresh.frames ?? []);
    setSelected(null);
    setInspectorOpen(false);
    setRunState('idle');
    setLogLines([]);
    setLogOpen(false);
    setCodeDirty(false);
    setFitSignal((s) => s + 1);
    toast.success(t('wf.presetLoaded', { name: t(p.label) }), { description: t(p.desc) });
  };

  /** Every graph change goes through here: when code has been manually edited, ask fork or overwrite first */
  const guard = (fn: () => void) => {
    if (codeDirty) {
      setConfirmOpen(true);
      return;
    }
    fn();
  };

  const addNode = (typeKey: string, x: number, y: number) =>
    guard(() => {
      const id = `n${seq.current++}`;
      setNodes((ns) => [...ns, { id, type: typeKey, x, y, status: 'idle' }]);
      setSelected(id);
    });

  /** Add a node at the center of the current viewport. Used by the palette and AI 'add a node'. Half the node width/height is subtracted because the drop point is the top-left corner. */
  const addAtViewCenter = (typeKey: string) =>
    addNode(typeKey, viewCenter.current.x - NODE_W / 2, viewCenter.current.y - 60);

  const duplicate = (id: string) =>
    guard(() => {
      const src = nodes.find((n) => n.id === id);
      if (!src) return;
      const nid = `n${seq.current++}`;
      setNodes((ns) => [...ns, { ...src, id: nid, x: src.x + 34, y: src.y + 34, status: 'idle' }]);
      setSelected(nid);
      toast.success(t('wf.duplicated'));
    });

  /* Flip the orientation of a sequential port pair: forward after-left/then-right (flow crosses left to right), reversed then-left/after-right (right to left) — the segment under the loop closes the loop after reversal. Only nodes with CTRL ports can flip; flipping a reversed node restores the default. */
  const flipNode = (id: string) =>
    guard(() => {
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== id) return n;
          const def = NODE_TYPES[n.type];
          if (![...(def?.inputs ?? []), ...(def?.outputs ?? [])].some((p) => p.type === 'CTRL')) return n;
          const flipped = n.portSides?.after === 'right' && n.portSides?.then === 'left';
          return flipped ? { ...n, portSides: undefined } : { ...n, portSides: { after: 'right', then: 'left' } };
        }),
      );
    });

  /* Custom component name: empty clears it (falls back to the default type name). Display only — YAML/code step names still derive from type, so renaming produces no structural diff. */
  const renameNode = (id: string, name: string) =>
    guard(() => {
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== id) return n;
          const v = name.trim();
          const next = { ...n };
          if (v) next.name = v;
          else delete next.name;
          return next;
        }),
      );
    });

  const remove = (id: string) =>
    guard(() => {
      setNodes((ns) => ns.filter((n) => n.id !== id));
      setEdges((es) => es.filter((e) => e.from !== id && e.to !== id));
      /* Member-driven frames: deleting a node removes it from members; a loop frame needs at least two members, else it disbands */
      setGraph((g) => ({
        ...g,
        frames: (g.frames ?? [])
          .map((f) => (f.memberIds ? { ...f, memberIds: f.memberIds.filter((m) => m !== id) } : f))
          .filter((f) => !f.memberIds || f.memberIds.length >= 2),
      }));
      setSelected(null);
    });

  const connect = (from: string, fromPort: string, to: string, toPort: string) =>
    guard(() => {
      setEdges((es) => appendEdge(es, nodes, from, fromPort, to, toPort, `e${seq.current++}`));
      /* A frame forms when the iteration edge closes, same rule for three iterator kinds: streaming (driver/challenger flow to the scoring chain), offline (loader batch to encode — the dataset is declared outside the frame, the loader is the iterator inside) and synchronous generation (loader batch to generate). Dragging out of an iterator alone does not create a frame — the loop cannot close until the consumer lands, so the frame follows the edge. Members are collected along data edges inside the loop (lifecycle-based, new components follow automatically). */
      const fromType = nodes.find((n) => n.id === from)?.type;
      const toType = nodes.find((n) => n.id === to)?.type;
      const streaming = (fromType === 'streaming_driver' || fromType === 'challenger') && toPort !== 'after';
      /* Offline: closes the loop when the loader batch flows to any per-batch stage (train_step / model_forward, ...) */
      const offline = fromType === 'dataloader' && !!toType
        && NODE_TYPES[toType]?.lifecycle === 'Stage';
      const colocate = fromType === 'dataloader' && toType === 'generate' && toPort === 'prompts';
      if (streaming || offline || colocate) {
        setGraph((g) => {
          /* Target already in a loop frame: no second frame (members shared across frames are rejected by python validation) */
          if ((g.frames ?? []).some((f) => f.memberIds?.includes(to))) return g;
          const mids = streaming
            ? edges
                .flatMap((e) => (e.from === from && e.to !== to ? [e.to] : []).concat(e.to === from && (e.toPort === 'after' || e.toPort === 'prompts') ? [e.from] : []))
                .filter((id) => nodes.some((n) => n.id === id && nodeDefOf(n)?.lifecycle === 'Stage'))
            : [];
          /* Drop members already in another frame (e.g. connecting an already-framed driver to a new stage) — cross-frame sharing is a hard reject at submit and cannot be left to the user; if all are dropped, no frame is created (no 'loop closed' toast). */
          const owned = new Set((g.frames ?? []).flatMap((f) => f.memberIds ?? []));
          const members = [from, ...mids, to].filter((id) => !owned.has(id));
          if (!members.length) return g;
          return {
            ...g,
            frames: [
              ...(g.frames ?? []),
              {
                id: `f${seq.current++}`,
                label: 'wf.frameTrainLoop',
                note: streaming
                  ? 'wf.noteGrpo'
                  : colocate
                    ? 'wf.noteColocateAuto'
                    : 'wf.noteOfflineAuto',
                x: 222,
                y: -40,
                w: streaming || colocate ? 812 : 550,
                h: streaming || colocate ? 760 : 520,
                memberIds: members,
              },
            ],
          };
        });
        toast.success(t('wf.loopClosed'), { description: t('wf.loopClosedDesc') });
      }
    });

  /** Select a node: open the right panel. Only return to the params tab when the node actually changes; an unconditional reset would override the tab just set by openInspector — 'ask AI' on a node should open the AI page directly. With no selected node the panel simply does not render (selectedNode is empty), so inspectorOpen needs no extra write. */
  const selectNode = (id: string | null) => {
    setSelected(id);
    if (!id) return;
    if (id !== selected) setInspectorTab('params');
    setInspectorOpen(true);
  };

  const openInspector = (id: string, tab: InspectorTab) => {
    setSelected(id);
    setInspectorTab(tab);
    setInspectorOpen(true);
  };

  /** Canvas -> declaration JSON: params array to dict (label is the param name, aligned with registry ParamSpec.name), edge field names aligned with the python declaration format, loop frames to training frame declarations (members + the CTRL edges closing the loop registered as feedback — loops must be explicit; same-round data dependencies forming a cycle are rejected by validation). Carries facts only; closure completion and topology are computed in the python session. */
  const serializeGraph = () => {
    const typeOf = (id: string) => nodes.find((n) => n.id === id)?.type ?? '';
    const defOf = (id: string) => NODE_TYPES[typeOf(id)];
    /* Resource page declaration (GpuPicker top-left): local mode gives GPU indices (the session sets CUDA_VISIBLE_DEVICES and plans DeviceGroups accordingly), cluster mode gives the ray address + total GPU count. Carries facts only; an empty local GPU list is loudly rejected by the session (empty allocation = no GPU). */
    const resource: WorkflowResourceDecl = resourceDecl();
    return {
      version: graph.version ?? 6,
      /* Declaration identity follows the experiment (flow id): two experiments from the same preset each have their own session and declaration identity */
      workflow_id: flowId ?? preset.key,
      resource,
      nodes: nodes.map((n) => ({
        id: n.id,
        type: n.type,
        params: serializeNodeParams(n),
        ...(n.code ? { code: n.code } : {}),
      })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.from,
        source_port: e.fromPort,
        target: e.to,
        target_port: e.toPort,
        ...(e.slot ? { slot: e.slot } : {}),
      })),
      /* Only frames with members are submitted: member-less frames are purely visual (GraphFrame contract: no memberIds = manual-coordinate visual frame) and would be rejected by python with 'members must not be empty' — legacy empty frames (memberIds: []) are not carried either. */
      frames: frames
        .filter((f) => (f.memberIds ?? []).length > 0)
        .map((f) => {
        const members = f.memberIds ?? [];
        /* v3 frame contract: sources must list all Iterator members; consumers are all non-source members (covering every node with effects); budget_owner is the actual training node among them; feedback registers only CTRL loop edges returning to a source — data edges must never enter feedback (that would exempt a same-round dependency and break the graph). */
        const sources = members.filter((id) => defOf(id)?.lifecycle === 'Iterator');
        const consumers = members.filter((id) => defOf(id)?.lifecycle !== 'Iterator');
        const owner = consumers.find((id) => (defOf(id)?.effects ?? []).includes('train'));
        return {
          /* Frame identity is required: the backend FrameSpec demands a non-empty id (the session rejects empty identity). The canvas frame id is that identity; the serializer must not drop it. */
          id: f.id,
          name: f.label,
          members,
          sources,
          consumers,
          budget_owner: owner ?? consumers[0] ?? '',
          /* feedback registers only 'CTRL loop edges returning to a source of this frame'; other CTRL edges among members (e.g. train.then->sync.after) are forward ordering, same-round dependencies that must never be exempted. */
          feedback: edges
            .filter((e) => members.includes(e.from) && sources.includes(e.to))
            .filter((e) => findPortOf(nodes.find((n) => n.id === e.to), e.toPort, 'in')?.type === 'CTRL')
            .map((e) => e.id),
        };
      }),
    };
  };

  /** Read this request's snapshot serially; historical terminal states and cold-start idle must not end the wait. */
  const poll = (submission: WorkflowRunSubmission, generation: number) => {
    const current = () => pollGeneration.current === generation
      && activeRun.current?.request_id === submission.request_id;
    const schedule = () => {
      if (current()) pollRef.current = window.setTimeout(tick, 250);
    };
    const tick = async () => {
      let snapshot;
      let lines: string[];
      try {
        [snapshot, lines] = await Promise.all([
          getWorkflowSession(submission.id), getWorkflowLog(submission.id),
        ]);
      } catch {
        schedule();
        return;
      }
      if (!current()) return;
      const session = snapshot.session;
      setLogLines(lines);
      const sameRequest = session.request_id === submission.request_id;
      const runEnd = sameRequest && session.runEnd?.request_id === submission.request_id
        ? session.runEnd : undefined;
      const unavailable = ['lost', 'released', 'reset_required', 'failed'].includes(session.state);
      const ended = !!runEnd || unavailable || !sameRequest;
      if (sameRequest) {
        const running = new Set(ended ? [] : session.nodesRunning);
        const done = new Set(session.nodesDone);
        const failed = new Set(session.nodesFailed);
        setNodes((ns) => ns.map((n) => {
          const status: GraphNode['status'] = running.has(n.id) ? 'running'
            : failed.has(n.id) ? 'failed' : done.has(n.id) ? 'done' : 'idle';
          return n.status === status ? n : { ...n, status };
        }));
        setActiveEdges(session.activeEdges);
        setUsedEdges(session.usedEdges);
        /* Session state machine advances pause/resume (the AI control card is an entry besides the buttons) */
        if (!ended) {
          setRunState(session.state === 'paused' ? 'paused' : 'running');
        }
      } else {
        setNodes((ns) => ns.map((n) => n.status === 'idle' ? n : { ...n, status: 'idle' }));
        setActiveEdges([]);
        setUsedEdges([]);
      }
      if (!ended) {
        schedule();
        return;
      }
      stopPoll();
      activeRun.current = null;
      /* runId deliberately kept: the output page's preview keeps targeting this resident session. */
      setRunState('idle');
      if (!runEnd || runEnd.state === 'failed') {
        setLogOpen(true);
        toast.error(runEnd?.error ?? t('wf.runFailedToast'));
      } else if (runEnd.state === 'stopped') {
        toast.warning(t('wf.stoppedToast'));
      } else {
        toast.success(t('wf.runDoneToast'));
      }
    };
    void tick();
  };

  /* On returning to the page, take over this experiment's resident session: after navigating away and back (remount) or a refresh, runtime state (in-flight run, node lights, stop/release entries) is restored from the server session snapshot. The session itself lives in vite and is unaffected by page switches; only the frontend reference is lost, and this reconnects it. */
  const restoreSession = (key: string) => {
    void (async () => {
      let snapshot: WorkflowSessionSnapshot | null;
      try {
        snapshot = await getWorkflowSessionByKey(key);
      } catch {
        return; /* Gateway failure does not block editing; stay brand new */
      }
      if (!snapshot || activeRun.current || submittingRef.current) return;
      const session = snapshot.session;
      if (['released', 'lost'].includes(session.state)) return;
      setRunId(session.id);
      /* The resource page backfills from the last submitted declaration: GPU selection survives page switches and a rerun is not rejected by placement planning because 'GPU picks were lost, only one checked'. Skipped when the persisted declaration was already backfilled — the snapshot is the stale last-run declaration and must not overwrite later user choices. */
      if (!resourceFromGraph.current) {
        if (session.resource?.mode === 'remote' && session.resource.server_url) {
          setGpuSel({
            ...EMPTY_GPU_SELECTION, mode: 'remote',
            serverUrl: session.resource.server_url,
            serverApiKey: session.resource.server_api_key ?? '',
          });
        } else if (session.resource?.mode === 'cluster') {
          setGpuSel({ ...EMPTY_GPU_SELECTION, mode: 'cluster', count: session.resource.cluster_gpus });
          if (session.resource.cluster_address) setClusterAddress(session.resource.cluster_address);
        } else if (session.resource?.mode === 'local' && session.resource.cards?.length) {
          setGpuSel({ ...EMPTY_GPU_SELECTION, mode: 'local', cards: session.resource.cards });
        }
      }
      if (['queued', 'running', 'pausing', 'paused', 'stopping'].includes(session.state) && session.request_id) {
        activeRun.current = {
          id: session.id,
          request_id: session.request_id,
          command_seq: session.command_seq ?? 0,
        };
        setRunState(session.state === 'paused' ? 'paused' : 'running');
        poll(activeRun.current, pollGeneration.current);
        return;
      }
      /* Finished run: restore node lights, used edges and the log once, without starting polling */
      const done = new Set(session.nodesDone);
      const failed = new Set(session.nodesFailed);
      setNodes((ns) => ns.map((n) => {
        const status: GraphNode['status'] = failed.has(n.id) ? 'failed' : done.has(n.id) ? 'done' : 'idle';
        return n.status === status ? n : { ...n, status };
      }));
      setActiveEdges(session.activeEdges);
      setUsedEdges(session.usedEdges);
      try {
        setLogLines(await getWorkflowLog(session.id));
      } catch {
        /* Logs failing to load does not affect the rest of recovery */
      }
    })();
  };

  const [panelOpen, setPanelOpen] = useState(true);

  /** Submit and execution are separate: submission only locks the entry; a node spinner must wait for the real node.running. */
  const beginRun = (target?: string) => {
    if (submittingRef.current || activeRun.current) return;
    /* No execution before the old graph's upgrade copy is confirmed: a declaration from a canvas with real version < 6 is loudly rejected by the session, so block here and raise the upgrade dialog instead of making the user guess from an error; when the upgrade service fails (no offer) it is blocked too, but with only a warning and no empty dialog. */
    if (upgradeOffer || (graph.version ?? 6) < 6) {
      if (upgradeOffer) setUpgradeOpen(true);
      toast.warning(t('wf.upgradePendingRun'));
      return;
    }
    stopPoll();
    const generation = pollGeneration.current;
    submittingRef.current = true;
    setSubmitting(true);
    setNodes((ns) => ns.map((n) => n.status === 'idle' ? n : { ...n, status: 'idle' }));
    setActiveEdges([]);
    setUsedEdges([]);
    setSubmitTarget(target ?? '');
    /* Placeholder row: keeps the log panel from sitting empty while the session starts (including cold-start bootstrap); overwritten by real logs on the first poll */
    setLogLines([t('wf.startingSession')]);
    setLogOpen(true);
    /* Saved experiment: write the canvas being run to the store first so the list page matches what ran */
    if (flowId) {
      saveFlow(flowId, { graph: graphOut() })
        .catch((error) => toast.error(String(error)));
    }
    void (async () => {
      try {
        const submission = await startWorkflowRun(serializeGraph(), {
          /* Session key follows the experiment: multiple experiments from one preset do not share a resident session and updates do not clobber each other */
          workflowKey: flowId ?? preset.key, target,
        });
        if (pollGeneration.current !== generation) return;
        activeRun.current = submission;
        setRunId(submission.id);
        setRunState('running');
        poll(submission, generation);
      } catch (error) {
        if (pollGeneration.current !== generation) return;
        setRunState('idle');
        toast.error(String(error));
      } finally {
        if (pollGeneration.current === generation) {
          submittingRef.current = false;
          setSubmitting(false);
          setSubmitTarget(null);
        }
      }
    })();
  };

  /** Single-node and whole-graph submit share this entry; the target closure is decided only by the backend's actual execution plan. */
  const runNode = (id: string) => {
    if (nodes.some((n) => n.id === id)) beginRun(id);
  };

  /* Pre-warm the resident session: hide the cold start (python imports + ray + DeviceGroup declaration, ~10s measured) inside the time the user spends looking at the graph. Saved experiments wait for load (GPU backfill in place) — default picks would plan the wrong DeviceGroup; unsaved experiments wait for a GPU pick. Debounce merges rapid pick changes; an existing live session with the same key is reused, not restarted. rebuild_required after pre-warm is handled on the run-submit path by auto-releasing a never-run session. Failure is silent: pre-warm is an optimization, and run submit re-runs ensureSession and reports real errors. */
  useEffect(() => {
    if (submittingRef.current || activeRun.current) return;
    if (flowId && !flowLoaded.current) return;
    const res = resourceDecl();
    /* remote only needs the endpoint ready (model is on the server, no GPU to probe); no pre-warm when url is empty */
    const resourceReady = res.mode === 'local' ? !!res.cards?.length
      : res.mode === 'remote' ? !!res.server_url : !!res.cluster_address;
    if (!resourceReady) return;
    const handle = window.setTimeout(() => {
      if (submittingRef.current || activeRun.current) return;
      prewarmWorkflowSession(serializeGraph(), flowId ?? preset.key).catch(() => {});
    }, 800);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpuSel, clusterAddress, flowId, preset.key]);

  /** Run controls. The AI control card and the toolbar buttons share this path. pause/resume/stop send session commands without releasing resident resources; pause takes effect at the next node boundary (the running node finishes), resume resumes scheduling immediately. */
  const control = (op: 'start' | 'pause' | 'resume' | 'stop') => {
    if (op === 'start') {
      beginRun();
      return;
    }
    /* activeRun is lost after a refresh: nothing can be stopped, so tell the user instead of swallowing silently */
    if (!activeRun.current) {
      toast.warning(t('wf.noActiveRun'));
      return;
    }
    if (op === 'stop') {
      stopWorkflowRun(activeRun.current.id).catch((error) => toast.error(String(error)));
      return;
    }
    if (op === 'pause') {
      pauseWorkflowRun(activeRun.current.id)
        .then(() => setRunState('paused'))
        .catch((error) => toast.error(String(error)));
      return;
    }
    resumeWorkflowRun(activeRun.current.id)
      .then(() => setRunState('running'))
      .catch((error) => toast.error(String(error)));
  };

  /** Release the resident session: terminate the source, close the model/samplers/tools, return the GPU. This is where the cost of resident sessions and resources (not released on refresh) is paid off. Submitting with the same key after release rebuilds the session; a running session must be stopped first. */
  const releaseSession = () => {
    if (!activeRun.current || runState === 'running') return;
    const id = activeRun.current.id;
    stopPoll();
    releaseWorkflowSession(id)
      .then(() => {
        activeRun.current = null;
        setRunId('');
        setRunState('idle');
        setNodes((ns) => ns.map((n) => n.status === 'idle' ? n : { ...n, status: 'idle' }));
        setActiveEdges([]);
        setUsedEdges([]);
        toast.success(t('wf.releasedToast'));
      })
      .catch((error) => toast.error(String(error)));
  };

  /** Update a param by index. When the node has no params, materialize one from the type defaults first */
  const setParamAt = (nodeId: string, index: number, value: string) =>
    guard(() =>
      setNodes((ns) =>
        ns.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                /* Same source as the panel: the panel renders the paramsOf merged list, so the index must align with the same list; the merged full set is written back so the preset override subset no longer hides default params */
                params: paramsOf(n).map((p, i) =>
                  i === index ? { ...p, value } : p,
                ),
              }
            : n,
        ),
      ),
    );

  /** An AI proposal was applied. This is the only path by which AI can modify the graph */
  const applyAction = (a: AiAction) => {
    if (a.kind === 'control') {
      control(a.op);
      return;
    }
    if (a.kind === 'addNode') {
      const label = nodeLabel(NODE_TYPES[a.typeKey], t) || a.typeKey;
      /* A bare proposal (no params/edges/loop entry) takes the old path: land a default node for the user to wire */
      if (!a.params && !a.connections?.length && !a.frameId) {
        addAtViewCenter(a.typeKey);
        toast.success(t('wf.nodeAdded', { label }));
        return;
      }
      /* Full proposal: node + params + edges + loop entry land atomically in one guard. Does not go through connect(): its auto-framing reads the stale node table in the closure and cannot see the just-landed node; on the AI path loop entry is declared explicitly via frameId, not inferred. */
      guard(() => {
        const id = `n${seq.current++}`;
        const overrides = a.params;
        const node: GraphNode = {
          id,
          type: a.typeKey,
          x: viewCenter.current.x - NODE_W / 2,
          y: viewCenter.current.y - 60,
          status: 'idle',
          ...(overrides
            ? { params: NODE_TYPES[a.typeKey].params.map((p) =>
                overrides[p.label] !== undefined ? { ...p, value: overrides[p.label] } : p) }
            : {}),
        };
        const allNodes = [...nodes, node];
        setNodes((ns) => [...ns, node]);
        setSelected(id);
        if (a.connections?.length) {
          const conns = a.connections;
          setEdges((es) => {
            let next = es;
            for (const c of conns) {
              next = appendEdge(next, allNodes,
                c.from === 'new' ? id : c.from, c.fromPort,
                c.to === 'new' ? id : c.to, c.toPort, `e${seq.current++}`);
            }
            return next;
          });
        }
        if (a.frameId) {
          const frameId = a.frameId;
          setGraph((g) => ({
            ...g,
            frames: (g.frames ?? []).map((f) =>
              f.id === frameId ? { ...f, memberIds: [...(f.memberIds ?? []), id] } : f),
          }));
        }
      });
      toast.success(t('wf.nodeAdded', { label }));
      return;
    }
    if (a.kind === 'addEdge') {
      /* Both ends are existing nodes: ports/types were validated when the card was issued, this only guards against nodes deleted before apply. No auto-framing: on the AI path loop entry is declared explicitly via add_node's frameId (same as addNode). */
      if (!nodes.some((n) => n.id === a.from) || !nodes.some((n) => n.id === a.to)) {
        toast.warning(t('wf.nodeGone'));
        return;
      }
      guard(() =>
        setEdges((es) => appendEdge(es, nodes, a.from, a.fromPort, a.to, a.toPort, `e${seq.current++}`)),
      );
      toast.success(t('wf.edgeAdded', { from: `${a.from}:${a.fromPort}`, to: `${a.to}:${a.toPort}` }));
      return;
    }
    const target = nodes.find((n) => n.id === a.nodeId);
    if (!target) {
      toast.warning(t('wf.nodeGone'));
      return;
    }
    const idx = paramsOf(target).findIndex((p) => p.label === a.label);
    if (idx < 0) {
      toast.warning(t('wf.paramMissing', { label: nodeDisplayName(target, NODE_TYPES[target.type], t), param: a.label }));
      return;
    }
    setParamAt(a.nodeId, idx, a.to);
    toast.success(t('wf.paramChanged', { param: a.label, value: a.to }));
  };

  return (
    <div className="flex flex-col" style={{ height: contentHeight() }}>
      {/* Canvas apps use a slim toolbar, not the large page header */}
      <div className="bg-background border-border/60 flex h-[46px] flex-none items-center gap-2.5 border-b px-3">
        <Link
          to={mod.path}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs transition-colors"
        >
          <ChevronLeft className="size-3" />
          {t(mod.label)}
        </Link>
        {/* Experiment name is editable in place: falls back to the source scaffold name as placeholder when empty, and is persisted on save */}
        <Input
          className="h-7 w-44 text-sm font-medium"
          value={flowName}
          placeholder={t(preset.label)}
          title={displayName}
          onChange={(e) => setFlowName(e.target.value)}
        />

        {/* Example switcher: once split into components the wiring itself is the knowledge to show, so start with a few that run */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="text-muted-foreground gap-1.5">
              {t('wf.switchPreset')}
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
          {/* Radio group rather than plain menu items: this is 'which graph am I viewing' and needs a selected marker */}
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuRadioGroup value={preset.key} onValueChange={(k) => loadPreset(k)}>
              {PRESETS.map((p) => (
                <DropdownMenuRadioItem key={p.key} value={p.key} className="items-start py-1.5">
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[13px]">{t(p.label)}</span>
                    <span className="text-muted-foreground text-[11.5px]">{t(p.desc)}</span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Training type: two topologies of the same scaffold; switching rebuilds the whole graph.
            remote offers LoRA only: full-parameter nodes are rejected at run (train_type=full) */}
        <SegmentedControl
          value={trainType}
          onChange={(v) => loadPreset(preset.key, v as TrainType)}
          options={gpuSel.mode === 'remote' ? [{ value: 'lora', label: t('wf.trainTypeLora') }] : [
            { value: 'lora', label: t('wf.trainTypeLora') },
            { value: 'full', label: t('wf.trainTypeFull') },
          ]}
        />

        <SegmentedControl
          value={view}
          onChange={(v) => setView(v as ViewKey)}
          options={VIEWS.map((v) => ({
            value: v.value,
            label: (
              <>
                {v.value === 'graph' && <Workflow className="size-3.5" />}
                {v.value === 'yaml' && <FileText className="size-3.5" />}
                {v.value === 'code' && <Code className="size-3.5" />}
                {v.labelKey ? t(v.labelKey) : 'YAML'}
              </>
            ),
          }))}
        />

        {codeDirty && (
          <Hint title={t('wf.dirtyHint')}>
            {/* amber directly rather than a theme color: generic 'something is misaligned' signal; a translucent same-hue background works under both light and dark skins without a per-skin value */}
            <span className="inline-flex cursor-default items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700 dark:text-amber-400">
              <TriangleAlert className="size-3" /> {t('wf.dirtyBadge')}
            </span>
          </Hint>
        )}

        <div className="ms-auto flex items-center gap-2">
          <span className="text-muted-foreground text-xs">
            {t('wf.statCount', { n: nodes.length, m: edges.length })}
          </span>
          <Button variant="outline" size="sm" className="rounded-full" onClick={saveFlowNow}>
            <Save /> {t('wf.saveFlow')}
          </Button>
          <Button variant="outline" size="sm" className="rounded-full" onClick={exportYamlFile}>
            <Download /> {t('wf.exportYaml')}
          </Button>
          <Hint title={t('wf.askGraphHint')}>
            <Button
              variant={assistantOpen ? 'secondary' : 'ghost'}
              size="sm"
              className="rounded-full"
              onClick={() => setAssistantOpen(true)}
            >
              <Bot /> {t('wf.assistant')}
            </Button>
          </Hint>
          {/* Single entry point for run control: pause/stop while running, resume/stop while paused. The assistant drawer does not duplicate these buttons; the AI-proposed start/stop cards go through the same control() */}
          {runState === 'running' || runState === 'paused' ? (
            <>
              {runState === 'running' ? (
                <Hint title={t('wf.pauseHint')}>
                  <Button variant="outline" size="sm" className="rounded-full" onClick={() => control('pause')}>
                    <Pause /> {t('task.pause')}
                  </Button>
                </Hint>
              ) : (
                <Button variant="outline" size="sm" className="rounded-full" onClick={() => control('resume')}>
                  <Play /> {t('task.resume')}
                </Button>
              )}
              <Hint title={t('wf.stopHint')}>
                <Button size="sm" className="rounded-full" onClick={() => control('stop')}>
                  <Square /> {t('task.stop')}
                </Button>
              </Hint>
            </>
          ) : (
            <>
              <Button size="sm" className="rounded-full" disabled={submitting} onClick={() => control('start')}>
                <Play /> {t('wf.runAll')}
              </Button>
              {runId && (
                <Hint title={t('wf.releaseHint')}>
                  <Button variant="outline" size="sm" className="rounded-full" onClick={releaseSession}>
                    <PowerOff /> {t('wf.release')}
                  </Button>
                </Hint>
              )}
            </>
          )}
        </div>
      </div>

      {view === 'graph' ? (
        <div className="relative flex min-h-0 flex-1">
          <NodePalette onAdd={addAtViewCenter} />
          {/* Floating global config panel: persistent top-left entry, collapsible; takes effect when a run is submitted */}
          {panelOpen ? (
            <div className="border-border bg-card/95 absolute left-56 top-2 z-30 w-96 rounded-xl border p-3 shadow-lg">
              <div className="flex w-full items-center justify-between">
                <span className="text-foreground text-[13px] font-medium">{t('wf.globalConfig')}</span>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setPanelOpen(false)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
              </div>
              <p className="text-muted-foreground mt-0.5 text-[11px]">
                {t('wf.globalConfigHint')}
              </p>
              <div className="mt-2">
                {/* Exhibition-mode tier lock: the local GPU tier picker is hidden (converging effect + server-side guard) */}
                <GpuPicker value={gpuSel} onChange={setGpuSel} allowRemote allowLocal={mode !== 'expo'} />
                {gpuSel.mode === 'cluster' && (
                  <label className="mt-2.5 block">
                    <span className="text-muted-foreground mb-1 block text-xs">{t('wf.clusterAddress')}</span>
                    <Input
                      className="h-8"
                      placeholder="ray://127.0.0.1:10001"
                      value={clusterAddress}
                      onChange={(e) => setClusterAddress(e.target.value)}
                    />
                  </label>
                )}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setPanelOpen(true)}
              className="border-border bg-card/95 text-muted-foreground hover:text-foreground absolute left-56 top-2 z-30 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] shadow"
            >
              <Settings2 className="h-3.5 w-3.5" /> {t('wf.globalConfig')}
            </button>
          )}
          <NodeCanvas
            nodes={nodes}
            edges={edges}
            activeEdges={activeEdges}
            usedEdges={usedEdges}
            frames={frames}
            selected={selected}
            fitSignal={fitSignal}
            viewCenterRef={viewCenter}
            onSelect={selectNode}
            onMoveNode={(id, x, y) =>
              setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, x, y } : n)))
            }
            onAddNode={addNode}
            onConnect={connect}
            onDeleteEdges={(ids) =>
              guard(() => setEdges((es) => es.filter((e) => !ids.includes(e.id))))
            }
            onRunNode={runNode}
            submitTarget={submitTarget}
            onOpenOutput={(id) => openInspector(id, 'output')}
            onAskAi={(id) => openInspector(id, 'ai')}
            onDuplicate={duplicate}
            onDelete={remove}
            onFlipNode={flipNode}
            onRenameNode={renameNode}
          />
          {inspectorOpen && selectedNode && (
            <NodeInspector
              node={selectedNode}
              nodes={nodes}
              edges={edges}
              frames={graph.frames ?? []}
              presetLabel={displayName}
              running={submitting || runState === 'running'}
              submitting={submitTarget === selectedNode.id}
              confirmBeforeApply={settings.aiConfirmBeforeApply}
              tab={inspectorTab}
              sessionId={runId ?? undefined}
              baseConv={aiBaseConv}
              model={aiModel}
              apiKey={aiApiKey}
              remote={gpuSel.mode === 'remote'}
              remoteModels={remoteModels}
              onClose={() => setInspectorOpen(false)}
              onRun={runNode}
              onParamChange={setParamAt}
              onAction={applyAction}
              onTabChange={setInspectorTab}
              onRename={renameNode}
            />
          )}
        </div>
      ) : (
        <div className="bg-background flex-1 overflow-auto p-5">
          {view === 'code' && (
            <div className="mb-2.5 flex items-center gap-2.5">
              <Button
                variant="secondary"
                size="sm"
                className="rounded-full"
                onClick={() => {
                  setCodeDirty(true);
                  toast.info(t('wf.simulateDirtyToast'));
                }}
              >
                {t('wf.simulateDirty')}
              </Button>
              <span className="text-muted-foreground text-xs">
                {t('wf.simulateDirtyHint')}
              </span>
            </div>
          )}
          {/* CodeBlock brings copy along for free; this content is meant to be taken and used */}
          <CodeBlock code={view === 'yaml' ? yaml : code} label={view === 'yaml' ? 'YAML' : t('wf.viewCode')} />
          <div className="text-muted-foreground mt-2.5 text-xs">
            {t('wf.genHint')}
          </div>
        </div>
      )}

      {/* Run log drawer: pinned across the full width at the page bottom. Expanded and auto-following on launch; forced open on failure (error text, Traceback and compile-time rejections all land here); [workflow] boundary lines are colored as section markers so a glance shows which node is running. Collapsed leaves a thin bar to reopen it anytime */}
      {logOpen ? (
        <div className="bg-background border-border/60 flex-none border-t">
          <div className="flex h-9 flex-none items-center gap-2 px-3">
            <Terminal className="text-muted-foreground size-3.5" />
            <span className="text-foreground text-xs font-medium">{t('wf.runLog')}</span>
            <span className="text-muted-foreground text-xs">
              {t('wf.logMeta', { n: logLines.length, state: runState !== 'idle' ? t('task.running') : t('wf.logEnded') })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground ms-auto h-7 rounded-full px-2.5"
              onClick={() => setLogOpen(false)}
            >
              {t('chat.collapse')}
            </Button>
          </div>
          <LogViewer lines={logLines} height={216} />
        </div>
      ) : (
        logLines.length > 0 && (
          <button
            type="button"
            className="bg-background border-border/60 text-muted-foreground hover:text-foreground flex h-7 flex-none items-center gap-2 border-t px-3 text-xs transition-colors"
            onClick={() => setLogOpen(true)}
          >
            <Terminal className="size-3.5" />
            {t('wf.logCollapsed', { n: logLines.length })}
          </button>
        )
      )}

      <FlowAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        nodes={nodes}
        edges={edges}
        frames={graph.frames ?? []}
        presetLabel={displayName}
        runState={runState}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
        onControl={control}
        onAction={applyAction}
        baseConv={aiBaseConv}
        model={aiModel}
        apiKey={aiApiKey}
        modelOptions={aiModelOptions}
        onModelChange={(id) => { setAiModel(id); update('aiModel', id); }}
      />

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('wf.dirtyBadge')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('wf.dirtyDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-[13px]">
            <li>{t('wf.forkOption')}</li>
            <li>{t('wf.overwriteOption')}</li>
          </ul>
          <AlertDialogFooter>
            {/* 'Keep mine' needs its own button: overwriting hand edits must never be a side effect of dismissing the dialog (Esc / backdrop click) */}
            <AlertDialogCancel>{t('wf.keepForNow')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setCodeDirty(false);
                toast.warning(t('wf.overwrittenToast'));
              }}
            >
              {t('wf.overwriteBtn')}
            </AlertDialogAction>
            <AlertDialogAction
              onClick={() => {
                setCodeDirty(false);
                toast.success(t('wf.forkedToast'));
              }}
            >
              {t('wf.forkBtn')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Legacy graph upgrade confirmation: when choices exist, show the upgrade issues and a placeholder of the original graph first and block execution; the editing state is replaced only after the user confirms the copy (reject never touches the canvas, it only closes the dialog) */}
      <AlertDialog open={upgradeOpen} onOpenChange={setUpgradeOpen}>
        <AlertDialogContent className="max-h-[80vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('wf.upgradeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('wf.upgradeDesc', {
                changes: upgradeOffer?.changes.length ?? 0,
                choices: upgradeOffer?.choices.length ?? 0,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {upgradeOffer?.validation_error ? (
            <p className="text-destructive text-[13px]">
              {t('wf.upgradeValidationError')}: {upgradeOffer.validation_error}
            </p>
          ) : null}
          {(upgradeOffer?.choices.length ?? 0) > 0 && (
            <div className="space-y-1.5">
              <div className="text-[13px] font-medium">{t('wf.upgradeChoicesTitle')}</div>
              <ul className="list-disc space-y-1 ps-5 text-[12.5px]">
                {upgradeOffer?.choices.map((c) => (
                  <li key={`${c.location}:${c.reason}`}>
                    <span className="font-mono">{c.location}</span>: {c.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('wf.upgradeLater')}</AlertDialogCancel>
            <AlertDialogAction onClick={acceptUpgrade}>
              {t('wf.upgradeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
