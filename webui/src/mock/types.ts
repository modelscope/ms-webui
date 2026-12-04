// Copyright (c) ModelScope Contributors. All rights reserved.

/** Domain model types. Fields deliberately follow the meta.json / runtime.json conventions from the design doc, so they can be reused as-is once the backend lands. */

/** Task status. Derived by the backend from exit_code + liveness; the frontend only displays it. IDLE is the exception — the research list adapter derives "stalled, waiting for wake-up" from stallSince. */
export type TaskStatus = 'RUNNING' | 'IDLE' | 'DONE' | 'FAILED' | 'STOPPED';

/* Sole mapping from backend lowercase status to frontend TaskStatus: shared terminal-state semantics across the five module task runners (deploy's success state is running; starting counts as running). */
export function mapTaskStatus(s: string): TaskStatus {
  if (s === 'running' || s === 'starting') return 'RUNNING';
  if (s === 'failed') return 'FAILED';
  if (s === 'stopped') return 'STOPPED';
  return 'DONE';
}

export type TaskType = 'train' | 'eval' | 'export' | 'deploy' | 'workflow' | 'research' | 'scripts';

/** Launch mode: only two kinds; whether it connects to a server is a payload attribute, not the runner's */
export type RunnerKind = 'local' | 'ray';

export interface TaskItem {
  /** {type}-{yyyymmdd-HHMMSS}-{short_uuid}, immutable */
  id: string;
  type: TaskType;
  /** User-editable display name */
  label: string;
  /** Explicit user-given name (without derived suffix): used to prefill the rename dialog, falls back to label when absent */
  name?: string;
  /** Display-layer translated title (English translation of a zh label in the en UI): title rendering, search, rename prefill and action-confirm dialogs all consume labelTr ?? label; undefined falls back when untranslated */
  labelTr?: string;
  /** Whether the title is translated (false = explicitly named by the user, shown verbatim) */
  nameTr?: boolean;
  status: TaskStatus;
  createdAt: string;
  runner: RunnerKind;
  /** Server address of a remote-mode task (mode=remote): shown as-is in the list/detail to indicate where it runs */
  serverUrl?: string;
  model: string;
  /** Training progress, train only */
  step?: number;
  totalSteps?: number;
  /** Actual address the process writes back to runtime.json once deploy is up */
  endpoint?: string;
  /** Command line that created this task: shown on the detail page, copy to a terminal to reproduce */
  createCommand?: string;
  /** Failure reason summary */
  error?: string;
}

export interface MetricPoint {
  step: number;
  loss: number;
  lr: number;
  gradNorm: number;
}

export interface CheckpointItem {
  /** Directory name */
  name: string;
  /** Owning training task id, i.e. the previous hop in the lineage */
  fromTask: string;
  step: number;
  createdAt: string;
}

export interface EvalResult {
  name: string;
  /** Per-dataset scores, the axes of the radar chart */
  scores: Record<string, number>;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
}
