// Copyright (c) ModelScope Contributors. All rights reserved.

/** TrainBench backend client for orchestration experiments. The backend is the flows persistence layer in the vite middleware (~/.trainbench/flows.json): scaffolds are only the initial state at creation; the experiment body (canvas nodes/edges/frames + name) is persisted and survives browser refreshes and dev server restarts. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';
import type { WorkflowResourceDecl } from './workflow';

/** List item: no canvas declaration (small list-page payload) */
export interface FlowSummary {
  id: string;
  name: string;
  /** Scaffold key of the creation source; '' when created blank */
  preset: string;
  updatedAt: string;
  /** Resident session of this experiment (only while the process is alive): releasing it returns GPU memory and background resources */
  session?: { id: string; state: string };
}

/** Canvas state (persisted form of the editor graph state; declarative data whose shape is defined by the editor) */
export interface FlowGraph {
  /** Declaration version at save time; history records (pre-v5) lack it, and the editor routes them through the upgrade service on load */
  version?: number;
  nodes: unknown[];
  edges: unknown[];
  frames?: unknown[];
  /** Resource declaration (local GPU selection / cluster address + card count): persisted with the experiment and backfilled when the editor is reopened */
  resource?: WorkflowResourceDecl;
}

/** Complete record of one experiment */
export interface FlowRecord extends FlowSummary {
  graph: FlowGraph;
  createdAt: string;
}

export async function listFlows(): Promise<FlowSummary[]> {
  const res = await fetch(apiBase() + '/api/flows');
  if (!res.ok) throw new Error(tStatic('api.loadFlowsFailed', { status: res.status }));
  return (await res.json()).flows;
}

/** Create a new experiment from a scaffold (or a blank canvas); the caller serializes graph from the scaffold */
export async function createFlow(graph: FlowGraph, opts?: { name?: string; preset?: string }): Promise<string> {
  const res = await fetch(apiBase() + '/api/flows', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graph, ...opts }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.createFlowFailed'));
  return (await res.json()).id;
}

export async function getFlow(id: string): Promise<FlowRecord> {
  const res = await fetch(`${apiBase()}/api/flows/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(tStatic('api.loadFlowFailed', { status: res.status }));
  return (await res.json()).flow;
}

export async function saveFlow(id: string, patch: { name?: string; graph?: FlowGraph }): Promise<void> {
  const res = await fetch(`${apiBase()}/api/flows/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(tStatic('api.saveFlowFailed', { status: res.status }));
}

export async function deleteFlow(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/flows/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.deleteFlowFailed', { status: res.status }));
}
