// Copyright (c) ModelScope Contributors. All rights reserved.

/** Backend client for agent tools (file read/write, shell). Execution lives in the vite middleware on the run machine: file access and shell cwd are confined to ~/.trainbench/workspace; whitelisted read-only commands run directly, others require approval (ChatPage shows an approval card; the call is resent with ack after the user allows). */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

export interface FsEntry {
  name: string;
  dir: boolean;
}

export async function fsTool(body: {
  op: 'list' | 'read' | 'write' | 'edit' | 'grep' | 'profile';
  path: string;
  content?: string;
  oldString?: string;
  newString?: string;
  replaceAll?: boolean;
  /** workspace (default, writable) | swift (installed swift package root, read-only) | external (user-registered external data root, read-only) */
  root?: 'workspace' | 'swift' | 'external';
  /* Line range for read (1-based offset + line count; omit to read all) */
  offset?: number;
  limit?: number;
  /* grep: regex + max hit count */
  pattern?: string;
  maxResults?: number;
  /* profile: field whose value distribution to compute (optional) */
  field?: string;
}): Promise<{
  entries?: FsEntry[];
  content?: string;
  bytes?: number;
  replaced?: number;
  /* Read line-range metadata */
  lines?: number;
  offset?: number;
  reachedEnd?: boolean;
  /* grep result */
  matches?: string[];
  truncated?: boolean;
  scanned?: number;
  /* profile result (fieldStats only when field is given) */
  rows?: number;
  badRows?: number;
  columns?: string[];
  samples?: string[];
  fieldStats?: { distinct: number; truncated: boolean; top: [string, number][] };
  sizeBytes?: number;
}> {
  const res = await fetch(apiBase() + '/api/tools/fs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? tStatic('api.toolCallFailed', { status: res.status }));
  return (await res.json()) as { entries?: FsEntry[]; content?: string; bytes?: number; replaced?: number };
}

export interface ShellResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export async function shellTool(
  cmd: string,
  ack?: boolean,
): Promise<
  (ShellResult & { needApproval?: false }) | { needApproval: true; reason: string; command?: string }
> {
  const res = await fetch(apiBase() + '/api/tools/shell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmd, ...(ack ? { ack: true } : {}) }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? tStatic('api.cmdExecFailed', { status: res.status }));
  return (await res.json()) as (ShellResult & { needApproval?: false }) | { needApproval: true; reason: string; command?: string };
}
