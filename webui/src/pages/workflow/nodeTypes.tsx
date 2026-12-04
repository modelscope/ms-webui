// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import { REGISTRY_NODE_TYPES, UNKNOWN_NODE_DEF } from './registryNodes';
import registryData from './registry.json';
import type { MessageKey } from '@/i18n';

/** Node type registry: the single definition source for which components exist on the workflow canvas. Deliberately no monolithic "SFT training" node—the training loop really tunes loss, advantage estimation, reward and metrics, which a single node leaves unconfigurable. Training is split into: sample → reward → advantage → loss → train loop, each its own node. Adding a node type = one entry here; the component panel, canvas and YAML generation follow automatically */

/** Port data types. Both ends of an edge must share a type and the canvas blocks mismatches; port dots and edge colors come from the type, so a glance tells what a wire carries */
/* Channel semantics (kind -> schema). Full set of 20 kinds; PORT_TYPES derives from this */
const registryChannels: Record<string, unknown> = registryData.channels as Record<string, unknown>;

/** Display layer of channels (color + label key). The semantic source of truth is registry.json's channels (20 kinds); this table only handles looks, both merged into PORT_TYPES in the derivation loop below. Kinds in channels but not configured here fall back to the default color instead of crashing; kinds configured here but removed from channels (e.g. REWARD/ADV/SIGNAL in old graphs) keep their entries so old canvas data still renders */
const PORT_DISPLAY: Record<string, { label: MessageKey; color: string }> = {
  MODEL: { label: 'wf.portModel', color: '#3B82F6' },
  DATA: { label: 'wf.portData', color: '#A855F7' },
  SAMPLER: { label: 'wf.portSampler', color: '#0EA5E9' },
  /** Trajectories. One TRAJ wire carries a batch of trajectories (batch × num_generations), each with input_ids / labels / logprobs / turns; score columns and training targets (advantages/returns/old_*) are trajectory fields, not separate wires */
  TRAJ: { label: 'wf.portTraj', color: '#22D3EE' },
  /** Forward output (ModelOutput). logps/values/logits/embeddings are its profile fields, not separate wire types; the forward role (reference/teacher/old policy/critic) is expressed by the consuming port (ref_out/teacher_out/old_out/value_out) */
  MODEL_OUTPUT: { label: 'wf.portModelOutput', color: '#34D399' },
  /** Environment pool. One ENV wire is a batch of env slots, index-aligned with trajectories */
  ENV: { label: 'wf.portEnv', color: '#84CC16' },
  TOOL: { label: 'wf.portTool', color: '#D946EF' },
  REWARD: { label: 'wf.portReward', color: '#EAB308' },
  ADV: { label: 'wf.portAdv', color: '#F97316' },
  METRIC: { label: 'wf.portMetric', color: '#14B8A6' },
  ENDPOINT: { label: 'wf.portEndpoint', color: '#10B981' },
  /** Empty token (ordering). Components are lambdas: data edges already imply happens-before, so CTRL wires are only for ordering with no data dependency to attach to, e.g. publish after training, generate after publish */
  CTRL: { label: 'wf.portCtrl', color: '#64748B' },
  /** Source handle (registry reference port). Consuming it does not trigger take—the loader→driver prompt flow, batch acks and loop cursors go through it. It once lacked a display entry among the 20 channel kinds and fell into the gray fallback, rendering as a labelless orphan in the legend (always visible in GRPO/PPO presets) */
  SOURCE: { label: 'wf.portSource', color: '#D8B4FE' },
  /* --- Resource channels (scope kinds) --- */
  DATASET: { label: 'wf.portDataset', color: '#9333EA' },
  ROLLOUT: { label: 'wf.portRollout', color: '#06B6D4' },
  GROUP_RULE: { label: 'wf.portGroupRule', color: '#DB2777' },
  BATCH: { label: 'wf.portBatch', color: '#C084FC' },
  SIGNAL: { label: 'wf.portSignal', color: '#34D399' },
  TRAIN_BATCH: { label: 'wf.portTrainBatch', color: '#2DD4BF' },
  STEP: { label: 'wf.portStep', color: '#94A3B8' },
  PUBLISH: { label: 'wf.portPublish', color: '#2563EB' },
  SYNC: { label: 'wf.portSync', color: '#0D9488' },
  ARTIFACT: { label: 'wf.portArtifact', color: '#F59E0B' },
  /* Channels removed from the contract but kept in old graph data: render only, never generated in new graphs (v5 contract removal: REWARD/ADV/SIGNAL wrappers demoted to trajectory fields or MODEL_OUTPUT; templates/loss/optimizers/scoring demoted to params, no corresponding wires) */
  TEMPLATE: { label: 'wf.portTemplate', color: '#8B5CF6' },
  SCORER: { label: 'wf.portScorer', color: '#E11D48' },
  OPTIMIZER: { label: 'wf.portOptimizer', color: '#DC2626' },
  LOSS: { label: 'wf.portLoss', color: '#EF4444' },
  CKPT: { label: 'wf.portCkpt', color: '#F59E0B' },
  OPTIMIZER_SPEC: { label: 'wf.portOptimizerSpec', color: '#DC2626' },
  TRAINER: { label: 'wf.portTrainer', color: '#475569' },
};

/* channels is the full truth; legacy names configured here are merged in so old graphs still render */
export const PORT_TYPES: Record<string, { label: MessageKey; color: string }> = {};
for (const kind of Object.keys(PORT_DISPLAY)) {
  PORT_TYPES[kind] = PORT_DISPLAY[kind];
}
for (const kind of Object.keys(registryChannels)) {
  if (!PORT_TYPES[kind]) {
    PORT_TYPES[kind] = { label: kind as MessageKey, color: '#6B7280' };
  }
}

export type PortTypeKey = keyof typeof PORT_TYPES;

/** Minimal shape of a translate function (for pure-function injection), isomorphic to useT's t */
export type TFn = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** Display name of a node type: translation key if present, otherwise the registry label; '' when def is missing */
export function nodeLabel(def: NodeTypeDef | undefined, t: TFn): string {
  return def ? (def.labelKey ? t(def.labelKey) : def.label) : '';
}

/** Display name of a node instance: custom name (node.name) wins, falls back to the type name. Used by canvas node titles and the inspector header—display only, never enters generated output (YAML/code step names still derive from type via stepNames) */
export function nodeDisplayName(node: GraphNode, def: NodeTypeDef | undefined, t: TFn): string {
  return node.name?.trim() || nodeLabel(def, t);
}

export interface PortDef {
  key: string;
  label: string;
  type: PortTypeKey;
  /** Many-input port: one port takes multiple edges, each with a slot (consumer-side param name). The edge layer allows multiple connections (normal ports replace on reconnect); the serializer requires slot */
  many?: boolean;
  /** Port identity (registry PortSpec.role): whether a MODEL output is the policy or base view, whether a MODEL input wants a KL anchor or a teacher—the type system only guarantees "both are MODEL"; role says what the wire plays in the algorithm. Shown next to compatible ports when connecting */
  role?: string;
  /** Extra heterogeneous channels a consumer port accepts (export of backend PortSpec.accepts, e.g. train_step.batch declares ['DATA','BATCH']): an edge is valid if the source type equals this port's type or hits this table—same rules as backend graph validation, otherwise legal preset edges would be rejected when reconnected by hand */
  acceptedKinds?: string[];
}

export interface NodeParam {
  label: string;
  value: string;
  /** Param type declared by the registry (str/int/float/bool/list/dict). Not read by the display layer; the serializer uses it to convert panel string values back to real JSON types—the v3 contract requires typed params, panel input is always text, and conversion happens at the submit boundary rather than in each component */
  ptype?: string;
  /** Enum values declared by the registry; when non-empty the panel renders a dropdown instead of free text */
  options?: string[];
  /** Param sections. Consecutive params with the same group cluster into one section with a small heading—nodes with many clearly categorized params (training cells) use it to separate "main chain / knobs / observation" so a dozen flat rows stay findable. Unset params go to the unnamed section, flat as before */
  group?: MessageKey;
}

export interface NodeTypeDef {
  key: string;
  /** Raw display label (registry.json's Chinese label, for verbatim contexts like AI context) */
  label: string;
  /** Translation key of the display label; takes precedence over label in UI rendering */
  labelKey?: MessageKey;
  /** Component panel group */
  category: MessageKey;
  /** Node accent color (by group), used by the title bar */
  color: string;
  icon: ReactNode;
  inputs: PortDef[];
  outputs: PortDef[];
  /** Param summary shown in the node body */
  params: NodeParam[];
  /** Lifecycle and effects (declared by the registry, used to determine member roles when serializing frames): Resource never enters a loop frame; Iterator becomes frame sources; members with effects must be covered by consumers. Not read by the display layer, read by the serializer */
  lifecycle?: string;
  effects?: string[];
  /** Whether it can run standalone. Pure declaration nodes (data, model, optimizer) have no notion of running */
  runnable?: boolean;
  /** One-line tooltip for the component panel */
  hint?: MessageKey;
  /** Code node: the node body shows an editable Python snippet instead of a param table. Hosts free-form logic that can't be parameterized, e.g. action_mapper */
  code?: string;
  /** Port locking. true means the user may not change this node's connections. Used only on the trajectory filter: its three data streams (trajectories, logprobs, advantages) must enter and leave together, and advantages must be computed upstream of the filter. Changing either gives wrong training results without errors—port types all match, so validators can't catch it. Lift once a graph-level validator can express cross-node constraints */
  lockedPorts?: boolean;
}

/** Full set of canvas node types = backend registry (single source of truth). Semantics (ports, params, categories) come from registry.json; icons/colors/hints are pure display in the registryNodes UI_EXTRAS table. Adding a component = add a descriptor in registry.py + rerun export + add a UI_EXTRAS row */
/* Missing-key fallback (Proxy): node types removed but present in v4 graphs (policy_endpoint / reduce / reward_shape etc.) have no def in the registry, and any direct NODE_TYPES[type] dereference would crash. Missing keys resolve to the UNKNOWN_NODE_DEF gray placeholder (no ports or params, not connectable or runnable), so old graph loading, upgrade-copy preview and YAML/code export render a placeholder instead of unmounting the page. Panels/type lists are unaffected (Object.values/in bypass the get trap and enumerate only registered types) */
export const NODE_TYPES: Record<string, NodeTypeDef> = new Proxy(REGISTRY_NODE_TYPES, {
  get: (types, type: string) => types[type] ?? UNKNOWN_NODE_DEF,
});



/** Component panel group order, top to bottom along the training loop's data flow */
export const CATEGORY_ORDER: MessageKey[] = [
  'wf.catInput',
  'wf.catSampler',
  'wf.catAgentEnv',
  'wf.catRewardAdv',
  'wf.catLoss',
  'wf.catMetric',
  'wf.catLoop',
  'wf.catAfter',
];

export const NODE_TYPE_LIST = Object.values(NODE_TYPES);

/** Node run state. Individual nodes can run standalone, so state hangs on the node rather than the graph */
export type NodeStatus = 'idle' | 'running' | 'done' | 'failed';

/** A node on the graph. This is the authoring format of the workflow: presets.ts hand-placed coordinates, YAML/code generation, AI context and output simulation all read it. The canvas converts it to React Flow's node structure, and the conversion happens only in NodeCanvas */
export interface GraphNode {
  id: string;
  type: string;
  x: number;
  y: number;
  status: NodeStatus;
  /** Custom component name: shown first on canvas and inspector, falls back to the type name when empty/unset; never enters YAML/code output */
  name?: string;
  /** Per-node override of default params */
  params?: NodeParam[];
  /** Current content of a code node, overriding the type's default snippet */
  code?: string;
  /** Side override for ordering ports (CTRL): port key → 'left' | 'right'. Data ports are fixed (inputs left, outputs right); only empty-token ports can flip—loop-back wires then follow the layout without crossing. Click the port name on the node to toggle */
  portSides?: Record<string, 'left' | 'right'>;
}

/** Panel values are always strings, the v3 contract wants typed params: converted at the submit boundary per the registry-declared type */
export function serializeNodeParams(node: GraphNode): Record<string, unknown> {
  return Object.fromEntries(paramsOf(node).map((p) => {
    if (!p.ptype || p.ptype === 'str') return [p.label, p.value];
    try {
      return [p.label, JSON.parse(p.value)];
    } catch {
      return [p.label, p.value];
    }
  }));
}

/** Loop container. A translucent frame drawn one layer below the nodes, marking "this block reruns every step". Two uses: with memberIds it's real ownership—frame position is computed from member coordinates and follows dragged nodes, never leaving the frame; without members it's a purely visual partition (hand-placed, drifts when dragged). Iterator components (stream producers like driver) use it to frame themselves and their consumers, distinguishing "these nodes iterate" from one-shot pipelines */
export interface GraphFrame {
  id: string;
  label: MessageKey;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Note in the frame's top-right corner, stating the loop condition */
  note?: MessageKey;
  color?: string;
  /** Member node ids: when given, the frame wraps the member bbox automatically (follows dragging) */
  memberIds?: string[];
}

export interface GraphEdge {
  id: string;
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
  /** Slot name of a many-input port. In the v3 protocol every edge of a many port carries a slot, the real consumer-side param name (e.g. the loss param of train_step.arguments)—not decoration: the backend pairs by (slot, value), and a many edge without a slot has nowhere to land at runtime */
  slot?: string;
}

/** Node width. Only width remains from the former hand-computed layout constants (HEADER_H / PORT_TOP / PORT_GAP / portY() / nodeHeight()): ports are React Flow <Handle>s, node height is driven by content, fitView is built in. Width stays because it's a design constraint (how many nodes fit in a column) and is needed to compute the centering offset when adding a node from the component panel */
export const NODE_W = 208;

/** Look up a port definition; used for edge colors and type validation */
export function findPort(
  typeKey: string,
  portKey: string,
  dir: 'in' | 'out',
): PortDef | undefined {
  const def = NODE_TYPES[typeKey];
  if (!def) return undefined;
  return (dir === 'in' ? def.inputs : def.outputs).find((p) => p.key === portKey);
}

/** Effective params of a node: registry defaults as the base, node overrides consumed in label order. node.params is an override subset—presets list only the items they change (e.g. advantage lists estimator/num_generations only). Returning the subset alone would hide the remaining registry params (e.g. kwargs) from the panel and from set_node_param, so defaults form the base with overrides on top; overrides missing from the registry are appended. Duplicate labels (traj_filter's two drop_if) are consumed in order without misalignment. Panel/canvas/YAML/submit/apply-proposal all go through here */
export function paramsOf(node: GraphNode): NodeParam[] {
  const defaults = NODE_TYPES[node.type].params;
  if (!node.params) return defaults;
  const pending = [...node.params];
  const merged = defaults.map((d) => {
    const i = pending.findIndex((o) => o.label === d.label);
    if (i < 0) return d;
    const [o] = pending.splice(i, 1);
    return { ...d, value: o.value };
  });
  return [...merged, ...pending];
}

/** Node-level type definition: built-in types take the registry shape directly; code components declare ports and lifecycle in their own params (instance-level, the type-level def is an empty shell), synthesized here. Canvas rendering, edge validation and the inspector share this single entry—otherwise dynamic ports would have no dots, edges no handle to attach, and code nodes would be unreachable islands on the canvas */
export function nodeDefOf(node: GraphNode): NodeTypeDef | undefined {
  const def = NODE_TYPES[node.type];
  if (!def || node.type !== 'code_component') return def;
  const raw = (name: string): string | undefined =>
    paramsOf(node).find((p) => p.label === name)?.value;
  const ports = (name: string): PortDef[] => {
    const text = raw(name);
    if (typeof text !== 'string' || !text.trim()) return [];
    try {
      const list = JSON.parse(text) as Array<Record<string, unknown>>;
      return list
        .filter((p) => p && typeof p.key === 'string' && typeof p.kind === 'string')
        .map((p) => ({
          key: String(p.key),
          label: String(p.key),
          type: String(p.kind) as PortDef['type'],
          role: p.role ? String(p.role) : undefined,
          many: p.many === true,
        }));
    } catch {
      /* Malformed declaration JSON is treated as no ports: node rendering doesn't crash and edge validation rejects naturally */
      return [];
    }
  };
  const lifecycle = typeof raw('lifecycle') === 'string' ? String(raw('lifecycle')) : def.lifecycle;
  return { ...def, inputs: ports('ports_in'), outputs: ports('ports_out'), lifecycle };
}

/** Look up ports by node: edge validation entry for dynamic ports (like findPort but takes a node instance) */
export function findPortOf(
  node: GraphNode | undefined,
  portKey: string,
  dir: 'in' | 'out',
): PortDef | undefined {
  if (!node) return undefined;
  const def = nodeDefOf(node);
  if (!def) return undefined;
  return (dir === 'in' ? def.inputs : def.outputs).find((p) => p.key === portKey);
}
