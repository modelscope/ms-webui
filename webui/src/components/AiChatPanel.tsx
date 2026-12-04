// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ArrowUp, Bot, Check, Loader2, Square, User, X, Zap } from 'lucide-react';
import { cn } from 'cn';
import { Hint } from '@/components/Hint';
import { ThinkingBlock, ToolFold, fmtCallArgs } from '@/components/ChatBlocks';
import type { ChatMessage, ToolCall } from '@/api/models';
import { useT } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/** Chat panel shared by the orchestrator page (asking about a node or the whole graph) and the create pages (asking about the config). Bubble styling intentionally matches ChatPage (user right light-purple, assistant left light-gray, 26px avatars) so all chats in the product look the same. Fully controlled: it stores no messages and calls no AI; the owner drives the conversation, so each owner keeps its own session. For proposals (action cards) it only knows three things: the human-readable sentence, whether to emphasize it, and what applying it does - the internal proposal structure is left to the owner. */

export type ActionState = 'pending' | 'applied' | 'ignored';

export interface AiMessage<A> {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** Attached proposals. Confirmed one by one; the bulk action just issues them for the user sequentially, same semantics */
  actions?: A[];
  /** Same length as actions; records the state of each proposal */
  states?: ActionState[];
  /** Placeholder while generating */
  pending?: boolean;
  /** Produced by the offline script (keyword-matched replies when no model is available). Set per message rather than per footer: LLM and script replies can interleave in one conversation (model removed / unreachable mid-way). */
  offline?: boolean;
  /** Images attached to a user message (data URLs, submitted with the turn for multimodal input) */
  images?: string[];
  /* The three structured fields below match the ChatPage message shape: reasoning / tool calls are rendered as fold cards (ChatBlocks) instead of being concatenated into a text line by the caller. Optional - plain text messages only use text. */
  /** Reasoning (streamed by reasoning models). When pending and the body has not started, the fold card shows a thinking state */
  reasoning?: string;
  /** Tool calls initiated by this assistant message (including registry tools beyond page tools) */
  toolCalls?: ToolCall[];
  /** Full tool result persisted by the engine (untruncated, scrollable in the fold card) */
  toolResult?: string;
  /** Engine's non-fatal notice (context truncation, etc.). A separate human-only field; never sent to the model */
  notice?: string;
}

/** How a proposal appears on its card. Translation is the proposer's job; the panel knows nothing about the action's internal structure */
export interface ProposalView {
  /** The human-readable sentence on the card */
  label: string;
  /** Actions such as start/stop are heavier than a parameter change and get a more prominent color */
  heavy?: boolean;
}

let seq = 0;

/** Message id. Used only as the React key and to locate a message; only needs to be unique within a conversation */
export const messageId = () => `ai${Date.now().toString(36)}${seq++}`;

/** A user message. The proposal type is never rather than a generic: user messages never carry proposals, and never[] fits any message list, so callers need no type argument. */
export function userMessage(text: string): AiMessage<never> {
  return { id: messageId(), role: 'user', text };
}

/** ChatMessage from the conversation bucket -> panel display message (generic base). Reasoning / tool calls / tool results are passed as structured fields for fold cards (same as ChatPage). Callers that need user images (config assistant) add the images field on top. */
export function toEngineDisplay<A>(m: ChatMessage): AiMessage<A> {
  if (m.role === 'user') return { id: messageId(), role: 'user', text: m.content };
  if (m.role === 'tool') {
    /* text left empty: the panel draws no body bubble for tool-result-only messages; the fold card stands on its own line */
    return { id: messageId(), role: 'assistant', text: '', toolResult: m.content };
  }
  return {
    id: messageId(),
    role: 'assistant',
    text: m.content,
    ...(m.notice ? { notice: m.notice } : {}),
    ...(m.reasoning ? { reasoning: m.reasoning } : {}),
    ...(m.toolCalls?.length ? { toolCalls: m.toolCalls } : {}),
  };
}

/** turn-done reconciliation merge: the bucket is the source of truth, but card messages produced by page tools live only locally (the engine bucket holds only the receipt text, the card structure is not persisted) - a full column reset would drop them, leaving the user with 'model says it listed cards, panel shows none'. Card messages still pending are re-inserted in original order at the end of the rebuilt column (applied/ignored ones are dropped: the result is already in the form/graph); switching conversation or reopening the panel starts fresh and keeps no cards. */
export function reconcileEngineMessages<A>(
  prev: AiMessage<A>[],
  bucket: ChatMessage[],
  toDisplay: (m: ChatMessage) => AiMessage<A> = toEngineDisplay,
): AiMessage<A>[] {
  const rebuilt = bucket.map(toDisplay);
  const cards = prev.filter((m) => m.actions?.length && m.states?.some((s) => s === 'pending'));
  return cards.length ? [...rebuilt, ...cards] : rebuilt;
}

export function AiChatPanel<A>({
  messages,
  describe,
  onSend,
  onStop,
  stopping,
  onAction,
  draft,
  onDraftChange,
  suggestions,
  confirmBeforeApply,
  accent = 'var(--primary)',
  placeholder,
  footerNote,
  trailing,
}: {
  messages: AiMessage<A>[];
  describe: (a: A) => ProposalView;
  onSend: () => void;
  /** Stop entry while streaming; when omitted the send button does not change shape */
  onStop?: () => void;
  /** Stop clicked but the stream has not ended: the button shows a spinner (with onStop) */
  stopping?: boolean;
  onAction: (msgId: string, index: number, next: Exclude<ActionState, 'pending'>) => void;
  draft: string;
  onDraftChange: (v: string) => void;
  /** Quick follow-up prompts; the row is hidden when empty */
  suggestions?: string[];
  /** From preferences. Auto-apply without confirmation is performed by the card issuer (states land directly on applied); the panel only uses it to decide whether pending cards get a bulk-apply action, and never renders pending as applied */
  confirmBeforeApply: boolean;
  /** Avatar color. The node panel passes the node's primary color so it is clear who is being asked */
  accent?: string;
  placeholder?: string;
  /** Caption line under the input box. Not rendered when omitted: distinguishing real model from offline script has moved to the per-message offline flag. */
  footerNote?: string;
  /* Fixed slot at the end of the message stream (above the input, scrolling with the conversation): 'user must decide' surfaces such as approval cards mount here - overlaying the message area hides the conversation, hiding at the bottom makes them invisible, and following the latest message is their natural position. */
  trailing?: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const { t } = useT();

  // Scroll only within this panel; stop following when the user scrolls up, resume at the bottom (same rule as the home page).
  const followBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, []);
  // Follow immediately after submit so the previous frame's scroll event does not misread the added height as a user scroll-up.
  useLayoutEffect(followBottom, [followBottom, messages, trailing]);
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    // Image loading and tool fold toggles also change height without necessarily changing the messages reference.
    const observer = new ResizeObserver(followBottom);
    observer.observe(content);
    return () => observer.disconnect();
  }, [followBottom]);

  const send = () => {
    if (draft.trim()) onSend();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (el) atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="flex min-h-0 flex-1 flex-col overflow-auto px-3.5 pt-3.5 pb-1"
      >
        <div ref={contentRef} className="flex shrink-0 flex-col gap-3.5">
        {messages.map((m) => {
          /* Indexes of this message's proposals still pending; more than one gets a bulk action */
          const pendingIdx = m.actions?.map((_, i) => i).filter((i) => (m.states?.[i] ?? 'pending') === 'pending') ?? [];
          return (
          <div key={m.id}>
            <div className={cn('flex gap-2.5', m.role === 'user' && 'flex-row-reverse')}>
              <span
                className="inline-flex size-6.5 flex-none items-center justify-center rounded-full text-white [&>svg]:size-3.5"
                style={{
                  background: m.role === 'user' ? 'var(--secondary)' : accent,
                  color: m.role === 'user'
                    ? 'var(--secondary-foreground)'
                    : accent === 'var(--primary)' ? 'var(--primary-foreground)' : '#fff',
                }}
              >
                {m.role === 'user' ? <User /> : <Bot />}
              </span>
              {/* pre-wrap: the script contains multi-line text whose line breaks must be kept */}
              <div className="flex min-w-0 max-w-[86%] flex-col">
                {/* Accessory blocks (chain of thought / tool calls) are siblings of the body bubble, same structure as the chat page */}
                {m.role === 'assistant' && m.reasoning ? (
                  <ThinkingBlock text={m.reasoning} active={Boolean(m.pending) && !m.text} />
                ) : null}
                {m.role === 'assistant' &&
                  m.toolCalls?.map((c) => (
                    <ToolFold key={c.id} label={t('chat.toolCall', { name: c.name })} text={fmtCallArgs(c)} />
                  ))}
                {/* Collapsible full tool-result card: without body text no empty bubble is drawn; the card sits on its own line */}
                {m.role === 'assistant' && m.toolResult ? (
                  <ToolFold label={t('chat.toolResult')} text={m.toolResult} />
                ) : null}
                {m.role === 'user' || m.text || !!m.images?.length || (m.pending && !m.reasoning) ? (
                  <div
                    className={cn(
                      'text-foreground max-w-full rounded-xl px-3 py-2 text-[13px] leading-[21px] whitespace-pre-wrap',
                      m.role === 'user' ? 'bg-secondary' : 'bg-card',
                    )}
                  >
                    {m.role === 'user' && !!m.images?.length && (
                      <div className="mb-1 flex flex-wrap justify-end gap-1.5">
                        {m.images.map((src, j) => (
                          <img key={j} src={src} alt="" className="border-border max-h-32 rounded-lg border object-contain" />
                        ))}
                      </div>
                    )}
                    {m.text}
                    {/* Streaming cursor: same as the chat page, follows the tail while pending once body text exists */}
                    {m.role === 'assistant' && m.pending && m.text ? <span className="animate-pulse">▍</span> : null}
                    {m.pending && !m.text ? (
                      <span className="text-muted-foreground">{t('chatPanel.thinking')}</span>
                    ) : null}
                    {m.offline && (
                      <span className="text-muted-foreground mt-1.5 block border-t border-dashed pt-1 text-[11px]">
                        {t('chatPanel.demoHint')}
                      </span>
                    )}
                  </div>
                ) : null}
                {m.role === 'assistant' && m.notice ? (
                  /* Non-fatal notices get their own line (not in the body bubble), same as ChatPage */
                  <div className="text-muted-foreground mt-1 whitespace-pre-wrap text-[11px] leading-[17px]">
                    {m.notice}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Action card, indented to line up with the bubble's left edge */}
            {!!m.actions?.length && (
              <div className="mt-2 ms-9 flex flex-col gap-1.5">
                {m.actions.map((a, i) => (
                  <ActionCard
                    key={i}
                    view={describe(a)}
                    state={m.states?.[i] ?? 'pending'}
                    onApply={() => onAction(m.id, i, 'applied')}
                    onIgnore={() => onAction(m.id, i, 'ignored')}
                  />
                ))}
                {/* Batch export: one config yields dozens of proposals, clicking each is tedious. This only fires the per-item confirmations in sequence (onAction per item); it is not a confirm-bypassing bulk apply. Hidden while a single item is pending; that card has its own buttons. */}
                {confirmBeforeApply && pendingIdx.length > 1 && (
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      className="h-6 px-2.5 text-xs"
                      onClick={() => pendingIdx.forEach((i) => onAction(m.id, i, 'applied'))}
                    >
                      {t('chatPanel.applyAll')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 px-2.5 text-xs"
                      onClick={() => pendingIdx.forEach((i) => onAction(m.id, i, 'ignored'))}
                    >
                      {t('chatPanel.ignoreAll')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
          );
        })}
        {/* Trailing slot (approval cards etc.): after the latest message, above the input */}
        {trailing}
        <div />
        </div>
      </div>

      {!!suggestions?.length && (
        <div className="flex flex-wrap gap-1.5 px-3.5 pt-1.5">
          {suggestions.map((s) => (
            <Button
              key={s}
              variant="outline"
              size="sm"
              className="text-muted-foreground h-7 rounded-full text-xs"
              onClick={() => {
                onDraftChange(s);
                // Make onSend see this draft rather than the previous frame's
                requestAnimationFrame(onSend);
              }}
            >
              {s}
            </Button>
          ))}
        </div>
      )}

      <div className="border-border/60 border-t p-3">
        <div className="bg-background border-border flex items-end gap-2 rounded-[14px] border px-2.5 py-2">
          {/* Height grows via the textarea's own field-sizing-content; max-h caps it */}
          <Textarea
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              /* Enter sends, Shift+Enter inserts a newline; Enter during IME composition selects a candidate and does not send (same rule as the home page) */
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={placeholder ?? t('chatPanel.placeholder')}
            className="max-h-28 min-h-6 resize-none border-0 bg-transparent p-0 text-[13px] shadow-none focus-visible:ring-0"
          />
          {onStop ? (
            /* Stop button with the same feel as the home page: press scaling + breathing glow + spinner after click */
            <Button
              size="icon"
              className="bg-state-failed hover:bg-state-failed/90 relative size-7 flex-none rounded-full text-white transition-transform active:scale-90"
              onClick={onStop}
              disabled={stopping}
              title={stopping ? t('chatPanel.stopping') : t('chatPanel.stopGen')}
            >
              {stopping ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <>
                  <span className="bg-state-failed/40 pointer-events-none absolute inset-0 animate-ping rounded-full" />
                  <Square size={12} className="relative" />
                </>
              )}
            </Button>
          ) : (
            <Button
              size="icon"
              className="size-7 flex-none rounded-full transition-transform active:scale-90"
              disabled={!draft.trim()}
              onClick={send}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
        {footerNote && <div className="text-muted-foreground mt-1.5 text-[11px]">{footerNote}</div>}
      </div>
    </div>
  );
}

/** A proposal. It must look like a todo item rather than a sentence: bordered, with two explicit actions. Between the AI suggesting 'lower micro_batch_size to 1' and actually doing it there must be a click - the config is the task's single source of truth and is never rewritten silently. */
function ActionCard({
  view,
  state,
  onApply,
  onIgnore,
}: {
  view: ProposalView;
  state: ActionState;
  onApply: () => void;
  onIgnore: () => void;
}) {
  const { t } = useT();
  const done = state !== 'pending';

  return (
    <div
      className={cn(
        'flex items-center gap-2 rounded-[10px] border px-2.5 py-1.5 text-xs',
        done ? 'bg-muted border-border/60 text-muted-foreground' : 'bg-secondary border-border text-foreground',
      )}
    >
      <Zap
        className={cn(
          'size-3 flex-none',
          done ? 'text-muted-foreground' : view.heavy ? 'text-amber-600' : 'text-primary',
        )}
      />
      <span className={cn('min-w-0 flex-1', state === 'ignored' && 'line-through')}>{view.label}</span>

      {state === 'pending' ? (
        <span className="flex flex-none gap-1">
          <Button size="sm" className="h-6 px-2.5 text-xs" onClick={onApply}>
            {t('chatPanel.apply')}
          </Button>
          <Hint title={t('chatPanel.discard')}>
            <Button variant="ghost" size="icon" className="size-6" onClick={onIgnore}>
              <X />
            </Button>
          </Hint>
        </span>
      ) : (
        <span className="text-muted-foreground inline-flex flex-none items-center gap-1 text-[11px]">
          {state === 'applied' ? (
            <>
              <Check className="size-2.5" />
              {t('chatPanel.applied')}
            </>
          ) : (
            t('chatPanel.discarded')
          )}
        </span>
      )}
    </div>
  );
}
