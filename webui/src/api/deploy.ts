// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for deploy tasks. The backend is the task executor of the vite dev server (see vite.config.ts): each deploy is an attached `swift deploy` child process (no --detach); stopping sends SIGTERM for a graceful shutdown. Once ready, the endpoint is auto-registered in the model config (~/.trainbench/models.json) and visible on the chat and model management pages. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** Public shape of a deploy task (mirror of the backend publicTask) */
export interface DeployTaskInfo {
  id: string;
  servedName: string;
  /** User-edited display name; the list uses servedName when unset */
  name?: string;
  model: string;
  engine: string;
  port: number;
  status: 'starting' | 'running' | 'failed' | 'stopped';
  pid?: number;
  startedAt: string;
  /** Last activity time (log/status change/rename refresh); absent = never active, list sorting falls back to startedAt */
  updatedAt?: string;
  /** GPU indices to use (local mode, CUDA_VISIBLE_DEVICES); undefined = unrestricted */
  gpus?: number[];
  /** Number of cards in cluster mode (remote resources only declare a count); mutually exclusive with gpus */
  gpuCount?: number;
  /** Ray cluster address (--ray_address); empty = dedicated cluster inside the task */
  rayAddress?: string;
  /** Tensor parallelism (effective when >1): spawn maps it to --vllm_tensor_parallel_size / --sglang_tp_size */
  tp?: number;
  /** Pipeline parallelism (effective when >1): --vllm_pipeline_parallel_size / --sglang_pp_size */
  pp?: number;
  /** Expert parallelism (MoE): --vllm_enable_expert_parallel / --sglang_enable_ep_moe */
  ep?: boolean;
  /** Plugin sources (--external_plugins), registered in plugins.json */
  plugins?: string[];
  /** LoRA adapters (--adapters): checkpoint directories produced by training; supports name=path */
  adapters?: string[];
  /** Deploy after merging a single LoRA into the weights (--merge_lora true): merged at startup, requests need no adapter routing */
  mergeLora?: boolean;
  /** Raw extra arguments typed into "will run" (tokenized and appended at spawn) */
  extraArgs?: string;
}

/** Live shape of one GPU (probed by nvidia-smi, memory in MiB) */
export interface GpuInfo {
  index: number;
  name: string;
  used: number;
  total: number;
}

/** GPU list. Machines without a driver or cards return [] */
export async function listGpus(): Promise<GpuInfo[]> {
  const res = await fetch(apiBase() + '/api/gpus');
  if (!res.ok) throw new Error(tStatic('api.readGpusFailed', { status: res.status }));
  return (await res.json()).gpus;
}

export async function listDeploys(): Promise<DeployTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/deploy');
  if (!res.ok) throw new Error(tStatic('api.loadDeployListFailed', { status: res.status }));
  return (await res.json()).tasks;
}

export async function startDeploy(input: {
  model: string;
  servedName?: string;
  engine?: string;
  port?: number;
  /** Local mode: selected GPU indices go into CUDA_VISIBLE_DEVICES; several cards also set vLLM tensor parallelism */
  gpus?: number[];
  /** Cluster mode: declares only a card count (remote resources are scheduled by the cluster); CUDA_VISIBLE_DEVICES is not set */
  gpuCount?: number;
  /** Ray cluster address (--ray_address): empty = dedicated cluster inside the task */
  rayAddress?: string;
  /** Tensor parallel degree (effective when >1, mapped to engine flags) */
  tp?: number;
  /** Pipeline parallel degree (effective when >1, mapped to engine flags) */
  pp?: number;
  /** Expert parallel switch (MoE, mapped to engine flags) */
  ep?: boolean;
  /** Plugin sources (--external_plugins) */
  plugins?: string[];
  /** LoRA adapters (--adapters): checkpoint directories produced by training; supports name=path, several = multiple adapters */
  adapters?: string[];
  /** Deploy after merging a single LoRA into the weights (--merge_lora true); mutually exclusive with direct adapters */
  mergeLora?: boolean;
  /** Raw extra arguments typed into "will run" (split on whitespace and appended; quoting preserves spaces) */
  extraArgs?: string;
}): Promise<string> {
  const res = await fetch(apiBase() + '/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function stopDeploy(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/deploy/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** Rename: only changes the display name in TrainBench; the task itself and the model registration are untouched */
export async function renameDeploy(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/deploy/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

export async function getDeployLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/deploy/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}

/** Abstract parallelism fields -> real CLI flags of the current engine (same mapping as spawnArgs in vite.config.ts). No flags when TP/PP are 1 and EP is off; the command preview consumes the returned "flag value" strings directly. */
export function parallelFlags(engine: string, v: { tp?: number; pp?: number; ep?: boolean }): string[] {
  const m =
    engine === 'vllm'
      ? { tp: '--vllm_tensor_parallel_size', pp: '--vllm_pipeline_parallel_size', ep: '--vllm_enable_expert_parallel' }
      : { tp: '--sglang_tp_size', pp: '--sglang_pp_size', ep: '--sglang_enable_ep_moe' };
  return [
    ...(v.tp && v.tp > 1 ? [`${m.tp} ${v.tp}`] : []),
    ...(v.pp && v.pp > 1 ? [`${m.pp} ${v.pp}`] : []),
    ...(v.ep ? [`${m.ep} true`] : []),
  ];
}
