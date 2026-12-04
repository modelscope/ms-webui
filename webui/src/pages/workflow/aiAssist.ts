// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { replyLanguageSystem, tStatic, useT } from '@/i18n';
import type { AiMessage, ActionState } from '@/components/AiChatPanel';
import { messageId, reconcileEngineMessages, toEngineDisplay, userMessage } from '@/components/AiChatPanel';
import { pushChat } from '@/store/chats';
import {
  submitTurn,
  openTurnLive,
  abortTurn,
  fetchConvHistory,
  fetchPendingPageTools,
  resolvePageTool,
  type PageToolSpec,
} from '@/api/turns';
import { translateHistoryMessages } from '@/api/translate';
import type { ChatMessage } from '@/api/models';
import type { GraphEdge, GraphFrame, GraphNode, NodeParam } from './nodeTypes';
import { NODE_TYPES, findPortOf, nodeLabel, paramsOf } from './nodeTypes';
import type { TFn } from './nodeTypes';
import registryData from './registry.json';
import type { RegistryComponent, RegistryParam, RegistryPort } from './registryNodes';
import { mathDocOf, paramDocOf, portRoleOf } from './registryDocs';

/* Source of truth for the effective param view is nodeTypes (shared by canvas/panel/submit); forwarded here to existing consumers (NodeInspector etc.), see nodeTypes.paramsOf */
export { paramsOf } from './nodeTypes';

/** Custom canvas name (node.name) wins. AI context uses the "alias (type name)" form: the alias is what the user sees, the type name is the structure the model knows */
function displayLabelOf(node: GraphNode | undefined, t: TFn): string {
  const typeLabel = nodeLabel(NODE_TYPES[node?.type ?? ''], t);
  const custom = node?.name?.trim();
  if (!custom || custom === typeLabel) return typeLabel;
  return typeLabel ? `${custom}（${typeLabel}）` : custom;
}

/** AI assist layer of the workflow page: AiAction (proposals the AI may make), offline scripts (keyword-match fallback with offline-tagged messages when no model is available), and the engine-backed chat hook useFlowAiChat (turns run on the server engine; actions come back via the page-tool suspend protocol). Core invariant: the AI never edits the graph directly, it only proposes—each proposal is an action card applied by the user, since the graph is the single source of truth and silent edits would be untraceable. Proposals go through tool-calling (set_node_param / add_node / add_edge / flow_control / describe_component page tools: engine suspends, page shows card, user applies) */

/** Actions the AI may propose. Deliberately narrow: only these can be safely applied in one click */
export type AiAction =
  | {
      kind: 'param';
      /** Target node id */
      nodeId: string;
      /** Param name, matching NodeParam.label */
      label: string;
      /** New value */
      to: string;
    }
  | {
      kind: 'addNode';
      typeKey: string;
      note: string;
      /** Params attached to the node on creation (label → string value); type defaults when omitted */
      params?: Record<string, string>;
      /** Edges attached to the node on creation: the new node's end is written as 'new' and replaced with the real id on apply */
      connections?: { from: string; fromPort: string; to: string; toPort: string }[];
      /** Loop frame to place the node in (appended to memberIds); outside any frame when omitted */
      frameId?: string;
    }
  | {
      kind: 'addEdge';
      /** Both ends are existing graph nodes (edges of a new node go through addNode's connections) */
      from: string;
      fromPort: string;
      to: string;
      toPort: string;
      note: string;
    }
  | { kind: 'control'; op: 'start' | 'pause' | 'resume' | 'stop' };

/** One workflow-page message. The message shape is generic; only the proposal type is page-specific */
export type FlowMessage = AiMessage<AiAction>;

/** Context attached when asking the AI: with a node it asks about that node, otherwise about the whole graph */
export interface AiContext {
  node?: GraphNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Loop frames (only those with members are real ownership): the assistant needs to know where loops are to place new stages inside */
  frames?: GraphFrame[];
  presetLabel: string;
  running: boolean;
}

function paramValue(node: GraphNode, label: string): string | undefined {
  return paramsOf(node).find((p) => p.label === label)?.value;
}

function reply(text: string, actions?: AiAction[]): FlowMessage {
  return {
    id: messageId(),
    role: 'assistant',
    text,
    actions,
    states: actions?.map(() => 'pending' as ActionState),
    /* Script output: the panel marks this message as "local demo" to distinguish it from LLM replies */
    offline: true,
  };
}

/** Opening line for the single-node view: states what this node does and what it is connected to */
export function nodeIntro(node: GraphNode, ctx: AiContext, t: TFn): FlowMessage {
  const def = NODE_TYPES[node.type];
  const upstream = ctx.edges
    .filter((e) => e.to === node.id)
    .map((e) => displayLabelOf(ctx.nodes.find((n) => n.id === e.from), t))
    .filter(Boolean);
  const downstream = ctx.edges
    .filter((e) => e.from === node.id)
    .map((e) => displayLabelOf(ctx.nodes.find((n) => n.id === e.to), t))
    .filter(Boolean);

  const lines = [t('wf.aiNodeIntroTitle', { label: displayLabelOf(node, t), hint: def.hint ? t(def.hint) : '' })];
  lines.push(
    upstream.length
      ? t('wf.aiUpstream', { list: [...new Set(upstream)].join(t('wf.listSep')) })
      : t('wf.aiNoUpstream'),
  );
  lines.push(
    downstream.length
      ? t('wf.aiDownstream', { list: [...new Set(downstream)].join(t('wf.listSep')) })
      : t('wf.aiNoDownstream'),
  );
  if (def.lockedPorts) {
    lines.push(t('wf.aiLockedNote'));
  }
  lines.push(t('wf.aiAskAnything'));
  return reply(lines.join('\n'));
}

/** Opening line for the whole-graph view. Same wording as the graph fallback, kept in one place here */
export function flowIntro(ctx: AiContext, t: TFn): FlowMessage {
  return askAi('', ctx, t);
}

/** Fake AI: keyword-matched scripts. Each script answers a question that will really be asked, citing current graph values so it reads as if it knows the graph. The page falls back to it when no model is configured in models.json */
export function askAi(question: string, ctx: AiContext, t: TFn): FlowMessage {
  const q = question.toLowerCase();
  const node = ctx.node;

  /* ---- Control: start / pause ---- */
  if (/暂停|停一下|停下|pause/.test(q)) {
    return reply(
      ctx.running ? t('wf.aiPauseRunning') : t('wf.aiPauseIdle'),
      ctx.running ? [{ kind: 'control', op: 'pause' }] : [{ kind: 'control', op: 'start' }],
    );
  }
  if (/继续|恢复|resume/.test(q)) {
    return reply(t('wf.aiResume'), [{ kind: 'control', op: 'resume' }]);
  }
  if (/停止|终止|别跑了|stop|kill/.test(q)) {
    return reply(t('wf.aiStop'), [{ kind: 'control', op: 'stop' }]);
  }
  if (/跑起来|启动|开始训|运行|开跑|start|run/.test(q)) {
    return reply(
      t('wf.aiStart', { n: ctx.nodes.length, m: ctx.edges.length }),
      [{ kind: 'control', op: 'start' }],
    );
  }

  /* ---- GPU memory ---- */
  if (/oom|显存|内存不够|out of memory|爆了/.test(q)) {
    const trainer = ctx.nodes.find((n) => n.type === 'train_step');
    const cur = trainer ? paramValue(trainer, 'micro_batch_size') : undefined;
    const actions: AiAction[] =
      trainer && cur && Number(cur) > 1
        ? [{ kind: 'param', nodeId: trainer.id, label: 'micro_batch_size', to: '1' }]
        : [];
    return reply(
      t('wf.aiOom', { cur: cur ? t('wf.aiOomCur', { cur }) : '' }),
      actions,
    );
  }

  /* ---- Zero advantage ---- */
  if (/优势.*0|advantage.*0|全对|全错|方差/.test(q)) {
    const adv = ctx.nodes.find((n) => n.type === 'advantage');
    const numGen = adv ? paramValue(adv, 'num_generations') : undefined;
    return reply(
      t('wf.aiAdvZero', { ng: numGen ? t('wf.aiNg', { n: numGen }) : '' }),
    );
  }

  /* ---- Speed ---- */
  if (/慢|快一点|速度|太久|加速|slow|faster|speed|too long|accelerate/.test(q)) {
    const rollout = ctx.nodes.find(
      (n) => n.type === 'rollout' || n.type === 'generate',
    );
    const gen = rollout ? paramValue(rollout, 'num_generations') : undefined;
    const actions: AiAction[] =
      rollout && gen && Number(gen) > 4
        ? [{ kind: 'param', nodeId: rollout.id, label: 'num_generations', to: '4' }]
        : [];
    return reply(
      t('wf.aiSpeed', { gen: gen ? t('wf.aiGenNow', { n: gen }) : '' }),
      actions,
    );
  }

  /* ---- Trajectory misalignment ---- */
  if (/错位|对不上|对齐|过滤|丢样本|filter|misalign|out of sync/.test(q)) {
    return reply(t('wf.aiMisalign'));
  }

  /* ---- Learning rate ---- */
  if (/学习率|lr|learning rate/.test(q)) {
    return reply(t('wf.aiLr'));
  }

  /* ---- Node-context fallbacks ---- */
  if (node) {
    const def = NODE_TYPES[node.type];
    const ps = paramsOf(node);
    return reply(
      t('wf.aiNodeFallback', {
        label: displayLabelOf(node, t),
        params: ps.map((p) => `· ${p.label} = ${p.value}`).join('\n'),
        hint: def.hint ? t(def.hint) : '—',
      }),
    );
  }

  /* ---- Whole-graph fallback ---- */
  return reply(
    t('wf.aiGraphFallback', {
      preset: ctx.presetLabel,
      n: ctx.nodes.length,
      m: ctx.edges.length,
      state: ctx.running ? t('wf.aiStateRunning') : t('wf.aiStateIdle'),
    }),
  );
}

/** Turn a proposal into its card representation. Translation lives here, not in the panel: the panel is generic and doesn't know which node a nodeId is (the create page's proposals target form fields and have no nodes at all) */
export function describeAction(a: AiAction, nodes: GraphNode[], t: TFn): { label: string; heavy?: boolean } {
  /* Control (start/stop) is far heavier than a param change; give it a prominent color */
  return { label: actionLabel(a, nodes, t), heavy: a.kind === 'control' };
}

function actionLabel(a: AiAction, nodes: GraphNode[], t: TFn): string {
  if (a.kind === 'param') {
    const n = nodes.find((x) => x.id === a.nodeId);
    const label = n ? displayLabelOf(n, t) : a.nodeId;
    const cur = n ? paramValue(n, a.label) : undefined;
    return t('wf.aiActParam', {
      label,
      param: a.label,
      from: cur ? `${cur} → ` : t('wf.aiActSetTo'),
      to: a.to,
    });
  }
  if (a.kind === 'addNode') {
    let label = t('wf.aiAddNode', { label: nodeLabel(NODE_TYPES[a.typeKey as GraphNode['type']], t) || a.typeKey });
    const p = Object.keys(a.params ?? {}).length;
    const e = a.connections?.length ?? 0;
    if (p || e) label += t('wf.aiAddNodeWiring', { p, e });
    if (a.frameId) label += t('wf.aiAddNodeFrame', { frame: a.frameId });
    return label;
  }
  if (a.kind === 'addEdge') {
    return t('wf.aiAddEdge', { from: `${a.from}:${a.fromPort}`, to: `${a.to}:${a.toPort}` });
  }
  const ops = { start: t('wf.aiOpStart'), pause: t('task.pause'), resume: t('task.resume'), stop: t('task.stop') };
  return ops[a.op];
}

/** Raw registry text (single source of truth for ports/params): describe_component reads it directly, bypassing the NODE_TYPES display projection, which drops options/doc and would leave dict params without key names */
const REGISTRY_COMPONENTS = registryData.components as Record<string, RegistryComponent>;

/** Default value to text: objects/arrays via JSON, scalars via String (same as panel defaults) */
function paramDefaultText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** Small models often double-JSON-encode nested object/array params into strings (seen with Qwen3.5-4B add_node: params/connections arrive as JSON strings). Decode one JSON layer first; return the original value if decoding fails and let the caller reject by shape with a named reason */
function unwrapJsonArg(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

/** Same validation as manual canvas connections (port exists / types compatible incl. acceptedKinds / locked components), shared by add_node inline edges and add_edge. Returns an error message, '' on success */
function checkWiring(src: GraphNode, fromPort: string, dst: GraphNode, toPort: string): string {
  const pa = findPortOf(src, fromPort, 'out');
  const pb = findPortOf(dst, toPort, 'in');
  if (!pa || !pb) {
    return `Port not found: ${src.id}:${fromPort} -> ${dst.id}:${toPort}; look up output ports on the source node and input ports on the target node in the registry declaration.`;
  }
  if (pa.type !== pb.type && !(pb.acceptedKinds ?? []).includes(pa.type)) {
    return `Port type mismatch: ${src.id}:${fromPort} (${pa.type}) -> ${dst.id}:${toPort} (${pb.type}).`;
  }
  const locked = NODE_TYPES[src.type]?.lockedPorts ? src.type : NODE_TYPES[dst.type]?.lockedPorts ? dst.type : '';
  if (locked) return `Connection rejected: ${locked} is a wiring-locked component; its params can be changed but it cannot be wired.`;
  return '';
}

function portLine(p: RegistryPort): string {
  const flags = `${p.many ? 'many ' : ''}${p.optional ? 'optional ' : ''}`.trim();
  const accepts = p.accepted_kinds?.length ? ` (also accepts ${p.accepted_kinds.join('/')})` : '';
  return `- ${p.key} [${p.kind}]${flags ? ` ${flags}` : ''}: ${portRoleOf(p.role)}${accepts}`;
}

function paramLine(type: string, p: RegistryParam): string {
  const head = `- ${p.name} (${p.type ?? 'str'}${p.required ? ', required' : ''}, default ${paramDefaultText(p.default) || 'none'})`;
  const opts = p.options?.length ? `; enum: ${p.options.map((o) => String(o)).join(' / ')}` : '';
  const doc = p.doc ? `; ${paramDocOf(type, p.name, p.doc)}` : '';
  return `${head}${opts}${doc}`;
}

/** Full registry declaration of a component (port table + param domains): the assistant checks it for real port keys and param names before wiring or setting params, instead of guessing nonexistent names like ref_model/kl_coeff. Unknown types return an error listing all available types so the model can self-correct */
export function describeComponentText(type: string): string {
  const c = REGISTRY_COMPONENTS[type];
  if (!c) {
    return `No component of type ${type}; available types: ${Object.keys(REGISTRY_COMPONENTS).join(' / ')}.`;
  }
  const lines = [`Component ${c.type} (${nodeLabel(NODE_TYPES[type], tStatic)}, ${c.lifecycle}): ${mathDocOf(c.type, c.math_doc)}`];
  lines.push('Input ports:', ...(c.ports_in.length ? c.ports_in.map(portLine) : ['(none)']));
  lines.push('Output ports:', ...(c.ports_out.length ? c.ports_out.map(portLine) : ['(none)']));
  lines.push('Params:', ...(c.params.length ? c.params.map((p) => paramLine(c.type, p)) : ['(none)']));
  return lines.join('\n');
}

/** Text summary of the graph: the body of the system prompt. Facts only (types/params/edges), no interpretation */
export function graphContextText(ctx: AiContext, t?: TFn): string {
  const lines: string[] = [];
  lines.push(`Flow "${ctx.presetLabel}": ${ctx.nodes.length} node(s), ${ctx.edges.length} edge(s), run state ${ctx.running ? 'running' : 'idle'}.`);
  /* Available types come from the registry, not the current graph: listing only on-graph types makes the assistant mistake "not on the graph" for "not on the platform" (code_component / model_forward were wrongly asserted nonexistent when absent). Object.keys bypasses the Proxy get trap, so it enumerates only real registered types without unknown placeholders */
  lines.push(`Available component types (add_node can add any of them, not limited to those already on the graph): ${Object.keys(NODE_TYPES).join(' / ')}.`);
  lines.push('Payload facts: each trajectory carries rollout_logps (per-token logprobs from the sampler) and response_token_ids; a model_forward node can output training-side logps (outputs=["logps"]) - connect it to the old_out port of advantage and set kwargs={"log_rollout_offpolicy_metrics": true} to get training-inference consistency diagnostics (rollout_correction/*) on the metric port.');
  lines.push('add_node can carry params (param name -> string value), connections (one end written as "new", the other end using an on-graph node id and a port key) and frameId (put into an existing loop frame) in one call - adding the node, setting params, wiring and entering the loop land as one card; do not add a lone node.');
  lines.push('To add an edge between two existing nodes use add_edge (both ends use node ids from the graph summary and registry port keys); reconnecting a single-input port replaces the old edge.');
  lines.push('Port keys and param names follow the registry: before wiring or setting params (especially dicts like loss_kwargs/kwargs) call describe_component(type) for that component\'s port table and param domains instead of guessing names by convention (e.g. the reference forward connects to advantage.ref_out or train_step.reference, not an invented ref_model).');
  /* Loop frames are iteration scopes: a new stage that must rerun every step has to go inside. Only frames with members are listed; purely visual partitions have no memberIds and no runtime semantics */
  for (const f of ctx.frames ?? []) {
    if (!(f.memberIds ?? []).length) continue;
    const label = t ? t(f.label) : f.label;
    lines.push(`- Loop frame ${f.id} (${label}): members ${f.memberIds!.join(', ')}`);
  }
  for (const n of ctx.nodes) {
    const def = NODE_TYPES[n.type];
    const params = paramsOf(n)
      .map((p) => `${p.label}=${p.value}`)
      .join(', ');
    /* Custom name first, type name second: both match when the model references a node */
    const custom = n.name?.trim();
    const baseLabel = def ? (t ? nodeLabel(def, t) : def.label) : n.type;
    const label = custom ? `${custom} (${baseLabel})` : baseLabel;
    lines.push(`- Node ${n.id} (${label})${params ? `: ${params}` : ''}`);
  }
  for (const e of ctx.edges) {
    lines.push(`- Edge ${e.from}:${e.fromPort} -> ${e.to}:${e.toPort}`);
  }
  return lines.join('\n');
}

export const ASSISTANT_SYSTEM_PROMPT = `You are the flow assistant of the ms-swift visual orchestration page. The user is working on a training flow graph assembled by drag and drop; answer questions about this graph.
Rules:
- Be concise and direct: conclusion first, then reasons; when citing real values on the graph, use node ids or param names.
- Before wiring or setting params, call describe_component(type) for the registry's real port keys and param names/domains; do not guess by convention (the reference forward is advantage.ref_out / train_step.reference, GRPO's KL coefficient is loss_kwargs.beta and the entropy bonus is entropy_coef). When a proposal is rejected (port/param missing), check the registry, correct and resend; do not conclude "the platform cannot do it" from that - only say it cannot be done, and why, when the registry has been checked and has no such capability.
- To change params, add nodes or wire for the user, call set_node_param / add_node / add_edge: changes are listed as cards and only land on the graph when the user clicks "Apply" - just explain in the reply why the proposal is made, do not rush the user to apply. add_node carries params, connections and loop-frame membership at once: when wiring a component for the user, propose the params and the wiring together and do not add a lone unwired node; to add an edge between two existing nodes use add_edge, and do not promise to "wire it later" without calling the tool.
- To start/stop the flow for the user, call flow_control (start/pause/resume/stop; an approval card pops up first and it runs only after the user confirms).
- When unsure, say so; do not invent params or nodes that are not on the graph.`;

/** Session-bucket ChatMessage → panel display message: shared base (workflow-page user messages carry no images). Chain-of-thought/tool calls/tool results go as structured fields for the panel's collapse cards (same as the chat page) */
const toDisplay = (m: ChatMessage): FlowMessage => toEngineDisplay<AiAction>(m);

/** The five page tools of the workflow page (schema submitted with each turn; executors live on the page and return via the suspend protocol) */
const FLOW_PAGE_TOOLS: PageToolSpec[] = [
  {
    name: 'set_node_param',
    description: 'Change one param of one node to a new value. The change is listed as a card and only lands on the graph when the user clicks "Apply".',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string', description: 'Target node id (as listed in the graph summary)' },
        label: { type: 'string', description: 'Param name (the param label of the node)' },
        to: { type: 'string', description: 'New value (always a string)' },
      },
      required: ['nodeId', 'label', 'to'],
    },
  },
  {
    name: 'add_node',
    description:
      'Add a component node to the graph, with params, connections and loop-frame membership in the same call - one card lands atomically. Takes effect only when the user clicks "Apply". When wiring a component for the user, always carry full connections (one end written as "new"); a lone node is the same as not wired.',
    parameters: {
      type: 'object',
      properties: {
        typeKey: { type: 'string', description: 'Component type key (any type in the registry; the full set is the available component type list in the graph summary)' },
        note: { type: 'string', description: 'Why add this node (shown on the card)' },
        params: {
          type: 'object',
          description: 'Param name -> new value (always strings; the param name must be a label declared by that type, e.g. tokenizer/outputs of model_forward)',
          additionalProperties: { type: 'string' },
        },
        connections: {
          type: 'array',
          description: 'Edges landing together with the node. Each has exactly one end as "new" (the new node) and the other end using a node id from the graph summary; ports use registry keys (e.g. out/trajectory/model/old_out)',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string', description: 'Source node id or "new"' },
              fromPort: { type: 'string', description: 'Source output port key' },
              to: { type: 'string', description: 'Target node id or "new"' },
              toPort: { type: 'string', description: 'Target input port key' },
            },
            required: ['from', 'fromPort', 'to', 'toPort'],
          },
        },
        frameId: { type: 'string', description: 'Loop frame id to put the new node into (listed in the graph summary); a stage that must rerun every step has to go inside a loop' },
      },
      required: ['typeKey', 'note'],
    },
  },
  {
    name: 'add_edge',
    description:
      'Add an edge between two existing nodes (both ends use node ids from the graph summary). Port existence and type compatibility are validated before the card is shown; lands on the graph only when the user clicks "Apply", reconnecting a single-input port replaces the old edge. To add a new node together with its edges use add_node, not this tool.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Source node id (already on the graph)' },
        fromPort: { type: 'string', description: 'Source output port key (declared by the registry, e.g. model/out/trajectory)' },
        to: { type: 'string', description: 'Target node id (already on the graph)' },
        toPort: { type: 'string', description: 'Target input port key (declared by the registry, e.g. model of model/ref_out/sync)' },
        note: { type: 'string', description: 'Why add this edge (shown on the card)' },
      },
      required: ['from', 'fromPort', 'to', 'toPort'],
    },
  },
  {
    name: 'flow_control',
    description: 'Start / pause / resume / stop the run of the whole flow (start/pause/resume/stop). Needs user approval before it runs.',
    parameters: {
      type: 'object',
      properties: { op: { type: 'string', enum: ['start', 'pause', 'resume', 'stop'], description: 'Operation to run' } },
      required: ['op'],
    },
    /* approval text is not baked here: send recomputes it per turn in the UI language (see useFlowAiChat.send) */
  },
  {
    name: 'describe_component',
    description:
      'Look up the registry declaration of one component type: input/output ports (key, kind, role) and all params (name, type, default, enum, doc). Call it for the real port keys and param names before wiring or setting params (especially dicts like loss_kwargs/kwargs); do not guess by convention. Read-only, no approval needed.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Component type key (from the available component type list in the graph summary, e.g. advantage/train_step/loss/model_forward)' },
      },
      required: ['type'],
    },
  },
];

/** Global dedupe table for page tool calls: the whole-graph drawer and node panel are two hook instances that may subscribe to the same session at once (both panels open), so execute only on first sight of a callId—otherwise cards and results would double. callId is a UUID, no cross-session collisions */
const seenPageCallIds = new Set<string>();

/** Executors of suspended calls (callId → executor): after a model switch in a single-stream session, card decisions/tool results still route to the executor captured at suspension time (same lifetime as seenPageCallIds) */
const pageToolExecutors = new Map<string, string>();

/** AI chat hook for the workflow page (shared by the whole-graph drawer FlowAssistant and node panel NodeInspector): turns run on the server engine (single-writer: history compaction, model streaming and persistence all in the engine); action proposals go through the page-tool suspend protocol (engine suspends → page shows card → user applies → result returns and the turn resumes). Falls back to the offline scripts askAi when no model is available (no engine submit) */
export function useFlowAiChat({
  baseConv,
  model,
  apiKey,
  ctx,
  t,
  onControl,
  confirmBeforeApply,
  onAction,
}: {
  /** Session anchor: saved experiments pass `wf-<flowId>` (reopening the canvas resumes the conversation), unsaved pass '' (first message creates a temp session) */
  baseConv: string;
  /** Current model id ('' = no model, send falls back to offline scripts); only the executor, history is model-independent */
  model: string;
  /** Session token for the MS default model: submitted with each turn for auth (models.json entries don't pass it) */
  apiKey?: string;
  ctx: () => AiContext;
  t: TFn;
  onControl: (op: 'start' | 'pause' | 'resume' | 'stop') => void;
  /** "Confirm before apply" preference: when off, proposals are applied to the graph as soon as the card appears (same semantics as PageAssistant); defaults to requiring confirmation */
  confirmBeforeApply?: boolean;
  /** Apply callback for non-control proposals (set param / add node / add edge); used by auto-apply, same path as the card button */
  onAction?: (a: AiAction) => void;
}) {
  const [messages, setMessages] = useState<FlowMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  /* Session id: '' = not started (first message creates a temp one); SSE subscription and results are anchored on it */
  const [convId, setConvId] = useState(baseConv);
  /* UI language: the reply-language directive derives from it (the directive is system content, not UI copy, so it is emitted directly without t) */
  const { locale } = useT();
  /* Graph and control callbacks live in the component render—effect closures go stale, so read current values via ref */
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const controlRef = useRef(onControl);
  controlRef.current = onControl;
  const apiKeyRef = useRef(apiKey);
  apiKeyRef.current = apiKey;
  const confirmRef = useRef(confirmBeforeApply);
  confirmRef.current = confirmBeforeApply;
  const actionRef = useRef(onAction);
  actionRef.current = onAction;
  /* Display-time translation of fetched history: shown in the current UI language, stored text untouched; translations cached in localStorage (trainbench-msgtr), zero model calls on hit. ref lets the stale SSE closure (deps: convId only) read the latest language and token */
  const trHistory = (history: ChatMessage[]): Promise<ChatMessage[]> =>
    translateHistoryMessages({
      locale,
      model,
      apiKey: apiKeyRef.current,
      msgs: history,
    });
  const trHistoryRef = useRef(trHistory);
  trHistoryRef.current = trHistory;

  /* Sole exit for showing cards: with auto-apply (confirmBeforeApply=false and the page provided an apply callback) it applies to the graph immediately and marks the card applied; otherwise the card waits for the user. Only called for new proposals—history replay re-inserts old cards via reconcile and never re-applies them */
  const propose = (actions: AiAction[]): boolean => {
    const auto = confirmRef.current === false && !!actionRef.current;
    if (auto) actions.forEach((a) => actionRef.current!(a));
    setMessages((ms) => [
      ...ms,
      {
        id: messageId(),
        role: 'assistant',
        text: t('assistant.proposeChanges'),
        actions,
        states: actions.map(() => (auto ? 'applied' : 'pending') as ActionState),
      },
    ]);
    return auto;
  };

  /* Card exit for offline-script replies: honors auto-apply—non-control proposals are really applied and marked applied when auto (preference off and apply callback present); control (start/stop) is a heavy operation and never auto-executed (same semantics as engine flow_control approval), it stays pending for the user. Side effects happen outside setState: updaters may run twice under StrictMode, so graph changes must not go inside an updater */
  const pushScripted = (scripted: FlowMessage) => {
    if (!scripted.actions?.length) {
      setMessages((ms) => [...ms, scripted]);
      return;
    }
    const auto = confirmRef.current === false && !!actionRef.current;
    const states = scripted.actions.map((a) => {
      if (!auto || a.kind === 'control') return 'pending' as ActionState;
      actionRef.current!(a);
      return 'applied' as ActionState;
    });
    setMessages((ms) => [...ms, { ...scripted, states }]);
  };

  /* On mount or session switch, fetch single-stream history from the server (engine is the single writer, survives refresh/reopen): history is model-independent (fixed '*' bucket), switching models neither refetches nor moves buckets. After the bucket is rebuilt, local pending cards are re-inserted by reconcile; when the bucket is still empty because convId just changed on first message, local optimistic messages are left alone */
  useEffect(() => {
    if (!convId) return;
    const conv = convId;
    void fetchConvHistory(conv)
      .then(trHistoryRef.current)
      .then((history) => {
        if (!history.length) return;
        setMessages((ms) => reconcileEngineMessages(ms, history, toDisplay));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId, locale]);

  /* Switch session (history dropdown): target history is fetched by the effect above; a new session clears messages and the panel adds the opening line when messages are empty */
  const switchConv = (id: string) => {
    if (streaming) return;
    setConvId(id);
    setMessages([]);
  };

  /* Page tool execution surface: the engine suspends calls upward (SSE page-tool event or resume replay); this shows cards (param/addNode, waiting for the user to apply) or executes control (flow_control, approval already done by the engine), then returns the result to resume the turn. flow_control is not re-executed on resume replay—avoids accidental start/stop on refresh; the receipt asks the user to use the canvas buttons */
  const runPageTool = async (
    call: { id: string; name: string; arguments: string },
    replay: boolean,
    executor?: string,
  ) => {
    if (seenPageCallIds.has(call.id)) return;
    seenPageCallIds.add(call.id);
    /* Remember the actual executor: if the user switches models later, results still route to it */
    const exec = executor ?? model;
    pageToolExecutors.set(call.id, exec);
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
    } catch {
      await resolvePageTool(convId, exec, call.id, 'Arguments are not valid JSON; resend the complete arguments.');
      return;
    }
    let result = '';
    if (call.name === 'set_node_param') {
      const nodeId = String(args.nodeId ?? '');
      const label = String(args.label ?? '');
      const to = String(args.to ?? '');
      const node = ctxRef.current().nodes.find((n) => n.id === nodeId);
      if (node && label) {
        const auto = propose([{ kind: 'param', nodeId, label, to }]);
        result = auto
          ? 'Confirm-free mode is on: the param change was written to the graph automatically.'
          : 'A param-change card was listed; the graph changes only when the user clicks "Apply", the apply result is not echoed back, check it on the graph.';
      } else {
        result = `No node ${nodeId} on the graph, or the param name is empty; resend with a node id and param name from the graph summary.`;
      }
    } else if (call.name === 'add_node') {
      const typeKey = String(args.typeKey ?? '');
      const note = String(args.note ?? '');
      /* `in` bypasses the Proxy get trap: NODE_TYPES[typeKey] always returns a placeholder for missing keys, so using it as a guard would give any string a gray card */
      if (!(typeKey && typeKey in NODE_TYPES)) {
        result = `No component of type ${typeKey}; resend with a key from the available component type list in the graph summary.`;
      } else {
        /* Params/connections/frame membership are validated one by one before showing cards: invalid proposals are rejected with a named reason so the model can correct and resend, instead of producing a card that only fails on apply */
        const def = NODE_TYPES[typeKey];
        const ctxNow = ctxRef.current();
        const params: Record<string, string> = {};
        let invalid = '';
        /* params/connections may arrive double-JSON-encoded as strings from small models: decode one layer first, reject by shape if still wrong (Object.entries on a string enumerates char indexes, producing unfixable receipts like "no param 0") */
        const paramsRaw = unwrapJsonArg(args.params);
        const paramsObj = paramsRaw != null && typeof paramsRaw === 'object' && !Array.isArray(paramsRaw)
          ? (paramsRaw as Record<string, unknown>) : null;
        if (args.params != null && paramsObj === null) {
          invalid = 'params must be an object of "param name -> value" (do not JSON-encode it twice into a string); resend.';
        }
        for (const [label, value] of Object.entries(paramsObj ?? {})) {
          if (!def.params.some((p) => p.label === label)) {
            invalid = `Type ${typeKey} has no param ${label}; available params: ${def.params.map((p) => p.label).join(', ') || '(none)'}.`;
            break;
          }
          params[label] = String(value);
        }
        const connections: { from: string; fromPort: string; to: string; toPort: string }[] = [];
        const newNode: GraphNode = { id: 'new', type: typeKey, x: 0, y: 0, status: 'idle' };
        const connRaw = unwrapJsonArg(args.connections);
        if (!invalid && args.connections != null && !Array.isArray(connRaw)) {
          invalid = 'connections must be an array of edge objects (do not JSON-encode it twice into a string); resend.';
        }
        if (!invalid) {
          for (const raw of Array.isArray(connRaw) ? connRaw : []) {
            const c = (raw ?? {}) as Record<string, unknown>;
            const from = String(c.from ?? '');
            const fromPort = String(c.fromPort ?? '');
            const to = String(c.to ?? '');
            const toPort = String(c.toPort ?? '');
            if ((from === 'new') === (to === 'new')) {
              invalid = `Edge ${from}:${fromPort} -> ${to}:${toPort} must have exactly one end as "new" (the new node).`;
              break;
            }
            const other = ctxNow.nodes.find((n) => n.id === (from === 'new' ? to : from));
            if (!other) {
              invalid = `No node ${from === 'new' ? to : from} on the graph; use a node id from the graph summary.`;
              break;
            }
            const pa = findPortOf(from === 'new' ? newNode : other, fromPort, 'out');
            const pb = findPortOf(to === 'new' ? newNode : other, toPort, 'in');
            if (!pa || !pb) {
              invalid = `Port not found: ${from}:${fromPort} -> ${to}:${toPort}; look up output ports on the source node and input ports on the target node in the registry declaration.`;
              break;
            }
            /* Same compatibility rules as manual canvas connections (incl. acceptedKinds heterogeneous channels) */
            const wiringErr = checkWiring(from === 'new' ? newNode : other, fromPort, to === 'new' ? newNode : other, toPort);
            if (wiringErr) {
              invalid = wiringErr;
              break;
            }
            connections.push({ from, fromPort, to, toPort });
          }
        }
        const frameId = args.frameId ? String(args.frameId) : undefined;
        if (!invalid && frameId && !(ctxNow.frames ?? []).some((f) => f.id === frameId && (f.memberIds ?? []).length)) {
          const available = (ctxNow.frames ?? []).filter((f) => (f.memberIds ?? []).length).map((f) => f.id);
          invalid = `No loop frame ${frameId}; available: ${available.join(', ') || '(no loop frame on the graph)'}.`;
        }
        if (invalid) {
          result = invalid;
        } else {
          const auto = propose([{
            kind: 'addNode', typeKey, note,
            ...(Object.keys(params).length ? { params } : {}),
            ...(connections.length ? { connections } : {}),
            ...(frameId ? { frameId } : {}),
          }]);
          result = auto
            ? 'Confirm-free mode is on: the new node (with params and edges) was written to the graph atomically.'
            : 'An add-node card (with params and edges) was listed; it lands on the graph only when the user clicks "Apply".';
        }
      }
    } else if (call.name === 'add_edge') {
      const from = String(args.from ?? '');
      const fromPort = String(args.fromPort ?? '');
      const to = String(args.to ?? '');
      const toPort = String(args.toPort ?? '');
      const note = String(args.note ?? '');
      const ctxNow = ctxRef.current();
      const src = ctxNow.nodes.find((n) => n.id === from);
      const dst = ctxNow.nodes.find((n) => n.id === to);
      let invalid = '';
      if (!src || !dst) {
        invalid = `No node ${!src ? from : to} on the graph; add_edge only connects two existing nodes, to add a new node together with its edge use add_node (one end written as "new").`;
      } else {
        invalid = checkWiring(src, fromPort, dst, toPort);
        if (!invalid && ctxNow.edges.some((e) => e.from === from && e.fromPort === fromPort && e.to === to && e.toPort === toPort)) {
          invalid = `Edge ${from}:${fromPort} -> ${to}:${toPort} already exists, no need to connect it again.`;
        }
      }
      if (invalid) {
        result = invalid;
      } else {
        const auto = propose([{ kind: 'addEdge', from, fromPort, to, toPort, note }]);
        result = auto
          ? 'Confirm-free mode is on: the edge was written to the graph automatically; reconnecting a single-input port replaces the old edge.'
          : 'An edge card was listed; it lands on the graph only when the user clicks "Apply", reconnecting a single-input port replaces the old edge.';
      }
    } else if (call.name === 'flow_control') {
      const op = String(args.op ?? '');
      if (['start', 'pause', 'resume', 'stop'].includes(op)) {
        if (replay) {
          result = 'The page was refreshed mid-control; it was not re-run automatically to avoid a wrong start/stop. Ask the user to control the run with the buttons on the canvas.';
        } else {
          controlRef.current(op as 'start' | 'pause' | 'resume' | 'stop');
          result = `Ran ${op} on the flow; the run indicator on the canvas is the source of truth for the state.`;
        }
      } else {
        result = `Unknown operation ${op} (only start/pause/resume/stop).`;
      }
    } else if (call.name === 'describe_component') {
      result = describeComponentText(String(args.type ?? ''));
    } else {
      result = `Unknown page tool ${call.name} (this panel registers no executor for it).`;
    }
    await resolvePageTool(convId, exec, call.id, result);
  };
  
  /* Engine turn delta subscription (SSE), isomorphic to the page assistant panel. Single-stream session: filtered by session only (the model is just the executor); events patch messages directly, engine-persisted messages are the single source of truth, single-stream history is fetched on turn-done as a reconciliation fallback; suspended page tools replay on reconnect */
  useEffect(() => {
    if (!convId) return;
    const conv = convId;
    void fetchPendingPageTools(conv).then((calls) => {
      for (const c of calls) void runPageTool(c, true, c.executor);
    });
    const close = openTurnLive(conv, (ev) => {
      if (ev.conv !== conv) return;
      switch (ev.type) {
        case 'sync':
          setStreaming((ev.models ?? []).length > 0);
          return;
        case 'turn-start':
          setStreaming(true);
          return;
        case 'user': {
          const incoming = ev.message;
          if (!incoming) return;
          setMessages((ms) => {
            const last = ms[ms.length - 1];
            if (last?.role === 'user' && last.text === incoming.content) return ms;
            return [...ms, userMessage(incoming.content)];
          });
          return;
        }
        case 'assistant-start':
          setMessages((ms) => [...ms, { id: messageId(), role: 'assistant', text: '', pending: true }]);
          return;
        case 'delta':
          setMessages((ms) => {
            const last = ms[ms.length - 1];
            if (!last || last.role !== 'assistant') return ms; /* Out-of-order guard */
            /* Chain-of-thought and body accumulate separately: the panel's collapse cards show "thinking..." progress from it */
            return [
              ...ms.slice(0, -1),
              {
                ...last,
                text: last.text + (ev.content ?? ''),
                reasoning: (last.reasoning ?? '') + (ev.reasoning ?? ''),
              },
            ];
          });
          return;
        case 'page-tool': {
          if (!ev.call) return;
          void runPageTool(ev.call, false, ev.executor);
          return;
        }
        case 'assistant':
        case 'tool':
        case 'error': {
          /* Complete engine-persisted message: tail alignment replaces only this turn's streaming pending message. role alone is not enough—page tool card messages are also assistant messages inserted at the tail (page-tool), and replacing them on the engine's pre-resume persist event would make the card vanish for good (intermittent under timing races) */
          const incoming = ev.message;
          if (!incoming) return;
          setMessages((ms) => {
            const disp = toDisplay(incoming);
            const last = ms[ms.length - 1];
            if (last?.role === 'assistant' && last.pending && incoming.role === 'assistant') {
              return [...ms.slice(0, -1), disp];
            }
            return [...ms, disp];
          });
          return;
        }
        case 'turn-done':
          setStreaming(false);
          /* Reconciliation fallback: single-stream history is fetched and rebuilt, local pending cards re-inserted (same semantics as the page assistant—the engine bucket holds only receipt text, a full reset would wipe proposal cards the user hasn't applied yet) */
          void fetchConvHistory(conv)
            .then(trHistoryRef.current)
            .then((history) => {
              if (!history.length) return;
              setMessages((prev) => reconcileEngineMessages(prev, history, toDisplay));
            });
          return;
      }
    });
    return close;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);

  /* Approval surface for suspended engine turns (flow_control etc.): polled and rendered—decisions go via POST, the engine resumes the turn. Same pattern as the page assistant panel's approval polling */
  const [approvals, setApprovals] = useState<
    { id: string; title: string; reason: string; command?: string }[]
  >([]);
  const [engineAlways, setEngineAlways] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!convId) {
      setApprovals([]);
      return;
    }
    const conv = convId;
    const tick = async () => {
      try {
        const res = await fetch(`/api/headless/approvals?conv=${encodeURIComponent(conv)}`);
        if (!res.ok) return;
        const r = (await res.json()) as {
          approvals?: { id: string; title: string; reason: string; command?: string }[];
        };
        setApprovals(r.approvals ?? []);
      } catch {
        /* Approval surface temporarily unreachable: retry next tick */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 5000);
    return () => clearInterval(timer);
  }, [convId]);
  const resolveEngineApproval = (id: string, approve: boolean, allowCommand: boolean) => {
    setApprovals((prev) => prev.filter((a) => a.id !== id));
    void fetch(`/api/headless/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve, ...(allowCommand ? { alwaysAllow: true } : {}) }),
    }).catch(() => undefined);
  };

  const send = async (text: string) => {
    if (!text || streaming) return;
    const conv = convId || `wf${Date.now().toString(36)}`;
    if (conv !== convId) setConvId(conv);
    const title = text.length > 16 ? `${text.slice(0, 16)}…` : text;
    /* Session belongs to the workflow page: visible only in the canvas assistant / node inspector lists, not in the chat page */
    pushChat(conv, title, 'workflow');
    setMessages((ms) => [...ms, userMessage(text)]);
    /* No model available: fall back to offline scripts (no engine submit, no persistence)—keeping the canvas busy is the existing workflow-page fallback; the engine path presumes a model */
    if (!model) {
      pushScripted(askAi(text, ctxRef.current(), t));
      return;
    }
    setStreaming(true);
    const ctxNow = ctxRef.current();
    const focus = ctxNow.node
      ? `Node currently selected by the user: ${ctxNow.node.id} (${nodeLabel(NODE_TYPES[ctxNow.node.type], t)}). Answer questions about it first.\n\n`
      : '';
    /* flow_control approval text is computed in the current UI language: the engine bakes registry strings into suspended cards and module constants can't follow the language, so this tool's approval section is rebuilt on each turn submit (suspended cards keep the language at submit time; a language switch takes effect next turn) */
    const pageTools: PageToolSpec[] = FLOW_PAGE_TOOLS.map((spec) =>
      spec.name === 'flow_control'
        ? { ...spec, approval: { title: t('assistant.flowControlTitle'), reason: t('assistant.flowControlReason') } }
        : spec,
    );
    const isNew = conv !== convId;
    const r = await submitTurn(conv, {
      text,
      models: [model],
      system: [replyLanguageSystem(locale), `${ASSISTANT_SYSTEM_PROMPT}\n\n${focus}Current graph:\n${graphContextText(ctxNow, t)}`],
      tools: [],
      pageTools,
      /* MS default model is not in models.json: the token is handed to the engine with each turn (x-swift-api-key header) */
      ...(apiKeyRef.current ? { apiKey: apiKeyRef.current } : {}),
      /* Single stream: history is model-independent, the model is only the next turn's executor */
      singleStream: true,
      /* A new session hands its title to the engine for registration (the server chats registry syncs to this machine so the home session list can show the conversation) */
      ...(isNew ? { title } : {}),
    });
    if ('error' in r) {
      setStreaming(false);
      setMessages((ms) => [...ms, { id: messageId(), role: 'assistant', text: t('wf.streamFail') }]);
    }
  };

  const stop = () => {
    if (!convId || !model) return;
    void abortTurn(convId, model);
  };

  return {
    messages,
    setMessages,
    streaming,
    send,
    stop,
    convId,
    switchConv,
    approvals,
    engineAlways,
    setEngineAlways,
    resolveEngineApproval,
  } satisfies {
    messages: FlowMessage[];
    setMessages: Dispatch<SetStateAction<FlowMessage[]>>;
    streaming: boolean;
    send: (text: string) => Promise<void>;
    stop: () => void;
    /** Current session id ('' = not started): selected value of the history dropdown */
    convId: string;
    switchConv: (id: string) => void;
    approvals: { id: string; title: string; reason: string; command?: string }[];
    engineAlways: Record<string, boolean>;
    setEngineAlways: Dispatch<SetStateAction<Record<string, boolean>>>;
    resolveEngineApproval: (id: string, approve: boolean, allowCommand: boolean) => void;
  };
}
