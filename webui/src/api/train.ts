// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for training tasks. The backend is the task executor in the vite dev server (see vite.config.ts): one task = one `swift sft` / `swift pt` / `swift rl` subprocess (taskType selects; the RL algorithm is carried by params.rl_type). Core fields (model/dataset/tuner/plugins/GPU selection) are structured; other training knobs go through params as KV (key = CLI flag name); extra args written directly in the preview go through extraArgs. The full spawn args are assembled by the backend at creation and stored in args. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** A single metric parsed from the training log (a swift logging_steps line) */
export interface TrainMetric {
  step: number;
  loss?: number;
  lr?: number;
  gradNorm?: number;
  epoch?: number;
  /** Algorithm-specific metrics (reward, rewards/margins, etc.); key equals the metric name in the log line */
  extra?: Record<string, number>;
}

/** Public shape of a training task (mirror of the backend publicTrainTask) */
export interface TrainTaskInfo {
  id: string;
  /** User-set display name; when unset the list falls back to 'model · tuner · dataset summary' */
  name?: string;
  /** v5 training command, one of sft / pt / rl. dpo, grpo, gkd, etc. are variants of `swift rl --rl_type <t>` (see params.rl_type), not separate commands. 'code' is a legacy shape for tasks created by the old code mode: no longer offered on the create page but still recognized by list/detail pages. */
  taskType: 'sft' | 'pt' | 'rl' | 'code';
  model: string;
  datasets: string[];
  valDatasets?: string[];
  tuner: 'full' | 'lora' | 'trainable_tokens';
  /** Plugin source (external_plugins), registered in plugins.json */
  plugins: string[];
  gpus?: number[];
  gpuCount?: number;
  /** Ray cluster address (effective when params.mode='ray'); injected via RAY_ADDRESS at spawn, not part of args/params */
  rayAddress?: string;
  params: Record<string, string | number | boolean>;
  /** Metrics of interest (preselected on the create page); omitted/empty = show all metrics that actually appear */
  watchMetrics?: string[];
  extraArgs?: string;
  outputDir: string;
  /** Full spawn args assembled at creation; createCommand rebuilds the command directly from it */
  args: string[];
  /** Resume lineage: which task's checkpoint to resume from (passed by one-click resume / research iteration) */
  parentTaskId?: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** Last activity time (log/new metrics/adopt/rename refresh); absent = never active, list sorting falls back to startedAt */
  updatedAt?: string;
  step?: number;
  totalSteps?: number;
  metrics: TrainMetric[];
}

export async function listTrains(): Promise<TrainTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/train');
  if (!res.ok) throw new Error(tStatic('api.loadTrainListFailed', { status: res.status }));
  return (await res.json()).tasks;
}

export async function startTrain(input: {
  model: string;
  datasets: string[];
  /** Display name passed at creation (for batch-launching ablations); omitted = concatenated by the list for display */
  name?: string;
  /** Training command: sft / pt / rl (default sft) */
  taskType?: 'sft' | 'pt' | 'rl';
  valDatasets?: string[];
  tuner: 'full' | 'lora' | 'trainable_tokens';
  plugins?: string[];
  gpus?: number[];
  gpuCount?: number;
  /** Ray cluster address (effective when params.mode='ray'); empty = local cluster (auto) */
  rayAddress?: string;
  /** Training knobs (key = CLI flag name) */
  params?: Record<string, string | number | boolean>;
  /** Metrics of interest (preselected by task type on the create page): detail/compare pages use it to decide which curves to draw; omitted/empty = show every metric that appears in the log. Key equals the metric name in the log line (loss/grad_norm/lr fixed, others such as reward, rewards/margins). */
  watchMetrics?: string[];
  extraArgs?: string;
  /** Resume lineage: which task's checkpoint to resume from (passed by one-click resume / research iteration) */
  parentTaskId?: string;
}): Promise<string> {
  const res = await fetch(apiBase() + '/api/train', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function stopTrain(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/train/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** Checkpoint entry: path is absolute (used directly by resume); usually not enumerable locally for remote tasks */
export interface TrainCheckpoint {
  name: string;
  mtimeMs: number;
  path: string;
}

export interface TrainCheckpointsInfo {
  checkpoints: TrainCheckpoint[];
  /** Absolute path of the latest checkpoint (absent when there is none); shared by one-click resume and the agent */
  resumeFrom?: string;
  /** Remote shape: checkpoints are not enumerable on the server side; warning explains the reclamation risk */
  remote?: boolean;
  warning?: string;
}

/** Checkpoint list + latest checkpoint (source of truth for resume); a missing task throws 404 */
export async function listTrainCheckpoints(id: string): Promise<TrainCheckpointsInfo> {
  const res = await fetch(`${apiBase()}/api/train/${encodeURIComponent(id)}/checkpoints`);
  if (!res.ok) throw new Error(tStatic('api.loadFailed', { status: res.status }));
  return (await res.json()) as TrainCheckpointsInfo;
}

/** Prune old checkpoints: keep the latest `keep`, delete the rest; returns deleted and kept names */
export async function pruneCheckpoints(id: string, keep = 1): Promise<{ pruned: string[]; kept: string[] }> {
  const res = await fetch(`${apiBase()}/api/train/${encodeURIComponent(id)}/prune`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keep }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.loadFailed'));
  return (await res.json()) as { pruned: string[]; kept: string[] };
}

/** Rename: only changes the display name in TrainBench; the task itself and its output directory are untouched */
export async function renameTrain(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/train/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

/** Tail of the execution log ring buffer (same shape as the /log endpoints of eval/export/deploy) */
export async function getTrainLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/train/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}

/* Display helpers shared by list/detail pages: the single source for label and createCommand assembly. */

/** Task display name: the renamed one if set, otherwise composed by shape (code tasks have empty model/dataset and fall back to a generic code-training label) */
export function trainTaskLabel(t: TrainTaskInfo): string {
  if (t.name) return t.name;
  if (t.taskType === 'code') return tStatic('api.codeTrainLabel', { time: t.startedAt });
  return `${t.model} · ${t.taskType}${t.taskType === 'rl' && t.params.rl_type ? `:${t.params.rl_type}` : ''} · ${t.tuner} · ${t.datasets[0] ?? ''}${t.datasets.length > 1 ? tStatic('api.moreDatasets', { n: t.datasets.length }) : ''}`;
}

/** Create command: args are the full spawn args assembled by the backend at creation (spawn and display share one source). For the CLI shape the leading -m swift.dev.cli.<taskType> is rewritten into a user-readable command; for the code shape args is the script file itself, shown as `python <file>`. */
export function trainCreateCommand(t: TrainTaskInfo): string {
  if (t.taskType === 'code') {
    return `USE_SWIFT_V5=1 python ${t.args[0]}`;
  }
  return [
    `${t.rayAddress ? `RAY_ADDRESS=${t.rayAddress} ` : ''}USE_SWIFT_V5=1 swift ${t.taskType}`,
    ...t.args
      .slice(2)
      .map((a) => `    ${a}`),
  ].join(' \\\n');
}

/* Client for the training pre-check (visualization): trainable model structure + first N dataset rows. Both are manually triggered (structure probing fetches config online for non-cached models; dataset preview downloads hub datasets on first use). Backend: /api/train/model-structure and /api/train/dataset-preview. */

/** Model structure (parameter count exactness depends on paramsSource: local cache reads the safetensors header, otherwise estimated from config) */
export interface ModelStructure {
  model: string;
  params: number;
  paramsSource: 'safetensors' | 'config-estimate';
  modelType?: string;
  layers?: number;
  hidden?: number;
  heads?: number;
  kvHeads?: number;
  vocab?: number;
  intermediate?: number;
  moeExperts?: number;
  /** Occurrence count of each LoRA target module (from weight names; hybrid-attention architectures include in_proj_* / out_proj) */
  loraModules?: Record<string, number>;
  /** Weight shape [out, in] per module (first one for isomorphic modules) */
  loraShapes?: Record<string, number[]>;
}

export async function fetchModelStructure(model: string): Promise<ModelStructure> {
  const res = await fetch(apiBase() + '/api/train/model-structure', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? tStatic('api.probeFailed'));
  return (await res.json()) as ModelStructure;
}

/** Loose shape of a dataset row: messages form or arbitrary KV (produced as-is by the training loader) */
export type DatasetPreviewRow = Record<string, unknown>;

export async function fetchDatasetPreview(
  dataset: string,
  n: number,
): Promise<{ rows: DatasetPreviewRow[]; truncated: boolean }> {
  const res = await fetch(apiBase() + '/api/train/dataset-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataset, n }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? tStatic('api.datasetLoadFailed'));
  return (await res.json()) as { rows: DatasetPreviewRow[]; truncated: boolean };
}

/** Registry of reward rule names (orm/prm): decides whether a reward entry is a rule name (no group) or a model id (own group) */
export async function listOrmRules(): Promise<{ orm: string[]; prm: string[] }> {
  const res = await fetch(apiBase() + '/api/train/orm-rules');
  if (!res.ok) throw new Error(`orm-rules ${res.status}`);
  return res.json();
}
