// Copyright (c) ModelScope Contributors. All rights reserved.

/** Candidate list for the create page (models/datasets). Source of truth is the two swift registries: all hub ids expanded from MODEL_MAPPING plus the dataset ids of DATASET_MAPPING (backend spawns python once to probe and caches; new swift models appear after a TrainBench restart), plus models already downloaded in the local modelscope cache. The list is a shortcut, not a whitelist: SearchSelect/TagInput accept any free input (local paths, hub ids outside the list). */

import { useRef, useState } from 'react';

import { apiBase, sessionKeyHeader } from './base';
import { tStatic } from '../i18n/static';
import type { SearchOption } from '../components/SearchSelect';

/** One candidate: id is the value written to the command line; modelType/tags are display-only */
export interface CatalogEntry {
  id: string;
  /** Models: model_type from the registry */
  modelType?: string;
  tags: string[];
  /** Models absent from the registry, present only in the local cache */
  cached?: boolean;
}

export async function listCatalog(): Promise<{ models: CatalogEntry[]; datasets: CatalogEntry[] }> {
  const res = await fetch(apiBase() + '/api/catalog');
  if (!res.ok) throw new Error(tStatic('api.readCatalogFailed', { status: res.status }));
  return await res.json();
}

/* Local training checkpoints (/api/ckpt-catalog): the server scans ~/.trainbench/train live on each request, deleted ones vanish; kept separate from the /api/catalog probe cache. */
export interface CkptEntry {
  /** Absolute checkpoint directory path (value fed into --model / --adapters) */
  path: string;
  taskId: string;
  name: string;
  mtimeMs: number;
  kind: 'lora' | 'full';
  /** Base model used in training (lineage.json); a LoRA checkpoint needs its base to be usable */
  baseModel?: string;
  tuner?: string;
}

/** Live list: returns [] on failure (an unreachable ckpt panel does not block model candidates; the dropdown still accepts free input) */
export async function listCkptCatalog(): Promise<CkptEntry[]> {
  try {
    const res = await fetch(apiBase() + '/api/ckpt-catalog');
    if (!res.ok) return [];
    return ((await res.json()) as { checkpoints?: CkptEntry[] }).checkpoints ?? [];
  } catch {
    return [];
  }
}

/** ckpt entry -> search dropdown candidate (value = directory path, label = short name, hint = task and type) */
export function ckptOption(c: CkptEntry): SearchOption {
  const short = (c.baseModel ?? c.taskId).split('/').pop() || c.taskId;
  return {
    value: c.path,
    label: `${short}:${c.name}`,
    hint: `${c.taskId} · ${tStatic(c.kind === 'lora' ? 'api.ckptLora' : 'api.ckptFull')}`,
  };
}

/* Form landing when the selected value hits a local ckpt (shared by deploy/eval/export pages): full -> model gets the path; lora -> model gets the base, adapters gets the path. Returns null on miss and the page keeps its original logic. (The train page moved to useCkptModelField; older pages still consume the same CkptEntry table here.) */
export function ckptPick(map: Record<string, CkptEntry>, value: string): { model: string; adapters?: string } | null {
  const c = map[value];
  if (!c) return null;
  if (c.kind === 'full') return { model: c.path };
  return { model: c.baseModel ?? '', adapters: c.path };
}

/*
 * Where a picked local checkpoint lands on the new-task pages (train/deploy/eval/export):
 * a full checkpoint writes its path to the model field, a LoRA checkpoint writes its
 * training-time base to the model field and its path to adapters; any other value goes to
 * the model field as typed. Editing the model afterwards does not clear adapters (it is an
 * explicit, visible field).
 *
 * The page keeps owning the model field (submit, command preview and the AI assistant all
 * read it); the hook only remembers WHICH checkpoint was picked. The model field ends up as
 * the base name, so two checkpoints of one base look identical in the input — `display`
 * names the picked one for SearchSelect to caption under the input.
 */
export function useCkptModelField(
  setModel: (v: string) => void,
  setAdapterPath: (path: string) => void,
): { setCheckpoints: (ckpts: CkptEntry[]) => void; display?: string; onChange: (v: string) => void } {
  const mapRef = useRef<Record<string, CkptEntry>>({});
  const [picked, setPicked] = useState<CkptEntry | null>(null);

  const onChange = (v: string) => {
    const c = mapRef.current[v];
    setPicked(c ?? null);
    if (!c) {
      setModel(v);
    } else if (c.kind === 'full') {
      setModel(c.path);
    } else {
      setModel(c.baseModel ?? '');
      setAdapterPath(c.path);
    }
  };
  const setCheckpoints = (ckpts: CkptEntry[]) => {
    mapRef.current = Object.fromEntries(ckpts.map((c) => [c.path, c]));
  };
  return { setCheckpoints, display: picked ? ckptOption(picked).label : undefined, onChange };
}

/** Model entry -> search dropdown candidate (hint shows model_type and capability tags) */
export function modelOption(m: CatalogEntry): { value: string; hint?: string } {
  if (m.cached) return { value: m.id, hint: tStatic('api.cached') };
  const hint = [m.modelType, ...m.tags.slice(0, 2)].filter(Boolean).join(' · ');
  return { value: m.id, ...(hint ? { hint } : {}) };
}

/* Remote twinkle-server listings (/api/remote-models, /api/remote-loras). The session token
   travels in x-swift-api-key (the server never holds it in expo); an empty token sends no header and
   the server uses its stored credential. `base` is the visitor's server_base_url setting, empty = hub
   default. The server caches 1h and drops the LoRA listing when a remote run ends. */
interface RemoteListingOpts {
  token?: string;
  base?: string;
}

async function remoteListing<T extends object>(path: string, opts: RemoteListingOpts): Promise<T & { baseUrl: string }> {
  const query = new URLSearchParams();
  if (opts.base?.trim()) query.set('base', opts.base.trim());
  const qs = query.toString();
  const token = (opts.token ?? '').trim();
  const res = await fetch(apiBase() + path + (qs ? `?${qs}` : ''), {
    ...(token ? { headers: sessionKeyHeader(token) } : {}),
  });
  const body = (await res.json().catch(() => ({}))) as T & { baseUrl: string; error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/** Trainable models of the remote server; in expo mode they sit on top of the train page's model dropdown */
export async function listRemoteModels(opts: RemoteListingOpts = {}): Promise<string[]> {
  const body = await remoteListing<{ models?: unknown }>('/api/remote-models', opts);
  return Array.isArray(body.models) ? body.models.map(String) : [];
}

/** One LoRA training run of this user on the remote server */
export interface RemoteLora {
  runId: string;
  baseModel: string;
  /** Set once a checkpoint was pushed to ModelScope */
  hubModelId?: string;
  hubRevision?: string;
  checkpoints: Array<{ id: string; uri: string }>;
}

/** Whether an OpenAI base URL is a twinkle-server gateway: a hub default base or the configured remote server, with or without the /api/v1 prefix (same rule as the server's isTwinkleEndpoint). */
export function isTwinkleBaseUrl(url: string | undefined, serverBaseUrl?: string | null): boolean {
  const base = (url ?? '').replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  if (!base) return false;
  const session = (serverBaseUrl ?? '').replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  const roots = ['https://www.modelscope.cn/twinkle', 'https://modelscope.ai/twinkle', ...(session ? [session] : [])];
  return roots.some((root) => base === root);
}

/** Remote LoRA checkpoint -> dropdown candidate (the same caption on every page; the hint names the run and the hub id once pushed). Fits both SearchSelect and the plain select. */
export function remoteLoraOption(l: RemoteLora, c: { id: string; uri: string }): { value: string; label: string; hint?: string } {
  return {
    value: c.uri,
    label: `${l.baseModel.split('/').pop() || l.baseModel}:${c.id}`,
    hint: [l.runId, l.hubModelId].filter(Boolean).join(' · '),
  };
}

/** LoRA checkpoints of the user's remote runs: twinkle:// uris for inference and resume-from, hub ids for anything outside twinkle-server */
export async function listRemoteLoras(opts: RemoteListingOpts = {}): Promise<{ baseUrl: string; loras: RemoteLora[] }> {
  const body = await remoteListing<{ loras?: RemoteLora[] }>('/api/remote-loras', opts);
  return { baseUrl: body.baseUrl, loras: Array.isArray(body.loras) ? body.loras : [] };
}

/** Dataset entry -> search dropdown candidate (hint shows tags; the fire icon marks datasets flagged important by legacy docs) */
export function datasetOption(d: CatalogEntry): { value: string; hint?: string } {
  const hint = d.tags.slice(0, 3).join(' · ');
  return { value: d.id, ...(hint ? { hint } : {}) };
}
