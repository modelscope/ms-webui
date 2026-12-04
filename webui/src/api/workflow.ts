// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for the orchestrator page's persistent sessions. The backend is the session manager in the vite dev server (see vite.config.ts): one workflow key maps to one persistent `python -m swift.dev.webui.session` subprocess holding the model/dataset/sampler/iterator. The canvas serializes nodes + edges + params into a declaration; node lights are driven by the event stream (around real calls). Stop (DELETE) only stops the current graph call; release terminates the source and closes resources. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** Serialized shape of a canvas node (GraphNode's params array is turned into a dict here) */
export interface WorkflowNodeDecl {
  id: string;
  type: string;
  params: Record<string, unknown>;
  code?: string;
}

export interface WorkflowEdgeDecl {
  id?: string;
  source: string;
  source_port: string;
  target: string;
  target_port: string;
  slot?: string;
}

/** Training frame declaration: members, feedback edges, budget owner */
export interface WorkflowFrameDecl {
  id: string;
  name?: string;
  members: string[];
  sources: string[];
  consumers: string[];
  feedback?: string[];
  budget_owner?: string;
}

/** Resource declaration: local GPU selection (card ids), cluster (address + total GPU count), or remote (twinkle-server endpoint) */
export interface WorkflowResourceDecl {
  mode: 'local' | 'cluster' | 'remote';
  cards?: number[];
  cluster_address?: string;
  cluster_gpus?: number;
  /** remote: twinkle-server address (used by init_twinkle_client when the graph session bootstraps) */
  server_url?: string;
  /** remote: server api key; may be omitted when empty / no auth */
  server_api_key?: string;
}

/** Session state machine (STATES in session.py) */
export type WorkflowSessionState =
  | 'idle' | 'queued' | 'running' | 'pausing' | 'paused' | 'stopping' | 'stopped' | 'failed'
  | 'reset_required' | 'releasing' | 'released' | 'lost';

/** Public shape of a persistent session (mirror of the session field in GET /api/workflow/:id) */
export interface WorkflowSessionInfo {
  id: string;
  key: string;
  state: WorkflowSessionState;
  startedAt: string;
  /** Completed nodes advanced by node events (real calls, not inferred from logs) */
  nodesDone: string[];
  nodesRunning: string[];
  nodesFailed: string[];
  activeNodes: string[];
  activeEdges: string[];
  usedEdges: string[];
  request_id?: string;
  runEnd?: WorkflowEvent;
  command_seq?: number;
  lastRun?: { target?: string; mode: string };
  eventCount?: number;
  /** Resource declaration from the last submitted run; the resource page refills from it when returning to the experiment */
  resource?: WorkflowResourceDecl;
}

/** A single [workflow] event (node/run_begin/run_end/stop/release/reply...) */
export interface WorkflowEvent {
  event: string;
  seq?: number;
  request_id?: string;
  state?: string;
  node_id?: string;
  error?: string;
  [key: string]: unknown;
}

export interface WorkflowSessionSnapshot {
  session: WorkflowSessionInfo;
  events: WorkflowEvent[];
}

export interface WorkflowRunSubmission {
  id: string;
  request_id: string;
  command_seq: number;
}

export interface StructureTraining {
  status: string;
  source: 'config' | 'meta';
  verified: boolean;
  total_params?: number;
  trainable_params?: number;
  adapter_params?: number;
  modules_to_save_params?: number;
  frozen_params?: number;
  parameters?: { name: string; shape: number[]; dtype: string; status: string }[];
}

export interface StructureNode {
  id: string;
  parent_id: string | null;
  name: string;
  module_path: string;
  kind: string;
  class_name?: string;
  part: string;
  repeat?: number;
  params?: number;
  children: string[];
  source: 'config' | 'meta';
  module_paths: string[];
  details: Record<string, unknown>;
  training?: StructureTraining;
}

export interface ModelStructure {
  detail: 'config' | 'meta';
  requested_detail: 'config' | 'meta';
  model: {
    source: string;
    name?: string;
    model_type?: string;
    architectures?: string[];
    is_multimodal?: boolean;
    backend?: 'hf' | 'megatron';
    parallel?: Record<string, number | boolean>;
    config?: { text?: Record<string, unknown>; vision?: Record<string, unknown> };
  };
  config_fingerprint: string;
  nodes: StructureNode[];
  summary: {
    total_params?: number;
    total_params_source?: 'safetensors' | 'config-estimate' | 'meta';
    trainable_params?: number;
    training?: StructureTraining;
  };
  warnings: { code: string; message: string }[];
  schema_version: number;
}

export async function inspectModelStructure(
  node: WorkflowNodeDecl,
  opts: { detail: 'config' | 'meta' },
): Promise<ModelStructure> {
  const res = await fetch(`${apiBase()}/api/workflow/inspect-model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      node_id: node.id,
      params: node.params,
      detail: opts.detail,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `模型结构检查失败（${res.status}）`);
  return body as ModelStructure;
}

/** Start a graph call: the same workflowKey reuses the persistent session (resources are not rebuilt) */
export async function startWorkflowRun(graph: {
  nodes: WorkflowNodeDecl[];
  edges: WorkflowEdgeDecl[];
  frames?: WorkflowFrameDecl[];
  resource?: WorkflowResourceDecl;
}, opts?: {
  workflowKey?: string;
  target?: string;
  mode?: 'component' | 'full';
  steps?: number;
}): Promise<WorkflowRunSubmission> {
  const res = await fetch(apiBase() + '/api/workflow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graph, ...opts }),
  });
  if (!res.ok) throw new Error(tStatic('api.submitRunFailed', { detail: (await res.json()).error ?? res.status }));
  const submission: WorkflowRunSubmission = await res.json();
  if (!submission.id || !submission.request_id) {
    throw new Error('会话启动响应缺少 request_id，请更新后端后重新提交');
  }
  return submission;
}

/** Warm up the persistent session (spawn only, no run): opening the editor hides the cold start in the background so the first Run click does not wait for bootstrap. Failures are silently ignored - the run submission restarts the session and reports the real error. */
export async function prewarmWorkflowSession(graph: {
  nodes: WorkflowNodeDecl[];
  edges: WorkflowEdgeDecl[];
  frames?: WorkflowFrameDecl[];
  resource?: WorkflowResourceDecl;
}, workflowKey: string): Promise<void> {
  const res = await fetch(apiBase() + '/api/workflow/prewarm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graph, workflowKey }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? String(res.status));
}

export async function getWorkflowSession(id: string): Promise<WorkflowSessionSnapshot> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}`);
  if (!res.ok) throw new Error(tStatic('api.readRunFailed', { status: res.status }));
  return res.json();
}

/** Look up a session by business key (experiment id / scaffold key): when the editor page is left and revisited, running state (in-flight run, node lights, stop entry) is reattached from the persistent session. Returns null when there is none. */
export async function getWorkflowSessionByKey(key: string): Promise<WorkflowSessionSnapshot | null> {
  const res = await fetch(`${apiBase()}/api/workflow?key=${encodeURIComponent(key)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(tStatic('api.readRunFailed', { status: res.status }));
  return res.json();
}

export async function getWorkflowLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}/log`);
  if (!res.ok) throw new Error(tStatic('api.readRunLogFailed', { status: res.status }));
  return (await res.json()).lines;
}

/** Stop the current graph call; the session and persistent resources are kept */
export async function stopWorkflowRun(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopRunFailed', { status: res.status }));
}

/** Pause the current run: running nodes finish, nothing starts from the next node boundary (acknowledged immediately) */
export async function pauseWorkflowRun(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}/pause`, { method: 'POST' });
  if (!res.ok) throw new Error(tStatic('api.stopRunFailed', { status: res.status }));
}

/** Resume a paused run */
export async function resumeWorkflowRun(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}/resume`, { method: 'POST' });
  if (!res.ok) throw new Error(tStatic('api.stopRunFailed', { status: res.status }));
}

/** Release the persistent session: terminate the source, close model/sampler/tools */
export async function releaseWorkflowSession(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}/release`, { method: 'POST' });
  if (!res.ok) throw new Error(tStatic('api.releaseRunFailed', { status: res.status }));
}

/** Bounded summary of one output channel: total + head samples for lists, bounded value for scalars */
export interface PreviewLaneSummary {
  total?: number;
  head?: unknown[];
  [key: string]: unknown;
}

/** Preview command result, three levels: lane list / single-lane summary / single-lane page */
export interface PreviewReply {
  ok: boolean;
  error?: string;
  /** Structured failure reason: no_output = the node never ran, the frontend shows guidance instead of a raw error */
  reason?: string;
  node?: string;
  type?: string;
  lanes?: Record<string, PreviewLaneSummary>;
  lane?: string;
  offset?: number;
  limit?: number;
  total?: number;
  rows?: unknown[];
  value?: unknown;
}

/** Bounded output preview: paged reads are the only channel that materializes heavy payload references in the session */
export async function previewWorkflowOutput(
  id: string,
  opts: { nodeId: string; lane?: string; offset?: number; limit?: number },
): Promise<PreviewReply> {
  const res = await fetch(`${apiBase()}/api/workflow/${id}/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      node_id: opts.nodeId,
      ...(opts.lane != null ? { lane: opts.lane } : {}),
      ...(opts.offset != null ? { offset: opts.offset } : {}),
      ...(opts.limit != null ? { limit: opts.limit } : {}),
    }),
  });
  if (!res.ok) throw new Error(tStatic('api.readRunFailed', { status: res.status }));
  return res.json();
}

/** One upgrade decision of a GraphUpgrade: the run cannot be confirmed while choices are unresolved */
export interface WorkflowUpgradeChoice {
  location: string;
  reason: string;
  options: string[];
}

/** Mirror of the backend GraphUpgrade.preview result (GraphUpgrade._result in graph.py) */
export interface WorkflowUpgradePreview {
  original: Record<string, unknown>;
  candidate: {
    version: number;
    workflow_id: string;
    nodes: WorkflowNodeDecl[];
    edges: WorkflowEdgeDecl[];
    frames?: WorkflowFrameDecl[];
    resource?: WorkflowResourceDecl;
  };
  changes: Record<string, unknown>[];
  choices: WorkflowUpgradeChoice[];
  validation_error: string;
  can_confirm: boolean;
}

/** Legacy graph upgrade: the backend GraphUpgrade expands on a copy only; whether to confirm is up to the page */
export async function upgradeWorkflowGraph(
  graph: Record<string, unknown>,
  selections?: Record<string, string>,
): Promise<WorkflowUpgradePreview | { error: string }> {
  const res = await fetch(apiBase() + '/api/workflow/upgrade', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graph, ...(selections ? { selections } : {}) }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
    throw new Error(body.detail || body.error || tStatic('api.upgradeFailed', { status: res.status }));
  }
  return res.json();
}
