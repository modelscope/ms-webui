// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for external data root registration (~/.trainbench/data-roots.json). Registered roots live on the running machine; agent file tools get read-only access to them for raw data inspection, never write. The "external data roots" group in preferences is its management UI. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** Registered roots list (POST returns the latest list after registering; the frontend stores it in state directly) */
export async function listDataRoots(): Promise<string[]> {
  const res = await fetch(apiBase() + '/api/data-roots');
  if (!res.ok) throw new Error(tStatic('api.readDataRootsFailed', { status: res.status }));
  return (await res.json()).roots;
}

export async function addDataRoot(path: string): Promise<string[]> {
  const res = await fetch(apiBase() + '/api/data-roots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.registerFailed'));
  return (await res.json()).roots;
}

export async function removeDataRoot(path: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/data-roots?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.removeFailed', { status: res.status }));
}
