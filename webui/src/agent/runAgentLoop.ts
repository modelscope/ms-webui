// Copyright (c) ModelScope Contributors. All rights reserved.

import { streamChat, type ChatMessage, type DeltaParts, type ToolCall } from '../api/models';
import { MAX_TOOL_ROUNDS } from './builtin';
import { CONTEXT_RESERVE_TOKENS, DEFAULT_CONTEXT_TOKENS, estimateTokens, recordPromptTokens } from './history';
import { executeToolCall, toolSchemas, type AgentTool, type ToolContext } from './tools';
import { tStatic } from '../i18n/static';

/** Common core of the agent loop: executes tool calls issued by the model, feeds results back and continues until the model stops calling or the round cap is hit. Extracted from ChatPage and shared by every page assistant. The loop maintains the history sent to the model (locally accumulated); the message stream (rendering + persistence) is advanced by the caller through events callbacks, so each consumer keeps its own message shape. The assistant message accumulates incrementally via onAssistantStart + onDelta; the full shape only enters history. Tool results go through onToolResult; presentation (message card, action card) is the caller's choice. */

export interface AgentLoopEvents {
  /** A streaming round starts: the caller appends an empty assistant placeholder at the end of the message stream */
  onAssistantStart: () => void;
  /** Streaming delta: the caller accumulates it onto the tail message (parts may carry toolCalls fragments) */
  onDelta: (parts: DeltaParts) => void;
  /** One tool result: the caller puts it into its own message stream or turns it into an action card */
  onToolResult: (call: ToolCall, result: string) => void;
  /** A round errors: the caller replaces the tail message with the error text */
  onError: (text: string) => void;
  /** Non-fatal notice (e.g. reply truncated by length): the caller appends it to the tail of the tail message without dropping received content - separate from onError's replace semantics. */
  onNotice?: (text: string) => void;
  /** Returns the full model-view history after each round (including this round's assistant/tool messages). Callers that need to persist the conversation verbatim or continue it later (page assistants) sync their own copy; do not pass it otherwise - the event itself persists no state. */
  onRound?: (history: ChatMessage[]) => void;
}

export interface AgentLoopOptions {
  model: string;
  /** Full context of this conversation (including system and user messages); the loop only appends, never modifies */
  history: ChatMessage[];
  tools: AgentTool[];
  ctx: ToolContext;
  sampling?: { temperature?: number; topP?: number; maxTokens?: number };
  /** Hard budget (token estimate) of the single-turn history: long tool chains keep appending results, and without a cap dozens of large rounds blow the request body past the model context. Over budget, only old tool results sent to the model are truncated (head/tail kept + continuation pointer); persisted and rendered verbatim is unaffected. Default if omitted. */
  historyBudgetTokens?: number;
  /** Demo-mode conversation token: sent to the server in a request header for auth (the default model is not in models.json, so the server has no key to look up). Not passed in the normal shape. */
  apiKey?: string;
  maxRounds?: number;
  /** Stop-key channel: on abort the current streaming round wraps up normally (received deltas kept) and no further tool rounds run. A tool already executing runs to completion - cutting a write mid-way is worse than letting it finish. */
  signal?: AbortSignal;
  /** Conversation id of the initiating turn (page turns): passed through to the proxy middleware for aborted-turn registration */
  convId?: string;
  events: AgentLoopEvents;
}

/* Default hard budget of the single-turn history = context - output reserve, same source as the compressHistory threshold (context - output reserve): compression fits the conversation under 'system + conversation <= this value', and the budget is judged against the same ceiling - otherwise near the compression ceiling (before triggering compression) every round exceeds budget and every round sends truncation notices, cutting exactly the tool results the real context could hold. The caller passes the context-length setting (context - output reserve); the default serves callers without one */
const DEFAULT_HISTORY_BUDGET_TOKENS = DEFAULT_CONTEXT_TOKENS - CONTEXT_RESERVE_TOKENS;
/** Trigger granularity of budget truncation: tool results shorter than this are not worth truncating (little would be saved) */
const TRIM_MIN_CHARS = 2000;

/** Budget truncation: over budget, starting from the oldest tool result, keep head/tail (1200/800 chars each), replace the middle with an omission note and refetch pointer, until back within budget. Only the history sent to the model changes - persistence/rendering goes through the caller per message (events.onToolResult); verbatim is unaffected. */
function trimHistoryForBudget(
  history: ChatMessage[],
  budgetTokens: number,
  notice: (text: string) => void,
): ChatMessage[] {
  if (estimateTokens(history) <= budgetTokens) return history;
  const out = history.map((m) => ({ ...m }));
  let trimmed = 0;
  for (let i = 0; i < out.length && estimateTokens(out) > budgetTokens; i++) {
    const m = out[i];
    /* Already-truncated results are not truncated again (head/tail of head/tail would leave only the note). The legacy zh marker is still recognized so old persisted sessions are not re-trimmed. */
    if (m.role !== 'tool' || m.content.length <= TRIM_MIN_CHARS || m.content.includes('budget trim:') || m.content.includes('预算截短：')) continue;
    const head = m.content.slice(0, 1200);
    const tail = m.content.slice(-800);
    out[i] = {
      ...m,
      content: `${head}\n…(budget trim: about ${m.content.length - head.length - tail.length} characters in the middle omitted; the full content is in the conversation record and can be fetched again with a read tool using offset/limit)\n${tail}`,
    };
    trimmed += 1;
  }
  if (trimmed) {
    notice(tStatic('agent.noticeTrim', { n: trimmed }));
  }
  return out;
}

export async function runAgentLoop(opts: AgentLoopOptions): Promise<void> {
  const { model, tools, ctx, events } = opts;
  const maxRounds = opts.maxRounds ?? MAX_TOOL_ROUNDS;
  const schemas = toolSchemas(tools);
  const budgetTokens = opts.historyBudgetTokens ?? DEFAULT_HISTORY_BUDGET_TOKENS;
  let history = opts.history;
  /* Whether this round still carries tool calls: used on round-cap exit to tell 'silent cap' from a natural final round */
  let lastHadTools = false;

  for (let round = 0; round <= maxRounds; round++) {
    if (opts.signal?.aborted) break;
    history = trimHistoryForBudget(history, budgetTokens, (t) => events.onNotice?.(t));
    /* The body actually sent this round: the usage sample must be compared against exactly what went out (trimming changes it) */
    const sent = history;
    events.onAssistantStart();
    let acc = '';
    let accReasoning = '';
    let toolCalls: ToolCall[] = [];
    let finishReason: string | undefined;
    /* Same-round retry (at most once): chain of thought and body share max_tokens; when thinking eats the budget, finish_reason=length with zero body output - the root cause of the silent ending (observed as thousands of chars of thinking and no body). Retry condition = both body and tool calls empty: thinking deltas keep accumulating in the same folding block, so the replay does not duplicate the body. Only retries with a doubled maxTokens when it was set explicitly (implicit callers have nothing to double), capped at 32768. */
    let roundMaxTokens = opts.sampling?.maxTokens;
    let attempt = 0;
    try {
      for (;;) {
        const r = await streamChat(
          model,
          history,
          (parts) => {
            if (parts.content) acc += parts.content;
            if (parts.reasoning) accReasoning += parts.reasoning;
            events.onDelta(parts);
          },
          {
            ...(opts.sampling ?? {}),
            ...(roundMaxTokens !== undefined ? { maxTokens: roundMaxTokens } : {}),
            ...(schemas.length ? { tools: schemas } : {}),
            ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(opts.convId ? { convId: opts.convId } : {}),
          },
        );
        toolCalls = r.toolCalls;
        finishReason = r.finishReason;
        /* Calibrate the estimate with the server's real prompt_tokens; absent usage (older/strict upstreams) leaves the estimate untouched */
        recordPromptTokens(r.promptTokens, estimateTokens(sent));
        if (
          finishReason === 'length' &&
          !toolCalls.length &&
          !acc &&
          attempt === 0 &&
          roundMaxTokens !== undefined &&
          roundMaxTokens < 32768
        ) {
          attempt = 1;
          roundMaxTokens = Math.min(roundMaxTokens * 2, 32768);
          continue;
        }
        break;
      }
      /* Explicit reporting of truncation and empty rounds: they no longer masquerade as natural endings. Zero body output (thinking ate the budget, still truncated after retry) reports an error and terminates - thinking is kept in the folding block; with partial output, append a notice and wrap up normally (truncation with toolCalls still executes; broken params are caught by the JSON-parse-failure feedback). */
      const budget = roundMaxTokens !== undefined ? tStatic('agent.budgetSuffix', { n: roundMaxTokens }) : '';
      /* Record this round's tool state first: none of the break paths below (truncation/empty round/natural final round) may leave the previous round's value behind */
      lastHadTools = toolCalls.length > 0;
      if (finishReason === 'length' && !toolCalls.length && !acc) {
        events.onError(tStatic('agent.noticeReasoningLength', { budget }));
        break;
      }
      if (finishReason === 'length') {
        events.onNotice?.(tStatic('agent.noticeReplyTruncated', { budget }));
      } else if (!toolCalls.length && !acc && !accReasoning) {
        events.onError(tStatic('agent.noticeEmpty'));
        break;
      }
      /* Stopped or natural final round: no further rounds; on stop, received deltas stay in the tail message */
      if (!toolCalls.length || opts.signal?.aborted) break;
      /* Empty body but non-empty thinking: a non-thinking model's (no think tags nor reasoning_content in the stream) entire output is mis-sorted into the thinking bucket by the splitter - the history fed back uses the full thinking text as the body, same semantics as the rendering layer's 'thinking promoted to body' fallback; normal thinking models have non-empty acc and are unaffected. */
      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: acc || accReasoning,
        ...(accReasoning ? { reasoning: accReasoning } : {}),
        toolCalls,
      };
      history = [...history, assistantMsg];
      for (const call of toolCalls) {
        /* Stop semantics: a tool already executing runs to completion (cutting a write mid-way is worse), but the unstarted ones in the same batch no longer run - a placeholder result keeps tool_calls and tool messages paired (a dangling tool_call makes the continuation request rejected under the OpenAI protocol). */
        const result = opts.signal?.aborted
          ? '(the user stopped this turn, the tool was not executed)'
          : await executeToolCall(tools, call, ctx);
        history = [...history, { role: 'tool', content: result, toolCallId: call.id }];
        events.onToolResult(call, result);
      }
      /* Only tool rounds continue: this history is the next round's input, synced to the persister */
      events.onRound?.(history);
    } catch (e) {
      /* The stop key throws AbortError before the stream is established / when aborting fetch: clean wrap-up, not rendered as an error */
      lastHadTools = false;
      if ((e as { name?: string })?.name === 'AbortError') break;
      events.onError(`⚠ ${String(e)}`);
      break;
    }
  }
  /* Round cap reached while the last round still carries tool calls: results were fed back but the model has no final summarizing round, which looks like a silent stop mid-way. Like truncation/empty-round onError, it must be reported explicitly. */
  if (lastHadTools && !opts.signal?.aborted) {
    events.onNotice?.(tStatic('agent.noticeMaxRounds', { n: maxRounds }));
  }
}
