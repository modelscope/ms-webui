// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for script tasks. The backend is the vite task executor: python scripts in the workspace run as background tasks (long jobs such as preprocessing/data analysis, not bound by the shell tool's 30s timeout) with a ring log, SIGTERM stop, and terminal state decided by exit code. Tasks are created by the home agent's run_script tool. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** Public shape of a script task (mirror of the backend publicScriptTask) */
export interface ScriptTaskInfo {
  id: string;
  /** User-edited display name; the list uses the script path when unset */
  name?: string;
  /** Script path inside the workspace (relative to the root) */
  script: string;
  /** Command-line args (passed one by one to the child process) */
  args: string[];
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** Last activity time (log/take-over/rename refresh); absent = never active, list sorting falls back to startedAt */
  updatedAt?: string;
  /** Chat that started the task (owner of the script wakeup channel; tasks started directly from a page have none) */
  conv?: string;
  /** Model column that started the task (wakeup is pinned back to the same column so multi-column comparisons do not cross) */
  modelId?: string;
  /** Research session id that started the task (auto-linked by run_script inside a session); researchName is assembled live by the backend */
  researchId?: string;
  /** Research short name of the starting task (looked up by researchId live by the backend; follows research renames) */
  researchName?: string;
  /** Research name origin: ai = short name chosen by AI (translated); user = renamed by the user (exempt) */
  researchNameBy?: 'ai' | 'user';
  /** Save flag ticked by the user on the research detail script panel: the script list shows only tasks ticked for saving */
  saved?: boolean;
  /** Summary composed by the backend: prefers the purpose stated by the starting AI, falls back to the script header comment; generated only for research-linked tasks */
  summary?: string;
}

export async function listScripts(): Promise<ScriptTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/scripts');
  if (!res.ok) throw new Error(tStatic('api.loadScriptsFailed', { status: res.status }));
  return (await res.json()).tasks;
}

/** Dropdown candidates for the path box on the create page: script files in the workspace (recursively enumerated and truncated by the server). Returns [] on failure; manual input is unaffected. */
export async function listScriptCandidates(): Promise<string[]> {
  const res = await fetch(apiBase() + '/api/scripts/candidates');
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as { scripts?: string[] };
  return data.scripts ?? [];
}

/** Start a script task; returns the task id (for log polling and stop). conv/modelId are the chat wakeup ownership: passed by the agent's run_script, omitted when started from a page. */
export async function startScript(
  script: string,
  args?: string[],
  conv?: string,
  modelId?: string,
  /* Display name filled by the create page / rerun prefill chain: falls back to the bare script name when empty */
  name?: string,
  /* Purpose stated by the starting AI (run_script): first-priority summary source */
  purpose?: string,
): Promise<string> {
  const res = await fetch(apiBase() + '/api/scripts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      script,
      ...(args?.length ? { args } : {}),
      ...(conv ? { conv } : {}),
      ...(modelId ? { modelId } : {}),
      ...(name ? { name } : {}),
      ...(purpose ? { purpose } : {}),
    }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function getScriptLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}

/** Stop (idempotent: terminal tasks are not changed) */
export async function stopScript(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** Rename: only changes the display name in TrainBench */
export async function renameScript(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

/** Toggle the save flag: ticked tasks enter the sidebar script list and are persisted (meta + history snapshot); unticked ones leave */
export async function setScriptSaved(id: string, saved: boolean): Promise<void> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ saved }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.saveFailed'));
}
