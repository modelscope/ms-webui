// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for eval tasks. The backend is the task executor of the vite dev server (see vite.config.ts): one eval task = model under test (models.json entry) x several datasets, run sequentially with swift eval in api mode (--eval_url points at the model's endpoint). Reports land in ~/.trainbench/eval/<id>/results.jsonl and are read back per dataset on completion. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** One entry in the EvalScope dataset registry */
export interface EvalDatasetInfo {
  name: string;
  prettyName: string;
  tags: string[];
  metrics: string[];
  /** Leading description (Overview section, truncated by the server) to help understand what the dataset tests */
  description?: string;
  /** Subset list (e.g. ceval's 52 subjects); the UI hides the selection for single nominal subsets (default/main) */
  subsets?: string[];
}

/** One dataset and its sampling settings */
export interface EvalItem {
  dataset: string;
  /** Evaluate only the first N items; undefined = all */
  limit?: number;
  /** Selected subsets (unset when all are selected); assembled into datasetArgs on submit */
  subsets?: string[];
  /** Per-dataset dataset_args (result of subset selection): JSON-serialized into --eval_dataset_args */
  datasetArgs?: Record<string, unknown>;
}

/** Local direct-eval target: --model base + --adapters checkpoint, no endpoint (mainly used by Research; can be typed on the eval page) */
export interface EvalLocalTarget {
  model: string;
  adapters?: string[];
  gpus?: number[];
}

/** EvalScope report row (output line of Native summarize). Fields follow real results.jsonl and are all optional: rows also carry long text such as dataset_description and nested categories, which the display layer does not consume. */
export interface EvalReportRow {
  name?: string;
  dataset_pretty_name?: string;
  model_name?: string;
  /** Weighted total score of this dataset */
  score?: number;
  num?: number;
  metrics?: Array<{ name?: string; score?: number; num?: number }>;
}

/** Public shape of an eval task (mirror of the backend publicEvalTask) */
export interface EvalTaskInfo {
  id: string;
  modelId: string;
  /** User-edited display name; when unset the list joins "model - dataset summary" */
  name?: string;
  model: string;
  baseUrl: string;
  items: EvalItem[];
  current: number;
  status: 'starting' | 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** Last activity time (log/rename refresh); absent = never active, list sorting falls back to startedAt */
  updatedAt?: string;
  outputDir: string;
  resultJsonl: string;
  /** Per-dataset report rows after completion */
  report?: { dataset: string; rows: EvalReportRow[] }[];
  /** Plugin sources (--external_plugins), registered in plugins.json */
  plugins?: string[];
  /** Raw extra arguments typed into "will run" (tokenized and appended per dataset at spawn) */
  extraArgs?: string;
  /** Local direct-eval mode: when set, the eval_url/api key path is not used */
  local?: EvalLocalTarget;
}

/** EvalScope dataset registry (207 benchmarks, cached by the server) */
export async function listEvalDatasets(): Promise<EvalDatasetInfo[]> {
  const res = await fetch(apiBase() + '/api/eval/datasets');
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.readDatasetListFailed', { status: res.status }));
  return (await res.json()).datasets;
}

export async function listEvals(): Promise<EvalTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/eval');
  if (!res.ok) throw new Error(tStatic('api.loadEvalListFailed', { status: res.status }));
  return (await res.json()).tasks;
}

export async function startEval(input: {
  /** Model under test in api mode (models.json entry id); omitted for local direct eval */
  modelId?: string;
  items: EvalItem[];
  /** Local direct eval (mutually exclusive with modelId): evaluates base + checkpoint directly, loading the model locally */
  local?: EvalLocalTarget;
  /** Plugin sources (--external_plugins) */
  plugins?: string[];
  /** Raw extra arguments typed into "will run" (split on whitespace and appended) */
  extraArgs?: string;
}): Promise<string> {
  const res = await fetch(apiBase() + '/api/eval', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function stopEval(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/eval/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** Rename: only changes the display name in TrainBench; the task itself and result files are untouched */
export async function renameEval(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/eval/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

export async function getEvalLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/eval/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}
