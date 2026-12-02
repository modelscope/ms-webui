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
import { MODULES } from '@/theme/modules';

/**
 * 给每个节点起一个能在 YAML 和代码里被引用的名字。
 * 同类型出现多次才加序号——只有一个 loss 时就叫 loss，不叫 loss_1。
 */
function stepNames(nodes: GraphNode[]): Map<string, string> {
  const seen: Record<string, number> = {};
  return new Map(
    nodes.map((n) => {
      seen[n.type] = (seen[n.type] ?? 0) + 1;
      return [n.id, seen[n.type] > 1 ? `${n.type}_${seen[n.type]}` : n.type];
    }),
  );
}

/** 某个节点的上游名字。YAML 的 needs: 和代码里的 needs= 用的是同一份 */
function upstream(edges: GraphEdge[], nameOf: Map<string, string>, id: string): string[] {
  return edges
    .filter((e) => e.to === id)
    .map((e) => nameOf.get(e.from))
    .filter((n): n is string => !!n);
}

/**
 * 一条边落图的纯语义：一个输入口只接一条线，重连即替换；many 口除外
 * （多路即多槽，slot 是消费端参数名，先以源节点 id 落名，检查面板里可改，
 * 与后端显式升级器的 name_slot 同语义）。手拉连线与 AI 提议共用；节点表
 * 由调用方给——AI 落新节点时表里已含它，many 判定才看得见新节点的口。
 */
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

/*
 * GraphUpgrade 副本（声明形态）→ 画布作者格式。params dict → NodeParam[]
 * （面板值恒为文本，对象/数组走 JSON——与 serializeGraph 的提交边界互逆）；
 * 边字段名对齐 python 声明；坐标是纯展示：旧 id 保留原位，升级插入的
 * 新节点排在主链下方，用户自己拖到想要的位置。
 */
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
      /* 自定义名只活在画布上（不进声明）：升级重建时从旧节点带回来，别冲掉 */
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

/** 图 → YAML。图形是唯一事实来源，YAML 与代码都由它生成 */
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
  /* 循环框在图上只是视觉分区，落到 YAML 里也只能是注释 */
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
    /* 代码节点：把片段原样带上，否则它就只剩一个类型名 */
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
  /* 代码节点的函数体先定义在前面，后面的装配语句才能引用 */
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

/**
 * 编排编辑器。图形 / YAML / 代码 三视图，图形是事实来源。
 *
 * 图形改动重新生成 YAML 与代码；手改代码后指纹不匹配则提示不一致，
 * 此时再动图形会弹「fork / 覆盖」二选一。不做代码 → 图形的反向解析。
 */
export function WorkflowEditorPage() {
  const mod = MODULES.workflow;
  const { settings, update, mode } = useSettings();
  const { t } = useT();
  const navigate = useNavigate();
  /** 路由上的实验 id（/workflow/:id/edit）。/workflow/new 没有它：脚手架即初始画布，保存时才落第一条记录 */
  const { id: flowId } = useParams();
  const [view, setView] = useState<ViewKey>('graph');
  const [preset, setPreset] = useState(DEFAULT_PRESET);
  /** 脚手架的训练类型：切脚手架或切它都整图重建（LoRA：一个模型，参考=策略禁 adapter；全参：独立冻结参考） */
  const [trainType, setTrainType] = useState<TrainType>('lora');
  const [graph, setGraph] = useState(() => clonePreset(DEFAULT_PRESET));
  /** 实验名：列表展示与落盘名。空时回落来源脚手架的名（placeholder 同步体现） */
  const [flowName, setFlowName] = useState('');
  /* 刚在本实例里创建的实验：路由跳过来时不用再从持久层回读一遍自己刚写的图 */
  const createdLocally = useRef(false);
  /** 已保存实验的加载是否完成：完成前自动保存不写盘——GpuPicker 挂载即自动
   * 勾第一张空闲卡，若先于 getFlow 回填触发写盘，会把用户上次的选卡盖掉 */
  const flowLoaded = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [codeDirty, setCodeDirty] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** 右侧检查面板：开合 + 当前 tab。tab 由节点上的入口决定 */
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('params');
  const [assistantOpen, setAssistantOpen] = useState(false);
  /*
   * 拖拽页 AI 会话（整图抽屉与节点面板共用）：模型列表 mount 拉一次，列由
   * 用户选；会话锚点按 flow 实验固定（wf-<flowId>）——重开画布续上历史图
   * 对话，助手会话单流（历史与模型无关，固定 '*' 桶）。未保存实验（无
   * flowId）首发建临时会话。
   */
  const [modelConfigs, setModelConfigs] = useState<ModelConfig[]>([]);
  const [aiModel, setAiModel] = useState('');
  /* 与对话页同源：配了 MS 令牌时官方默认模型前置进清单，发送随回合带 token
   * 鉴权（它们不在 models.json，服务端凭 x-swift-api-key 头查默认清单） */
  const msToken = settings.msToken;
  const [msModelIds, setMsModelIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    void (async () => {
      try {
        const [configs, ms] = await Promise.all([
          listModels(),
          msToken ? listMsModels().catch(() => null) : Promise.resolve(null),
        ]);
        setMsModelIds(new Set((ms?.models ?? []).map((m) => m.model)));
        /* 手动添加的 MS 推理条目与热度清单去重合并（重合只显示一次） */
        const merged = mergeMsModels(ms, configs);
        setModelConfigs(merged);
        setAiModel((prev) => prev || ms?.default || merged[0]?.id || '');
      } catch {
        /* 模型清单不可达：AI 面板显示无可用模型，发送回落离线剧本 */
      }
    })();
  }, [msToken]);
  /* 模型选择全局记忆：settings 加载完成后恢复上次选择（仍在清单里才认）；
   * 本页切换经 onModelChange 写回 settings，各页助手共用同一份记忆 */
  useEffect(() => {
    if (settings.aiModel && modelConfigs.some((c) => c.id === settings.aiModel)) {
      setAiModel(settings.aiModel);
    }
  }, [settings.aiModel, modelConfigs]);
  const aiBaseConv = flowId ? `wf-${flowId}` : '';
  const aiModelOptions = modelConfigs.map((m) => ({ value: m.id, label: m.id }));
  const aiApiKey = msModelIds.has(aiModel) ? msToken : undefined;
  const [runState, setRunState] = useState<RunState>('idle');
  /**
   * 当前常驻会话 id（vite 会话表的键）。run 结束后仍保留：输出页的 preview
   * 打的就是这个常驻会话（run_end 不携带输出，点击查看是唯一物化通道）；
   * 只有切换示例才丢弃。
   */
  const [runId, setRunId] = useState<string | null>(null);
  /**
   * 待确认的旧图升级提议（v5 前的 flows 读入后升副本）：确认前画布保持原
   * 图占位、运行入口关闭；待确认项未清零时确认也只能拿到可读的未知节点，
   * 不能静默把用户代码替换掉。
   */
  const [upgradeOffer, setUpgradeOffer] = useState<WorkflowUpgradePreview | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  /** 运行日志：与状态同一拍拉回；失败时这里是唯一能看到「为什么」的地方 */
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** 提交等待中的目标节点（'' = 整图）：会话冷启动期间 HTTP 还没回，节点灯
   * 由轮询驱动还没开始——先给被点的节点转圈与日志占位行，不让它看起来没点上 */
  const [submitTarget, setSubmitTarget] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const activeRun = useRef<WorkflowRunSubmission | null>(null);
  const [activeEdges, setActiveEdges] = useState<string[] | null>(null);
  const [usedEdges, setUsedEdges] = useState<string[]>([]);
  /** 单个在途轮询；代次使切图前已发出的响应失效。 */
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

  /*
   * 按路由 :id 加载实验：脚手架只是初始状态，实验本体（画布形态 + 名称）
   * 来自 flows 持久层，刷新页面也不丢。加载完成前先显示默认画布再整图替换——
   * 首次挂载到已保存实验时会短暂闪一下默认图，换来的是不用再画「加载中」空态。
   */
  useEffect(() => {
    if (!flowId || createdLocally.current) {
      /* 本实例刚创建的实验：图已在 state 里（刚写过盘），无需回读，
       * 自动保存直接放行 */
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
        /* 当前版本前的历史图（缺 version 字段按 v4 记）：先走后端升级服务出副本，
         * 不拿 label/value 编辑态直接当执行声明——声明转换在后端 normalizeGraph。 */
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
        /* graph state 的形态是 Preset（画布三件套 + 脚手架元信息）：只换三件套；
         * version 记下画布真实的声明版本——未应用升级副本前保存/提交都写回它，
         * 重读才会再次触发升级，退路不被版本盖章烧断。 */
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
        /* 资源页按落盘声明回填：选卡随实验持久化，重启/未运行过也不丢。
         * 记下来源，会话快照回填不再覆盖它（快照是上次运行的旧声明）。 */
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
        /* 画布就位后接管会话：setNodes 的恢复要落到加载后的节点上 */
        restoreSession(flowId);
      } catch (error) {
        if (!cancelled) toast.error(String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flowId]);

  /* 未落盘的编辑（/workflow/new）：按当前脚手架 key 接管会话（切脚手架换 key 也走这里） */
  useEffect(() => {
    if (flowId) return;
    restoreSession(preset.key);
  }, [flowId, preset.key]);
  /** 变一下就让画布重新 fit，切示例时用 */
  const [fitSignal, setFitSignal] = useState(0);
  const seq = useRef(100);
  /* 整图替换（加载已存实验/升级副本/切脚手架）后把 id 计数器续接到图内
   * 最大数字后缀之后：seq 硬编码 100 起步，存量图里已有 n100 时重开画布
   * 再加节点会撞出重复 id（实测：新 model_forward 与旧 n100 同名，画布上
   * 看似同一个节点，新边也绑到歧义 id 上）。n/e/f 三类 id 共用一个计数器。 */
  const reseedSeq = (ns: GraphNode[], es: GraphEdge[], fs: GraphFrame[]) => {
    let max = 99;
    for (const id of [...ns.map((n) => n.id), ...es.map((e) => e.id), ...fs.map((f) => f.id)]) {
      const m = /^[a-z](\d+)$/.exec(id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    seq.current = max + 1;
  };
  /** 画布往里写当前视口中心，点组件面板新增的节点就落在眼前 */
  const viewCenter = useRef({ x: 380, y: 260 });

  const { nodes, edges, frames = [] } = graph;
  const selectedNode = nodes.find((n) => n.id === selected) ?? null;
  /** 展示与序列化共用的实验名：用户起的名优先，未命名回落来源脚手架的名 */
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

  /** 悬浮全局配置：资源页（本机选卡 / 集群地址+卡数），进声明的 resource 段 */
  const [gpuSel, setGpuSel] = useState<GpuSelection>(EMPTY_GPU_SELECTION);
  const [clusterAddress, setClusterAddress] = useState('');
  /** 资源声明已从落盘图回填：会话快照的旧声明不再覆盖（见加载 effect） */
  const resourceFromGraph = useRef(false);

  /** 资源页声明的唯一转换口径：运行提交（serializeGraph）与保存（graphOut）共用 */
  const resourceDecl = (): WorkflowResourceDecl => gpuSel.mode === 'cluster'
    ? { mode: 'cluster', cluster_address: clusterAddress.trim(), cluster_gpus: gpuSel.count ?? 1 }
    : gpuSel.mode === 'remote'
      ? { mode: 'remote', server_url: gpuSel.serverUrl.trim(), server_api_key: gpuSel.serverApiKey.trim() }
      : { mode: 'local', cards: gpuSel.cards };

  /* 展览模式锁档：local 档整档不可选（服务端档位守卫同样会拒），落盘图
   * 或会话快照恢复出的 local 声明在挂载时收敛到集群档。依赖只挂 mode，
   * 一次性收敛不持续强制——之后用户手动切档不会被拉回。 */
  useEffect(() => {
    if (mode === 'expo') {
      setGpuSel((s) => (s.mode === 'local' ? { ...s, mode: 'cluster' } : s));
    }
  }, [mode]);

  /** 画布三件套 + 资源声明的持久化形态（frames 为空时不带键；version 写画布真实版本——
   * 未升级的旧图存回去仍是旧版本，重读时升级流会再次接管，而不是被盖成 v5） */
  const graphOut = (): FlowGraph => ({
    version: graph.version ?? 6,
    /* 运行灯是运行态不是图结构：持久层一律剥成 idle，刷新/重启不残留旧灯 */
    nodes: nodes.map((n) => ({ ...n, status: 'idle' as const })),
    edges,
    ...(frames.length ? { frames } : {}),
    /* 选卡/集群声明随实验落盘：重进编辑页回填，不依赖会话还活着 */
    resource: resourceDecl(),
  });

  /*
   * 自动保存：画布结构改动后防抖 1 秒写回持久层（仅已保存实验；/workflow/new
   * 保持「保存时才落第一条记录」语义）。结构指纹剥掉运行灯——灯亮灯灭不触
   * 发写盘；升级提议待决时画布是原图占位，不写回。手动「保存」与运行前
   * 保存仍走各自即时路径，这里只兼底「改了忘存刷新即丢」。
   */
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

  /*
   * 保存实验：画布形态连同名称写回 flows 持久层。带 :id 的路由直接覆盖；
   * /workflow/new（无 id）先落一条新记录，再原地跳转到它的编辑地址——
   * 此后同一实例继续编辑，保存就稳定在「覆盖」这一档。
   */
  /*
   * 分享：导出 YAML 工程文件（导入入口在编排列表页，与新建编排并排）。
   * 走的是 graphOut 的全量形态（坐标/口位/slot/循环框都在），round-trip
   * 完整还原；运行定义 YAML（YAML 预览 tab）是给 python 会话的，不含
   * 画布几何，不承担分享职责。
   */
  const exportYamlFile = async () => {
    const text = stringifyYaml({ name: displayName, ...graphOut() });
    const fileName = `${displayName.replace(/[\\/:*?"<>|]/g, '_')}.yaml`;
    /*
     * 优先走 File System Access API：弹原生保存框，用户自己改文件名、选
     * 目录（Chromium 系可用）。用户取消保存框（AbortError）到此为止，
     * 不再落下载；环境不支持（Firefox/Safari/非安全上下文）退回直接下载
     * 兑底。
     */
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

  /*
   * 应用升级副本：确认后才替换编辑态。坐标/帧几何是纯展示，旧节点保原位；
   * 待确认项未清零时副本里仍有未知类型节点，画布按兜底卡片渲染，运行
   * 由会话侧的声明校验把住——用户手动处置后重新保存。替换不自动落盘：
   * 保存仍由用户显式触发。
   */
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

  /** 切示例：整图换掉并重新 fit 视角（在跑的运行不跟过去——产物留在它自己的 run 目录） */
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

  /** 任何图形改动都要过这里：代码被手改过时先问 fork 还是覆盖 */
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

  /**
   * 加节点到当前视野中心。组件面板和 AI 的「加个节点」都走这里。
   * 减掉半个节点的宽高是因为落点是左上角——不减的话新节点会偏在视野的右下角。
   */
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

  /*
   * 整对翻转顺序口朝向：正向 after左/then右（流从左穿到右），
   * 反向 then左/after右（流从右穿到左）——环下方那一段反向后整个环闭合。
   * 只有带 CTRL 口的节点可翻，已反向则回默认。
   */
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

  /*
   * 自定义组件名：空值视为清除（回落类型默认名）。只动显示层——
   * YAML/代码的 step 名仍按 type 派生，改名不产生结构 diff。
   */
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
      /* 成员驱动的框：删节点同步剔除成员；循环框至少要两个成员，剩下的不足就散框 */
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
      /*
       * 迭代边闭合即成框，三类迭代器同一条规则：流式（driver/challenger 的
       * 流向打分链）、离线（loader 的 batch 流向 encode——数据集是声明在框外，
       * loader 是迭代器在框内）与同步生成（loader 的 batch 流向 generate）。
       * 不是拖出迭代器就出框——消费者还没落位时循环无从闭合，框跟着边走才不悬空。
       * 框成员沿数据边收集环内阶段组件（lifecycle 判定，新增组件自动跟随）。
       */
      const fromType = nodes.find((n) => n.id === from)?.type;
      const toType = nodes.find((n) => n.id === to)?.type;
      const streaming = (fromType === 'streaming_driver' || fromType === 'challenger') && toPort !== 'after';
      /* 离线：loader 的 batch 流向任何每批阶段（train_step / model_forward…）即闭环 */
      const offline = fromType === 'dataloader' && !!toType
        && NODE_TYPES[toType]?.lifecycle === 'Stage';
      const colocate = fromType === 'dataloader' && toType === 'generate' && toPort === 'prompts';
      if (streaming || offline || colocate) {
        setGraph((g) => {
          /* 目标已在某个循环框里：不再重复建框（成员跨框共享会被 python 校验拒） */
          if ((g.frames ?? []).some((f) => f.memberIds?.includes(to))) return g;
          const mids = streaming
            ? edges
                .flatMap((e) => (e.from === from && e.to !== to ? [e.to] : []).concat(e.to === from && (e.toPort === 'after' || e.toPort === 'prompts') ? [e.from] : []))
                .filter((id) => nodes.some((n) => n.id === id && nodeDefOf(n)?.lifecycle === 'Stage'))
            : [];
          /*
           * 成员里已在别的框的节点剔除（如把已有框的 driver 再连给新阶段）——跨框
           * 共享是提交期硬拒，不能靠用户自查；全被剔除则不建框（toast 不再吹闭环）。
           */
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

  /**
   * 选中节点：把右侧面板开出来。
   *
   * 只有真的换了节点才回到参数页。无条件重置会把 openInspector 刚指定的那一页
   * 顶掉——点节点上的「问 AI」本来要直接开到 AI 页，被顶一下就只能看到参数页。
   *
   * 没选中节点时面板自然就不渲染了（靠 selectedNode 为空卡住），
   * 不需要再额外写一次 inspectorOpen。
   */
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

  /**
   * 画布 → 声明 JSON：params 数组转 dict（label 即参数名，与 registry 的
   * ParamSpec.name 对齐）、边字段名对齐 python 侧声明格式、循环框转训练帧
   * 声明（成员 + 把闭合回环的 CTRL 边登记为 feedback——环必须显式声明，
   * 同轮数据依赖成环会被校验拒绝）。只如实携带，闭包补全与拓扑在
   * python 会话里算。
   */
  const serializeGraph = () => {
    const typeOf = (id: string) => nodes.find((n) => n.id === id)?.type ?? '';
    const defOf = (id: string) => NODE_TYPES[typeOf(id)];
    /*
     * 资源页声明（左上角 GpuPicker）：本机模式给卡号（会话据此设
     * CUDA_VISIBLE_DEVICES 并规划 DeviceGroup），集群模式给 ray 地址 + 总卡数。
     * 只如实携带；空本机卡表会被会话响亮拒绝（空分配 = 没有 GPU）。
     */
    const resource: WorkflowResourceDecl = resourceDecl();
    return {
      version: graph.version ?? 6,
      /* 声明身份跟实验走（flow id）：同一预设开两个实验各自有会话与声明身份 */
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
      /*
       * 只有带成员的框才进提交：无成员的是纯视觉分区（GraphFrame 契约：没给
       * memberIds 就是手排坐标的视觉框），发出去会被 python 以「members 不能
       * 为空」硬拒——历史编辑残留的空框（memberIds: []）同样不携带。序号在
       * 这层就别让它带进提交面。
       */
      frames: frames
        .filter((f) => (f.memberIds ?? []).length > 0)
        .map((f) => {
        const members = f.memberIds ?? [];
        /* v3 帧契约：sources 必须明确列出全部 Iterator 成员；consumers 是全部
         * 非 source 成员（覆盖全部带 effects 的节点）；budget_owner 是其中
         * 真正的训练节点；feedback 只登记回到 source 的 CTRL 回环边——数据边
         * 绝不能进 feedback（那会被豁免出同轮依赖，图就断了）。 */
        const sources = members.filter((id) => defOf(id)?.lifecycle === 'Iterator');
        const consumers = members.filter((id) => defOf(id)?.lifecycle !== 'Iterator');
        const owner = consumers.find((id) => (defOf(id)?.effects ?? []).includes('train'));
        return {
          /* 帧身份必须带上：后端 FrameSpec 要求非空 id（会话拒绝空身份），
           * 画布的 frame id 就是这个身份，序列化层无权丢字段。 */
          id: f.id,
          name: f.label,
          members,
          sources,
          consumers,
          budget_owner: owner ?? consumers[0] ?? '',
          /* feedback 只登记「回到本框 source 的 CTRL 回环」；成员内其余 CTRL 边
           * （如 train.then→sync.after）是正向顺序，属同轮依赖，绝不能豁免。 */
          feedback: edges
            .filter((e) => members.includes(e.from) && sources.includes(e.to))
            .filter((e) => findPortOf(nodes.find((n) => n.id === e.to), e.toPort, 'in')?.type === 'CTRL')
            .map((e) => e.id),
        };
      }),
    };
  };

  /** 串行读本次请求快照；历史终态与冷启动 idle 都不能结束本次等待。 */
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
        /* 会话状态机推进暂停/恢复（按钮之外还有 AI 控制卡这条入口） */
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
      /* runId 故意保留：输出页的 preview 继续打这个常驻会话。 */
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

  /*
   * 回到页面时接管本实验的常驻会话：切走再回来（组件卸载重挂）或刷新后，
   * 运行态（在途运行、节点灯、停止/释放入口）从服务端会话快照恢复。会话
   * 本体常驻 vite 侧不受页面切换影响，丢的只是前端引用——这里把引用接回。
   */
  const restoreSession = (key: string) => {
    void (async () => {
      let snapshot: WorkflowSessionSnapshot | null;
      try {
        snapshot = await getWorkflowSessionByKey(key);
      } catch {
        return; /* 网关故障不挡编辑，保持全新状态 */
      }
      if (!snapshot || activeRun.current || submittingRef.current) return;
      const session = snapshot.session;
      if (['released', 'lost'].includes(session.state)) return;
      setRunId(session.id);
      /* 资源页按最近一次提交生效的声明回填：切页回来选卡不丢，重新运行
       * 不会因为「选卡丢了只勾了一张」而被放置规划拒绝。落盘声明已回填
       * 时跳过——快照是上次运行的旧声明，不能盖掉用户之后的新选择。 */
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
      /* 已结束的运行：一次性恢复节点灯、用过的边与日志，不启动轮询 */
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
        /* 日志拉不到不影响其余恢复 */
      }
    })();
  };

  const [panelOpen, setPanelOpen] = useState(true);

  /** 提交与执行分开：提交中只锁入口，节点转动必须等真实 node.running。 */
  const beginRun = (target?: string) => {
    if (submittingRef.current || activeRun.current) return;
    /* 旧图未确认升级副本前禁止执行：画布真实版本 < 6 的提交声明会被会话响亮
     * 拒绝，在这里提前拦住并把升级对话框立起来，不让用户拿报错猜原因；
     * 升级服务失败（无 offer）时同样拦住，但只警告不开空对话框。 */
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
    /* 占位行：会话启动（含冷启动 bootstrap）期间日志面板不空转，首轮轮询
     * 拉回真实日志后自然覆盖 */
    setLogLines([t('wf.startingSession')]);
    setLogOpen(true);
    /* 已落盘的实验：把这次跑的画布形态先写回持久层，列表页看到的与跑的一致 */
    if (flowId) {
      saveFlow(flowId, { graph: graphOut() })
        .catch((error) => toast.error(String(error)));
    }
    void (async () => {
      try {
        const submission = await startWorkflowRun(serializeGraph(), {
          /* 会话 key 跟实验走：同预设的多个实验不共享常驻会话，update 不互相顶 */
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

  /** 单点与整体提交共享入口；目标闭包只由后端实际执行计划决定。 */
  const runNode = (id: string) => {
    if (nodes.some((n) => n.id === id)) beginRun(id);
  };

  /*
   * 预热常驻会话：进编辑页就把冷启动（python import + ray + DeviceGroup
   * 声明，实测十秒级）藏在用户看图的时间里，首次点运行不再干等。已保存
   * 实验等加载完成（选卡回填就位）才预热，拿默认选卡预热会规划错
   * DeviceGroup；未保存实验等选卡落定。防抖合并连续改卡；同 key 已有活
   * 会话时后端只复用不重起。预热后改选卡的 rebuild_required 由运行提交
   * 路径对从未运行过的会话自动释放重建兜底。失败静默：预热是优化不是
   * 前置条件，运行提交会重走 ensureSession 并报真实错误。
   */
  useEffect(() => {
    if (submittingRef.current || activeRun.current) return;
    if (flowId && !flowLoaded.current) return;
    const res = resourceDecl();
    /* remote 只需端点就绪（模型在 server 上，无卡可探）；url 空则不预热 */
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

  /**
   * 启停控制。AI 的控制卡片和工具条上的按钮走的是同一条路。
   *
   * pause/resume/stop 都发会话命令，不关闭常驻资源；pause 在下一个
   * 节点边界生效（运行中的节点完成），resume 立即恢复调度。
   */
  const control = (op: 'start' | 'pause' | 'resume' | 'stop') => {
    if (op === 'start') {
      beginRun();
      return;
    }
    /* 刷新后 activeRun 已丢：停不下东西，得让点按钮的人知道而不是静默吞掉 */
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

  /**
   * 释放常驻会话：终止 source、关闭模型/采样器/工具，GPU 归还。会话与
   * 资源常驻（刷新不释放）的代价由这里兑现——不再需要现场时显式释放。
   * 释放后同 key 再提交会自动重建会话；运行中须先停止再释放。
   */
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

  /** 按下标改参数。节点本来没有 params 时，先从类型默认值实体化一份 */
  const setParamAt = (nodeId: string, index: number, value: string) =>
    guard(() =>
      setNodes((ns) =>
        ns.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                /* 与面板同源：面板渲染的是 paramsOf 合并列表，下标必须对齐
                 * 同一份列表；写回合并全量，preset 覆盖子集从此不再遮蔽默认参数 */
                params: paramsOf(n).map((p, i) =>
                  i === index ? { ...p, value } : p,
                ),
              }
            : n,
        ),
      ),
    );

  /** AI 提议被点了应用。注意这是唯一一条 AI 能改到图上的路径 */
  const applyAction = (a: AiAction) => {
    if (a.kind === 'control') {
      control(a.op);
      return;
    }
    if (a.kind === 'addNode') {
      const label = nodeLabel(NODE_TYPES[a.typeKey], t) || a.typeKey;
      /* 裸提议（无参数/连线/进环）走老路：落一个默认节点让用户自己接 */
      if (!a.params && !a.connections?.length && !a.frameId) {
        addAtViewCenter(a.typeKey);
        toast.success(t('wf.nodeAdded', { label }));
        return;
      }
      /* 完整提议：节点 + 参数 + 连线 + 进环一次 guard 原子落图。
       * 不走 connect()：它的自动建框读的是闭包里的旧节点表，看不见
       * 刚落的新节点；AI 路径的进环由 frameId 显式声明，不靠自动推断。 */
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
      /* 两端都是已有节点：出卡时已校验端口/类型，这里只防应用前节点被删。
       * 不自动建框：AI 路径的进环由 add_node 的 frameId 显式声明（同 addNode 口径） */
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
      {/* 画布应用用细工具条，不用大标题页头 */}
      <div className="bg-background border-border/60 flex h-[46px] flex-none items-center gap-2.5 border-b px-3">
        <Link
          to={mod.path}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs transition-colors"
        >
          <ChevronLeft className="size-3" />
          {t(mod.label)}
        </Link>
        {/* 实验名就地可改：输入为空时回落来源脚手架的名（placeholder），保存时一并落盘 */}
        <Input
          className="h-7 w-44 text-sm font-medium"
          value={flowName}
          placeholder={t(preset.label)}
          title={displayName}
          onChange={(e) => setFlowName(e.target.value)}
        />

        {/* 示例切换：拆成组件后「怎么接」本身就是知识，先给几张能跑的 */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="text-muted-foreground gap-1.5">
              {t('wf.switchPreset')}
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
          {/* 用单选组而不是普通菜单项：这是「当前在看哪张图」，得有个选中标记 */}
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

        {/* 训练类型：同一脚手架的两种拓扑，切换即整图重建 */}
        <SegmentedControl
          value={trainType}
          onChange={(v) => loadPreset(preset.key, v as TrainType)}
          options={[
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
            {/*
              警示色直接用 amber 而不是主题色：这是「有件事没对齐」的通用信号。
              底色用半透明的同色，这样深浅两套皮肤下都不用各配一个值。
            */}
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
          {/* 运行控制面唯一入口：运行中暂停/停止，暂停中恢复/停止。
              助手抽屉不再重复这套按钮，AI 提议的启停卡也走同一个 control() */}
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
          {/* 悬浮全局配置面板：左上角常驻入口，可收起；提交运行时生效 */}
          {panelOpen ? (
            <div className="border-border bg-card/95 absolute left-56 top-2 z-30 w-72 rounded-xl border p-3 shadow-lg">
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
                {/* 展览模式锁档：本机选卡档不展示（收敛 effect + 服务端守卫双保险） */}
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
          {/* 换成 CodeBlock 之后顺带有了复制——这两份内容本来就是要拿去用的 */}
          <CodeBlock code={view === 'yaml' ? yaml : code} label={view === 'yaml' ? 'YAML' : t('wf.viewCode')} />
          <div className="text-muted-foreground mt-2.5 text-xs">
            {t('wf.genHint')}
          </div>
        </div>
      )}

      {/*
       * 运行日志抽屉：跨全宽钉在页面底部。启动即展开并跟随滚动；失败时强制摊开
       * （报错文案、Traceback、compile 期拒绝都在这里）；[workflow] 边界行着色成
       * 节段标记，扫一眼就知道跑到哪个节点。收起后留一条细横条可随时再摊开。
       */}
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
            {/*
              「先不动」得自己占一个按钮：原来「覆盖手改」挂在弹窗的取消位上，
              于是按 Esc 或点遮罩关掉弹窗，手改的代码就被静默丢掉了。
              会丢东西的动作不能是关窗口的副作用。
            */}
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

      {/*
       * 旧图升级确认：存在 choices 时先展示升级问题和原图占位，禁止执行；
       * 用户确认副本后才替换编辑态（reject 一律不改画布，只关弹窗）。
       */}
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
