// Copyright (c) ModelScope Contributors. All rights reserved.

/** Frontend client for the runtime environment (GET /api/env): GPU list + swift version/install path + python interpreter. Used by the agent's env_info tool: one call gets all environment facts before planning GPU/shard usage for training or deployment, instead of probing with shell commands one by one. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

export interface EnvInfo {
  gpus: { index: number; name: string; used: number; total: number }[];
  python: string;
  swift: { version: string; path: string } | null;
  /** evalscope install probe (null = not installed): check here before building an eval pipeline on the model */
  evalscope: { version: string } | null;
  /** evalscope benchmark registry: name -> subset domain (valid names for --eval_dataset + optional subset_list values; null = probe unreachable). subset is passed through --eval_dataset_args. */
  benchmarks: Record<string, string[]> | null;
}

export async function envInfo(): Promise<EnvInfo> {
  const res = await fetch(apiBase() + '/api/env');
  if (!res.ok) throw new Error(tStatic('api.readEnvFailed', { status: res.status }));
  return (await res.json()) as EnvInfo;
}
