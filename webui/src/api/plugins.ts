// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for plugin registration. The backend is ~/.trainbench/plugins.json (vite middleware CRUD). One registration = one external_plugins source (local .py / local folder / hub id); the plugin pickers on training and other pages read it, and the selected source goes into --external_plugins on the command line. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** One plugin registration (mirror of the backend StoredPlugin) */
export interface StoredPlugin {
  /** Registration name (defaults to source) */
  id: string;
  /** Local .py / local folder / hub id (ms:// or hf://) */
  source: string;
  /** Type tag (free-form labels such as model/dataset/template/reward/tool/sampler) */
  tags: string[];
  note?: string;
}

export async function listPlugins(): Promise<StoredPlugin[]> {
  const res = await fetch(apiBase() + '/api/plugins');
  if (!res.ok) throw new Error(tStatic('api.loadPluginsFailed', { status: res.status }));
  return (await res.json()).plugins;
}

/** Add a registration or overwrite by id */
export async function savePlugin(input: { id?: string; source: string; tags?: string[]; note?: string }): Promise<void> {
  const res = await fetch(apiBase() + '/api/plugins', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.saveFailed'));
}

export async function deletePlugin(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.deleteFailed', { status: res.status }));
}
