// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for export tasks. The backend is the task executor of the vite dev server (see vite.config.ts): one export task = one `swift export` child process (LoRA merge / quantize / push to Hub in combination), attached lifecycle like deploy/eval. Artifacts land in ~/.trainbench/export/<id>/output/; on completion a shallow scan fills artifacts for the detail page. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** Public shape of an export task (mirror of the backend publicExportTask) */
export interface ExportTaskInfo {
  id: string;
  /** User-edited display name; when unset the list joins "source -> action summary" */
  name?: string;
  /** Base model (hub id or local path) */
  model: string;
  /** LoRA adapters (training checkpoint directory) */
  adapters?: string;
  mergeLora: boolean;
  /** awq / gptq / bnb; bit width is derived by the backend from the method */
  quantMethod?: 'awq' | 'gptq' | 'bnb';
  /** Calibration dataset for awq / gptq */
  calibDataset?: string;
  pushToHub: boolean;
  hubModelId?: string;
  outputDir: string;
  /** GPU indices to use (CUDA_VISIBLE_DEVICES); undefined = unrestricted */
  gpus?: number[];
  /** Plugin sources (--external_plugins), registered in plugins.json */
  plugins?: string[];
  /** Raw extra arguments typed into "will run" (tokenized and appended at spawn) */
  extraArgs?: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** Last activity time (log/rename refresh); absent = never active, list sorting falls back to startedAt */
  updatedAt?: string;
  /** Shallow scan of outputDir after completion (file names + byte counts) */
  artifacts?: { name: string; size: number }[];
}

export async function listExports(): Promise<ExportTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/export');
  if (!res.ok) throw new Error(tStatic('api.loadExportListFailed', { status: res.status }));
  return (await res.json()).tasks;
}

export async function startExport(input: {
  /** Base model: hub id or local path */
  model: string;
  /** LoRA adapters (training checkpoint directory); required when mergeLora */
  adapters?: string;
  mergeLora: boolean;
  /** Quantization method; bit width follows the method (awq|gptq=int4, bnb=int8) */
  quantMethod?: 'awq' | 'gptq' | 'bnb';
  /** Calibration dataset id for awq / gptq */
  calibDataset?: string;
  pushToHub: boolean;
  /** Push target (ModelScope Hub repo id) */
  hubModelId?: string;
  /** Local GPU indices (CUDA_VISIBLE_DEVICES); quantization/merge are GPU jobs */
  gpus?: number[];
  /** Plugin sources (--external_plugins) */
  plugins?: string[];
  /** Raw extra arguments typed into "will run" (split on whitespace and appended; quoting preserves spaces) */
  extraArgs?: string;
}): Promise<string> {
  const res = await fetch(apiBase() + '/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function stopExport(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/export/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** Rename: only changes the display name in TrainBench; the task itself and artifacts are untouched */
export async function renameExport(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/export/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

export async function getExportLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/export/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}
