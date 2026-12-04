// Copyright (c) ModelScope Contributors. All rights reserved.

/** Browser-side client of the turn engine (single-writer architecture): submit turns, subscribe to SSE deltas, stop/delete/move buckets. Turns execute on the server - the browser only submits and watches; refresh or close does not affect a running turn, and after reconnecting the single-conversation bucket reconciliation fills in missed deltas. */

import { apiBase, sessionKeyHeader } from './base';
import type { ChatMessage, ToolCall } from './models';

/** Dynamic tool definition submitted by the page (isomorphic to PageToolSpec in server/turnEngine.ts; mirrored here because type-only cannot be shared across ends) */
export interface PageToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Heavy-operation metadata: the engine suspends for approval first (same card in approvals.json); the page segment is only raised after approval */
  approval?: { title: string; reason: string };
}

export interface TurnSubmitPayload {
  text: string;
  models: string[];
  images?: string[];
  /** System blocks assembled by the page (persona / research guide / web-use notes, injected in order) */
  system: string[];
  /** Tool registry key names (the engine builds them by name) */
  tools: string[];
  /* Page dynamic tools (executed in the page; the engine suspends and raises them to await the result); accepted only for single-model turns. Registry tools such as search_models must not be redefined here. */
  pageTools?: PageToolSpec[];
  title?: string;
  /** adapterUri: a twinkle-server LoRA sent as adapter_uri with the turn's chat requests */
  sampling?: { temperature?: number; topP?: number; maxTokens?: number; adapterUri?: string };
  /** Context window assumed for the conversation (the context-length setting): the engine compresses and truncates the history against it */
  contextTokens?: number;
  /** Session token for demo mode (MS default model; required when models.json has no key) */
  apiKey?: string;
  /** Master approval bypass (config popover): the engine skips all approvals for the turn with the same semantics */
  noApproval?: boolean;
  /** Assistant single stream: history is stored in the fixed '*' bucket (model-agnostic, the model is only the executor); not sent by the home-page comparison columns */
  singleStream?: boolean;
}

/** SSE event (isomorphic to TurnEvent in server/turnEngine.ts; mirrored here because type-only cannot be shared across ends) */
export interface TurnLiveEvent {
  type: 'sync' | 'turn-start' | 'user' | 'assistant-start' | 'delta' | 'assistant' | 'tool' | 'page-tool' | 'error' | 'turn-done';
  conv: string;
  model: string;
  /** sync: names of the columns currently running */
  models?: string[];
  content?: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  message?: ChatMessage;
  /* page-tool: a suspended tool call raised by the engine (executed in the page). arguments is a JSON string of parameters (except create_link, whose payload is a CreatedLink navigation-intent object); the page POSTs the result to resolvePageTool and the turn continues. */
  call?: { id: string; name: string; arguments: string };
  /** page-tool: the real executing model of the suspended turn (routing of the returned result still follows it after a model switch in single-stream conversations) */
  executor?: string;
  error?: string;
}

export async function submitTurn(conv: string, payload: TurnSubmitPayload): Promise<{ turnId: string } | { error: string }> {
  const res = await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/turn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...sessionKeyHeader(payload.apiKey),
    },
    body: JSON.stringify(payload),
  });
  if (res.status === 409) return { error: 'turn in flight' };
  if (!res.ok) return { error: `HTTP ${res.status}` };
  return (await res.json()) as { turnId: string };
}

/** Subscribe to turn deltas; returns an unsubscribe function (call on unmount / conversation switch) */
export function openTurnLive(conv: string, onEvent: (ev: TurnLiveEvent) => void): () => void {
  const es = new EventSource(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/live`);
  es.onmessage = (e) => {
    try {
      onEvent(JSON.parse(e.data) as TurnLiveEvent);
    } catch {
      /* Skip bad frames; the reconcile endpoint is the fallback */
    }
  };
  return () => es.close();
}

/** Stop button: aborts the running turn submitted by this column (wakeup turns are unaffected) */
export async function abortTurn(conv: string, model: string): Promise<void> {
  try {
    await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
  } catch {
    /* Abort failed: the turn ends on its own and SSE restores the button state */
  }
}

/** Single-conversation bucket reconciliation: lightweight pull on turn completion / reconnect (the server is the source of truth; used by home-page comparison columns) */
export async function fetchConvBuckets(conv: string): Promise<Record<string, ChatMessage[]>> {
  try {
    const res = await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}`);
    if (!res.ok) return {};
    return ((await res.json()) as { buckets?: Record<string, ChatMessage[]> }).buckets ?? {};
  } catch {
    return {};
  }
}

/** Assistant single-stream history (model-agnostic): the server reads the '*' bucket; old per-model buckets are migrated and merged once on the endpoint side. Used for assistant mount / conversation switch / turn-done reconciliation; no per-model bucket fetch. */
export async function fetchConvHistory(conv: string): Promise<ChatMessage[]> {
  try {
    const res = await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/history`);
    if (!res.ok) return [];
    return ((await res.json()) as { history?: ChatMessage[] }).history ?? [];
  } catch {
    return [];
  }
}

/* Page-tool result surface: after the page executes a suspended tool (form card apply, canvas operation, jump button) it hands the result text back to the engine to continue the turn; failures are silent (resent on panel replay). The pending-call list is fetched for mount/reconnect replay. model means the real executing model (executor); the engine locates the call by conv + callId, so it still settles after a model switch in single-stream conversations. */
export async function resolvePageTool(conv: string, model: string, callId: string, result: string): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/page-tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, callId, result }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchPendingPageTools(
  conv: string,
  model?: string,
): Promise<{ id: string; name: string; arguments: string; executor?: string }[]> {
  try {
    const q = model ? `?model=${encodeURIComponent(model)}` : '';
    const res = await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/page-tools${q}`);
    if (!res.ok) return [];
    return ((await res.json()) as { calls?: { id: string; name: string; arguments: string; executor?: string }[] }).calls ?? [];
  } catch {
    return [];
  }
}

/** Delete a conversation (server-side chats + all buckets are cleared together) */
export async function deleteConv(conv: string): Promise<void> {
  try {
    await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}`, { method: 'DELETE' });
  } catch {
    /* Delete failed: the local list is already cleared; the server leftover is cleaned up by the next delete */
  }
}

/** Continue with a different model (home-page comparison columns): moves the bucket to the new model (existing messages in the target bucket are untouched); not needed for the assistant single stream */
export async function moveConvBuckets(conv: string, from: string, to: string): Promise<void> {
  try {
    await fetch(`${apiBase()}/api/conv/${encodeURIComponent(conv)}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to }),
    });
  } catch {
    /* Bucket move failed: old and new columns coexist, history stays visible */
  }
}
