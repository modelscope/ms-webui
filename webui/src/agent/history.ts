// Copyright (c) ModelScope Contributors. All rights reserved.

import { encode } from 'gpt-tokenizer';
import { streamChat, type ChatMessage } from '../api/models';

/** Conversation history compression: when the token estimate exceeds the threshold, older messages are summarized into one system message and the most recent turns are kept verbatim (rolling summary). Only the conversation body (turns + this turn's user message) is processed - caller-assembled fixed system injections (persona / task guide / skills docs) must be present verbatim every round and hold nothing compressible. Summaries are persisted separately (conversation x model) and only grow, never recomputed: a summary already covering `covered` messages is reused, and only newly covered segments are summarized incrementally. Rendering and turns persistence stay full verbatim; compression only affects the outgoing request body. */

/** Trigger threshold: about 75% of a 32k context. Qwen/DeepSeek vocabularies deviate from cl100k, so the value is conservative */
const COMPRESS_THRESHOLD_TOKENS = 24000;
/** Assumed model context when the setting is absent (wakeup turns of an old settings file): the total budget constraint together with the fixed system injection. The settings page offers 100K to 1M */
export const DEFAULT_CONTEXT_TOKENS = 100_000;
/** Reserve for output and encoding deviation */
export const CONTEXT_RESERVE_TOKENS = 4096;
/** Minimum conversation space kept after compression: no matter how large the system injection, the conversation must not be squeezed out */
const MIN_DIALOGUE_TOKENS = 6000;
/** Most recent messages kept verbatim after compression (turn semantics; the actual cut point aligns to a user boundary) */
const KEEP_RECENT_MSGS = 8;
/** Per-request input cap for summary requests: oversized input is summarized in chunks (covered advances per round), so the request body never exceeds the context */
const SUMMARIZER_INPUT_CAP_TOKENS = 16000;
/** Rough token estimate for one image (multimodal encoding ~800; only used for the trigger check) */
const IMAGE_TOKENS = 800;
/** Structural overhead per message (role marker etc.) */
const MSG_OVERHEAD_TOKENS = 8;

/* Calibration factor between the cl100k estimate and the real prompt_tokens of the serving model (Qwen/DeepSeek vocabularies deviate): updated by recordPromptTokens as an exponential moving average; stays 1 when the upstream never reports usage (then everything is pure estimation) */
let calibrationRatio = 1;
let calibrationSeen = false;

/** Feeds one real prompt_tokens reported by the server back into the estimate. Absent/invalid usage is ignored, so upstreams that never send usage keep working with the pure estimate. `estimated` is an already-calibrated estimate (estimateTokens output), so the sample is converted back to the raw ratio first - folding the raw ratio directly would converge to the square root of the real deviation (sample = real / current ratio). */
export function recordPromptTokens(actual: number | undefined, estimated: number): void {
  if (!actual || !(actual > 0) || !(estimated > 0)) return;
  /* Clamp the single sample: multimodal images (estimated at 800 each) and template overhead can produce wild ratios; the factor is only meant to absorb vocabulary deviation */
  const sample = Math.min(4, Math.max(0.5, (actual * calibrationRatio) / estimated));
  calibrationRatio = calibrationSeen ? calibrationRatio * 0.7 + sample * 0.3 : sample;
  calibrationSeen = true;
}

export function estimateTokens(messages: ChatMessage[]): number {
  let total = 0;
  /* Counting allows every character to encode: without allowedSpecial, gpt-tokenizer checks <|xxx|>-shaped text as disallowed and throws ("Disallowed special token found") - such literals in history (brought in when the agent reads data/logs) would crash the send flow before fetch, appearing as a stubborn error with no network request that switching models cannot fix. */
  const count = (s: string) => encode(s, { allowedSpecial: 'all' }).length;
  for (const m of messages) {
    total += MSG_OVERHEAD_TOKENS;
    total += count(m.content);
    /* reasoning is not counted: it is only for rendering/persistence and is stripped entirely by toOpenAiShape. Counting it would inflate the estimate of the outgoing request body - a degenerate chain of thought (190k chars of repeated loops, zero body output) once inflated the count by 100k+ tokens, permanently blowing the compression and per-turn budget checks and truncating exactly the tool results the model could actually see. */
    if (m.toolCallId) total += MSG_OVERHEAD_TOKENS;
    for (const c of m.toolCalls ?? []) total += count(`${c.name} ${c.arguments}`);
    if (m.images?.length) total += m.images.length * IMAGE_TOKENS;
  }
  return Math.round(total * calibrationRatio);
}

/** Text form of one message in the summary transcript (chain of thought excluded: summaries want conclusions, not process) */
function serializeForSummary(m: ChatMessage): string {
  if (m.role === 'user') return `[user] ${m.content}${m.images?.length ? ` (${m.images.length} image(s) attached)` : ''}`;
  if (m.role === 'tool') return `[tool result] ${m.content}`;
  if (m.toolCalls?.length) {
    const calls = m.toolCalls.map((c) => `${c.name}(${c.arguments})`).join(', ');
    return `[assistant | tool calls] ${calls}${m.content ? `\n[assistant] ${m.content}` : ''}`;
  }
  return `[assistant] ${m.content}`;
}

/** Deterministic pruning before any model call (no summary request involved): tool results before the compression cut point (outside the recent window) longer than PRUNE_MIN_CHARS shrink to their head plus a refetch pointer. Once a turn scrolls out of the recent window, its large tool results are otherwise re-sent in full on every later turn (a 50k-char file read stays 50k chars until the compress threshold is hit, which under a 100K setting may never happen); the model has already read them, and the pointer tells it how to get details back. Short conversations (nothing before the cut point) are untouched. Only the outgoing request body changes - persistence and rendering are verbatim (the caller appends tool results itself). */
const PRUNE_MIN_CHARS = 1500;
const PRUNE_KEEP_CHARS = 400;
function pruneToolResults(dialogue: ChatMessage[], before: number): ChatMessage[] {
  return dialogue.map((m, i) => {
    if (i >= before || m.role !== 'tool' || m.content.length <= PRUNE_MIN_CHARS) return m;
    return {
      ...m,
      content: `${m.content.slice(0, PRUNE_KEEP_CHARS)}\n…(an earlier tool result, about ${m.content.length - PRUNE_KEEP_CHARS} more characters omitted; the full content is in the conversation record and can be fetched again with a read tool using offset/limit)`,
    };
  });
}

/** Compression cut point: from the position of 'keep the most recent KEEP_RECENT_MSGS messages', back up to a user message boundary. Cutting before a user message keeps each assistant(toolCalls) paired with its tool results (tool results always follow the assistant that initiated them and never cross a user boundary). */
function cutPoint(dialogue: ChatMessage[]): number {
  let k = dialogue.length - KEEP_RECENT_MSGS;
  while (k > 0 && dialogue[k].role !== 'user') k--;
  return k;
}

/** Summary persistence (separate track from conversation messages): key = conversation id x model id */
const SUMMARY_KEY = 'trainbench-summaries';

/* Summary persistence backend: browser localStorage by default; node (server-side headless runner reusing this module) injects a file implementation via setSummaryStorage at startup. The interface is just two full-table reads/writes - summaries are small (one per conversation x model), so full-table I/O is not a performance problem. */
export interface SummaryStorage {
  load(): Record<string, StoredSummary>;
  save(all: Record<string, StoredSummary>): void;
}

const localStorageBackend: SummaryStorage = {
  load: () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(SUMMARY_KEY) ?? '{}');
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredSummary>) : {};
    } catch {
      return {};
    }
  },
  save: (all) => {
    try {
      localStorage.setItem(SUMMARY_KEY, JSON.stringify(all));
    } catch {
      /* Write failure (e.g. quota overflow): this round's summary is not persisted and is re-summarized next time; the conversation is unaffected */
    }
  },
};

let summaryStorage: SummaryStorage = localStorageBackend;

/** For the node side to inject a file backend (the browser always uses the default localStorage) */
export function setSummaryStorage(s: SummaryStorage): void {
  summaryStorage = s;
}

interface StoredSummary {
  summary: string;
  /** Number of conversation messages already covered by the summary (dialogue[0..covered) is in the summary) */
  covered: number;
}

function summaryKey(convId: string, modelId: string): string {
  return `${convId}\u0000${modelId}`;
}

function loadSummaries(): Record<string, StoredSummary> {
  return summaryStorage.load();
}

function saveSummaries(all: Record<string, StoredSummary>): void {
  summaryStorage.save(all);
}

function saveSummary(convId: string, modelId: string, s: StoredSummary): void {
  try {
    const all = loadSummaries();
    all[summaryKey(convId, modelId)] = s;
    saveSummaries(all);
  } catch {
    /* Write failure: this round's summary is not persisted and is re-summarized next time; the conversation is unaffected */
  }
}

/** Moves summaries along with the message stream (called when continuing under another model): no-op if the target key already has a summary or the source has none */
export function moveSummaries(convId: string, fromModel: string, toModel: string): void {
  try {
    const all = loadSummaries();
    const fromKey = summaryKey(convId, fromModel);
    const toKey = summaryKey(convId, toModel);
    if (!all[fromKey] || all[toKey]) return;
    all[toKey] = all[fromKey];
    delete all[fromKey];
    saveSummaries(all);
  } catch {
    /* Same as saveSummary: a failed move only means re-summarizing next time */
  }
}

/** Deletes all summaries of a conversation (every model bucket; called on conversation deletion) */
export function removeSummaries(convId: string): void {
  try {
    const all = loadSummaries();
    for (const key of Object.keys(all)) {
      if (key.startsWith(`${convId}\u0000`)) delete all[key];
    }
    saveSummaries(all);
  } catch {
    /* Same as saveSummary: a failed cleanup does not affect the deletion itself */
  }
}

const SUMMARIZER_SYSTEM =
  'You are a conversation summarizer. Compress the given conversation transcript (it may already contain a previous summary) into a bullet-point summary for the following conversation: ' +
  'the user\'s goals and constraints, decisions and parameters already settled, key data and numbers, the results of tool operations, and unfinished business. ' +
  'Keep the details useful for continuing the conversation and drop pleasantries and process chatter. Write the summary in the same language as the conversation. Output the summary body directly, without any preamble.';

/** Compression entry: returns unchanged below the threshold; above it, summarizes dialogue[0..cut) into one system message (cut is the cut point after windowing; long conversations catch up over several rounds). On summary failure it degrades to 'truncation notice + recent window' instead of the full history - the full history would blow the per-turn budget and leave truncation spinning every round. */
export async function compressHistory(opts: {
  convId: string;
  modelId: string;
  dialogue: ChatMessage[];
  /** Demo-mode default-model conversation token (summary requests share the channel with the main chat) */
  apiKey?: string;
  /** Token usage of the caller's fixed system injection (persona/guides/skills docs): real request budget = system + conversation, so the threshold must subtract it - otherwise with 10k+ of standing skills, even a conversation compressed to 24k does not fit the context. Omitted = the old fixed threshold (for callers without a system block). */
  reservedTokens?: number;
  /** Context window assumed for this conversation (the context-length setting); falls back to DEFAULT_CONTEXT_TOKENS */
  contextTokens?: number;
}): Promise<ChatMessage[]> {
  const { convId, modelId, dialogue } = opts;
  /* 24000 stays as the 'no reservation info' default; with a reservation, threshold = context - reservation - margin, but never below the minimum conversation reserve - the conversation body always gets 6k no matter how large the system is. */
  const threshold =
    opts.reservedTokens === undefined
      ? COMPRESS_THRESHOLD_TOKENS
      : Math.max(MIN_DIALOGUE_TOKENS, (opts.contextTokens ?? DEFAULT_CONTEXT_TOKENS) - CONTEXT_RESERVE_TOKENS - opts.reservedTokens);
  /* Deterministic pruning first (everything before the cut point, the same window the summary would replace): judged against the pruned body - if pruning alone fits the threshold, no summary request is made. Summary transcripts below still read the full text (a summary of a pruned head loses the conclusions) */
  const k = cutPoint(dialogue);
  const outgoing = pruneToolResults(dialogue, k);
  if (estimateTokens(outgoing) <= threshold) return outgoing;
  if (k <= 0) return outgoing;

  const stored = loadSummaries()[summaryKey(convId, modelId)];
  const covered = Math.min(stored?.covered ?? 0, k);
  const prevSummary = covered > 0 ? (stored?.summary ?? '') : '';

  /* Cut point equals covered = cache hit, summary content needs no update */
  if (covered === k && prevSummary) {
    return [
      { role: 'system', content: `Summary of the earlier conversation:\n${prevSummary}` },
      ...outgoing.slice(k),
    ];
  }

  /* Summary windowing: the to-be-summarized segment (including the previous summary) is capped by token count; if over the limit, this round's cut point shrinks back to the last message that fits - covered advances one segment per round, long conversations catch up over several rounds. Uncapped, the first compression's transcript is the entire old conversation (measured at 69k tokens), the summary request itself exceeds the context and fails forever (only growing next round). */
  let cut = k;
  if (covered < k) {
    let acc = estimateTokens([{ role: 'user', content: prevSummary }]);
    let i = covered;
    for (; i < k; i++) {
      const next = acc + estimateTokens([dialogue[i]]);
      if (acc > 0 && next > SUMMARIZER_INPUT_CAP_TOKENS) break;
      acc = next;
    }
    /* Advance at least one message: an oversized single message is included too (the cap counts by messages, so it is bounded) */
    cut = Math.max(covered + 1, i);
  }

  const transcript = [
    ...(prevSummary ? [`[Previous summary]\n${prevSummary}`] : []),
    ...dialogue.slice(covered, cut).map(serializeForSummary),
  ].join('\n\n');

  /* Failure degradation: no longer returns the full history - the full history (measured at 78k tokens) blows the per-turn budget, so truncation redoes from scratch every round and never fits back (the un-truncatable toolCalls args alone take 20k+ tokens). Degrade to 'truncation notice + recent window': same shape as success, bounded; the full verbatim in the conversation record is unaffected, and next round retries the summary (covered not advanced). */
  const fallback = (): ChatMessage[] => [
    {
      role: 'system',
      content:
        'The earlier part of this conversation was truncated to stay within the context budget (the full verbatim is in the conversation record; write important conclusions to files instead of relying on looking back at the history).',
    },
    ...outgoing.slice(cut),
  ];

  try {
    /* When the summary is truncated by max_tokens: a truncated non-empty summary would be persisted with covered=cut and the lost segments would never be recovered - retry once with a doubled cap; if still truncated use the non-empty part (a partial summary beats losing everything); only with zero output fall back to degradation. */
    let roundMaxTokens = 2048;
    for (let attempt = 0; ; attempt += 1) {
      let acc = '';
      let accReasoning = '';
      const r = await streamChat(
        modelId,
        [
          { role: 'system', content: SUMMARIZER_SYSTEM },
          { role: 'user', content: transcript },
        ],
        (parts) => {
          acc += parts.content;
          accReasoning += parts.reasoning;
        },
        {
          temperature: 0.3,
          maxTokens: roundMaxTokens,
          ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
        },
      );
      /* The summary request reports usage too: feed it back as a calibration sample */
      recordPromptTokens(r.promptTokens, estimateTokens([{ role: 'system', content: SUMMARIZER_SYSTEM }, { role: 'user', content: transcript }]));
      /* A non-thinking model's entire output is mis-sorted into the thinking bucket by the splitter; same fallback as the main loop */
      const summary = (acc || accReasoning).trim();
      if (summary && r.finishReason === 'length' && attempt === 0 && roundMaxTokens < 8192) {
        roundMaxTokens = 8192;
        continue;
      }
      if (!summary) {
        console.log(`[compress] ${convId} 摘要空产出，降级为截断保底（covered=${covered}, cut=${cut}）`);
        return fallback();
      }
      saveSummary(convId, modelId, { summary, covered: cut });
      return [
        { role: 'system', content: `Summary of the earlier conversation:\n${summary}` },
        ...outgoing.slice(cut),
      ];
    }
  } catch (e) {
    console.log(`[compress] ${convId} 摘要请求失败，降级为截断保底: ${String(e)}`);
    return fallback();
  }
}
