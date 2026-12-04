// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import {
  ArrowLeftRight, Brain, CloudUpload, Code, Database, Filter, FlaskConical, GitMerge,
  GraduationCap, Layers, Lock, Minimize2, Network, RefreshCw, RefreshCcw, Repeat, Rocket,
  Scale, Shuffle, Sigma, Thermometer, TrendingUp, Waves, Wrench, Zap, Globe,
} from 'lucide-react';
import registryData from './registry.json';
import type { MessageKey } from '@/i18n';
import type { NodeParam, NodeTypeDef, PortDef } from './nodeTypes';

/** registry.json-driven node type generation layer. Which ports and params a component has is defined solely by swift/dev/webui/registry.py on the Python side, exported by export.py to registry.json, which this file turns into canvas NodeTypeDef. Pure display info missing from the JSON (icons, colors, panel groups, hints, standalone runnability) is filled in by the UI_EXTRAS table below—single source for semantics, display layer for looks. Adding a backend component = add a descriptor in registry.py + one UI_EXTRAS row here */

export interface RegistryPort {
  key: string;
  kind: string;
  role: string;
  profiles?: string[];
  many?: boolean;
  optional?: boolean;
  /** Extra heterogeneous channels a consumer port accepts (export of backend PortSpec.accepts) */
  accepted_kinds?: string[];
}

export interface RegistryParam {
  name: string;
  label: string;
  /** v3 defaults are arbitrary JSON types (dict/list/bool/number/str); the display layer converts to text */
  default: unknown;
  doc?: string;
  options?: unknown[];
  group?: string;
  type?: string;
  required?: boolean;
}

export interface RegistryComponent {
  type: string;
  label: string;
  /** Resource / Iterator / Stage / Task: declarations of build and call counts, not background state */
  lifecycle: string;
  math_doc: string;
  ports_in: RegistryPort[];
  ports_out: RegistryPort[];
  params: RegistryParam[];
  factory?: string;
  effects?: string[];
  /** Display facet (algorithm/resource/runtime/output): exported with the descriptor since registry v5 */
  surface?: string;
}

/** Registry param section (Chinese) → display key; unmapped sections shown verbatim (en falls back to Chinese) */
const GROUP_KEYS: Record<string, MessageKey> = {
  放置: 'wf.grpPlacement',
  训练面: 'wf.grpTrainSide',
  模板: 'wf.grpTemplate',
  预处理: 'wf.grpPreprocess',
};

/** Registry default → panel text: objects/arrays via JSON, scalars via String, empty → '' */
function defaultToText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Each registry JSON param becomes a canvas param: label is the param name (English), matching the preset override format */
function paramFromRegistry(p: RegistryParam): NodeParam {
  return {
    label: p.name,
    value: defaultToText(p.default),
    ptype: p.type,
    options: p.options?.length ? p.options.map((o) => String(o)) : undefined,
    group: p.group ? (GROUP_KEYS[p.group] ?? (p.group as MessageKey)) : undefined,
  };
}

interface UiExtras {
  /** Panel grouping: follows the product reading flow (input → sampling → ...), not the registry's mathematical categories */
  category: MessageKey;
  /** Display name (registry's Chinese label mapped to a key here; falls back to the raw label) */
  labelKey?: MessageKey;
  color: string;
  icon: ReactNode;
  hint?: MessageKey;
  runnable?: boolean;
  /** Fully replaces registry-generated params (when backend defaults are too bare, use explanatory display values) */
  params?: NodeParam[];
  /** Code component: the node body shows an editable Python snippet */
  code?: string;
}

/** Same values as the C palette in nodeTypes.tsx (hand-written group colors there, passed by reference here) */
const COLORS = {
  input: '#3A6EA5',
  data: '#6D3FD1',
  rollout: '#0E7490',
  agent: '#3F6212',
  reward: '#A16207',
  adv: '#C2410C',
  loss: '#B4342B',
  loop: '#4F46E5',
  after: '#475569',
  code: '#334155',
};

/** Display info per backend component. Keys match registry.py's ComponentDescriptor.type one-to-one (lifecycle category doesn't decide display grouping—display follows the product reading flow); rename both sides together. New components without a labelKey fall back to the registry's Chinese label, no new locale keys */
const UI_EXTRAS: Record<string, UiExtras> = {
  model: {
    category: 'wf.catInput', labelKey: 'wf.nodeModel', color: COLORS.input, icon: <Brain />,
    hint: 'wf.hintPolicyModel',
  },
  dataset: {
    category: 'wf.catInput', labelKey: 'wf.nodeDataset', color: COLORS.data, icon: <Database />,
    hint: 'wf.hintDataset',
  },
  dataloader: {
    category: 'wf.catInput', labelKey: 'wf.nodeDataloader', color: COLORS.data, icon: <Layers />, runnable: true,
    hint: 'wf.hintDataloader',
  },
  sampler: {
    category: 'wf.catSampler', labelKey: 'wf.nodeSampler', color: COLORS.rollout, icon: <Zap />, runnable: true,
    hint: 'wf.hintSampler',
  },
  rollout: {
    category: 'wf.catSampler', labelKey: 'wf.nodeMultiTurnRollout', color: COLORS.rollout, icon: <ArrowLeftRight />, runnable: true,
    hint: 'wf.hintMultiTurnRollout',
  },
  generate: {
    category: 'wf.catSampler', labelKey: 'wf.nodeBatchRollout', color: COLORS.rollout, icon: <Repeat />, runnable: true,
    hint: 'wf.hintBatchRollout',
  },
  streaming_driver: {
    category: 'wf.catLoop', labelKey: 'wf.nodeStreamingDriver', color: COLORS.loop, icon: <Waves />, runnable: true,
    hint: 'wf.hintStreamingDriver',
  },
  encode: {
    category: 'wf.catInput', labelKey: 'wf.nodeEncode', color: COLORS.data, icon: <Shuffle />, runnable: true,
    hint: 'wf.hintEncode',
  },
  score: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeScore', color: COLORS.reward, icon: <Sigma />, runnable: true,
    hint: 'wf.hintScore',
  },
  scorer: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeRewardScorer', color: COLORS.reward, icon: <Scale />,
    hint: 'wf.hintRewardScorer',
  },
  loss: {
    category: 'wf.catLoss', labelKey: 'wf.nodeLossNode', color: COLORS.loss, icon: <Sigma />,
    hint: 'wf.hintLossNode',
  },
  group_rule: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeGroupRule', color: COLORS.reward, icon: <Scale />,
    hint: 'wf.hintGroupRule',
  },
  model_forward: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeModelForward', color: COLORS.adv, icon: <TrendingUp />, runnable: true,
    hint: 'wf.hintModelForward',
  },
  privileged_view: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodePrivilegedView', color: COLORS.adv, icon: <Layers />, runnable: true,
    hint: 'wf.hintPrivilegedView',
  },
  advantage: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeAdvantage', color: COLORS.adv, icon: <TrendingUp />, runnable: true,
    hint: 'wf.hintAdvantage',
  },
  select: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeTrajFilter', color: COLORS.adv, icon: <Filter />, runnable: true,
    hint: 'wf.hintTrajFilter',
  },
  kl_estimate: {
    category: 'wf.catRewardAdv', labelKey: 'wf.nodeKlEstimate', color: COLORS.adv, icon: <Lock />,
    hint: 'wf.hintKlEstimate',
  },
  temperature_calibration: {
    category: 'wf.catAfter', labelKey: 'wf.nodeTemperatureCalibration', color: COLORS.after, icon: <Thermometer />, runnable: true,
    hint: 'wf.hintTemperatureCalibration',
  },
  train_step: {
    category: 'wf.catLoop', labelKey: 'wf.nodeTrainStep', color: COLORS.loop, icon: <RefreshCw />, runnable: true,
    hint: 'wf.hintTrainStep',
  },
  weight_sync: {
    category: 'wf.catLoop', labelKey: 'wf.nodeWeightSync', color: COLORS.loop, icon: <RefreshCcw />,
    hint: 'wf.hintWeightSync',
  },
  weight_average: {
    category: 'wf.catLoop', labelKey: 'wf.nodeWeightAverage', color: COLORS.loop, icon: <RefreshCw />,
    hint: 'wf.hintWeightAverage',
  },
  checkpoint: {
    category: 'wf.catAfter', labelKey: 'wf.nodeCheckpoint', color: COLORS.after, icon: <CloudUpload />,
    hint: 'wf.hintCheckpoint',
  },
  toolset: {
    category: 'wf.catAgentEnv', labelKey: 'wf.nodeToolset', color: COLORS.agent, icon: <Wrench />,
    hint: 'wf.hintToolset',
  },
  sandbox_env: {
    category: 'wf.catAgentEnv', labelKey: 'wf.nodeSandboxEnv', color: COLORS.agent, icon: <Globe />, runnable: true,
    hint: 'wf.hintSandboxEnv',
  },
  api_endpoint: {
    category: 'wf.catInput', labelKey: 'wf.nodeApiModel', color: COLORS.input, icon: <Globe />,
    hint: 'wf.hintApiModel',
  },
  challenger: {
    category: 'wf.catSampler', labelKey: 'wf.nodeChallenger', color: COLORS.data, icon: <FlaskConical />, runnable: true,
    hint: 'wf.hintChallenger',
  },
  merge: {
    category: 'wf.catAfter', labelKey: 'wf.nodeMerge', color: COLORS.after, icon: <GitMerge />, runnable: true,
    hint: 'wf.hintMerge',
  },
  infer: {
    category: 'wf.catAfter', labelKey: 'wf.nodeInfer', color: COLORS.after, icon: <Layers />, runnable: true,
    hint: 'wf.hintInfer',
  },
  eval: {
    category: 'wf.catAfter', labelKey: 'wf.nodeEval', color: COLORS.after, icon: <Sigma />, runnable: true,
    hint: 'wf.hintEval',
  },
  deploy: {
    category: 'wf.catAfter', labelKey: 'wf.nodeDeploy', color: COLORS.after, icon: <Rocket />, runnable: true,
    hint: 'wf.hintDeploy',
  },
  quantize: {
    category: 'wf.catAfter', labelKey: 'wf.nodeQuantize', color: COLORS.after, icon: <Minimize2 />, runnable: true,
    hint: 'wf.hintQuantize',
  },
  hub_push: {
    category: 'wf.catAfter', labelKey: 'wf.nodeHubPush', color: COLORS.after, icon: <CloudUpload />, runnable: true,
    hint: 'wf.hintHubPush',
  },
  code_component: {
    category: 'wf.catAgentEnv', labelKey: 'wf.nodeCodeComponent', color: COLORS.code, icon: <Code />, runnable: true,
    code: 'def fn(x):\n    return x',
    hint: 'wf.hintCodeComponent',
  },
};

/** Display text for port roles. Registry roles are English snake_case (single source of truth); this is display translation only, unmapped roles are shown verbatim */
export const ROLE_HINTS: Record<string, MessageKey> = {
  policy_view: 'wf.rolePolicyView',
  base_view: 'wf.roleBaseView',
  frozen_reference: 'wf.roleFrozenReference',
  external_api: 'wf.roleExternalApi',
  kl_ref: 'wf.roleKlRef',
  preference_ref: 'wf.rolePreferenceRef',
  teacher: 'wf.roleTeacher',
  scorer: 'wf.roleScorer',
  rubric_judge: 'wf.roleRubricJudge',
  value_head: 'wf.roleValueHead',
  serving_view: 'wf.roleServingView',
  engine: 'wf.roleEngine',
  sandbox: 'wf.roleSandbox',
  tool_decls: 'wf.roleToolDecls',
  prompt_stream: 'wf.rolePromptStream',
  receive_weights: 'wf.roleReceiveWeights',
};

const DEFAULT_EXTRAS: UiExtras = { category: 'wf.catInput', color: COLORS.code, icon: <Code /> };

/** Data-channel ports are named by payload: the canvas shows the carried data structure (same names as the docs' data structure table); the port key remains the identifier for wiring, export and validation and is visible in the hover tooltip. Resource ports (model, sampling engine, loss object, etc.) and control ports are named literally, still shown by key */
const PAYLOAD_LABELS: Record<string, string> = {
  TRAJ: 'list[trajectory]',
  DATA: 'list[trajectory]',
  BATCH: 'list[trajectory]',
  MODEL_OUTPUT: 'model_output',
  METRIC: 'metric',
};

/** Data ports distinguished further by profile: feature batches encoded by the encode node and its two KTO side outputs */
const PROFILE_LABELS: Record<string, string> = {
  'BATCH:feature': 'list[feature]',
  'label': 'list[label]',
  'z_kl': 'list[z_kl]',
};

/** Forward ports get role-specific names: reference, teacher, old policy and critic on one node are all model_output and indistinguishable by type; this maps port key → canvas display name, unlisted forward ports fall back to model_output */
const OUTPUT_PORT_NAMES: Record<string, string> = {
  ref_out: 'reference_output',
  reference: 'reference_output',
  teacher_out: 'teacher_output',
  teacher: 'teacher_output',
  old_out: 'old_policy_output',
  value_out: 'value_output',
};

function portLabel(p: RegistryPort): string {
  if (p.kind === 'DATA' && p.profiles?.includes('scores')) return 'list[score]';
  if (PROFILE_LABELS[p.key]) return PROFILE_LABELS[p.key];
  if (p.kind === 'BATCH' && p.profiles?.includes('feature')) return PROFILE_LABELS['BATCH:feature'];
  if (p.kind === 'MODEL_OUTPUT') return OUTPUT_PORT_NAMES[p.key] ?? PAYLOAD_LABELS.MODEL_OUTPUT;
  return PAYLOAD_LABELS[p.kind] ?? p.key;
}

function fromRegistry(c: RegistryComponent): NodeTypeDef {
  const extras = UI_EXTRAS[c.type] ?? DEFAULT_EXTRAS;
  const toPort = (p: RegistryPort): PortDef =>
    ({ key: p.key, label: portLabel(p), type: p.kind as PortDef['type'], role: p.role, many: p.many,
       acceptedKinds: p.accepted_kinds });
  return {
    key: c.type,
    label: c.label,
    labelKey: extras.labelKey,
    category: extras.category,
    color: extras.color,
    icon: extras.icon,
    inputs: c.ports_in.map(toPort),
    outputs: c.ports_out.map(toPort),
    params: extras.params ?? c.params.map(paramFromRegistry),
    lifecycle: c.lifecycle,
    effects: c.effects,
    runnable: extras.runnable,
    hint: extras.hint,
    code: extras.code,
  };
}

/** Node type set generated from the backend registry: semantics (ports/params) all come from registry.json */
export const REGISTRY_NODE_TYPES: Record<string, NodeTypeDef> = Object.fromEntries(
  Object.values(registryData.components as Record<string, RegistryComponent>).map((c) => [c.type, fromRegistry(c)]),
);

/** Canvas placeholder for removed node types (policy_endpoint / reduce / reward_shape etc. in v4 graphs): gray card, no ports or params, not connectable or runnable. nodeTypes' NODE_TYPES resolves missing keys to it, so old graph loading, upgrade-copy preview and YAML/code export render a placeholder instead of unmounting the page; real types only ever come from the registry */
export const UNKNOWN_NODE_DEF: NodeTypeDef = {
  key: 'unknown',
  label: 'unknown',
  category: 'wf.catInput',
  color: COLORS.after,
  icon: <Wrench />,
  inputs: [],
  outputs: [],
  params: [],
};
