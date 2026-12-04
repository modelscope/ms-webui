// Copyright (c) ModelScope Contributors. All rights reserved.

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import { ArrowLeft, ArrowUp, Bot, ChevronRight, Columns2, FlaskConical, Globe, History, Loader2, Paperclip, ShieldAlert, SlidersHorizontal, Square, Terminal, Trash2, User, X } from 'lucide-react';
import { cn } from 'cn';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Column } from '@/components/Column';
import { normalizeImage } from '@/components/attachments';
/* Chain-of-thought/tool collapse cards and parameter formatting, shared with the page assistant panels */
import { ThinkingBlock, ToolFold, fmtCallArgs } from '@/components/ChatBlocks';
import { CheckboxGroup, NumberInput, SegmentedControl, SelectInput } from '@/components/FormField';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { contentHeight } from '@/layout/metrics';
import { MODULES } from '@/theme/modules';
import { features } from '@/config/features';
import { deleteChat, pushChat, useChats, type ChatMeta } from '@/store/chats';
import { pushRecent, removeRecent } from '@/store/recent';
import { listModels, listMsModels, mergeMsModels, type ChatMessage, type ModelConfig, type ToolCall } from '@/api/models';
import { RESEARCH_GUIDANCE, WEB_SEARCH_SYSTEM, WORKBENCH_GUIDE } from '@/agent/builtin';
import { HOME_SYSTEM, type CreatedLink } from '@/agent/taskTools';
import { writePrefill } from '@/store/prefill';
import { RESEARCH_GUIDE } from '@/agent/researchTools';
import {
  RESEARCH_STATUS_LABELS,
  getResearch,
  listResearch,
  stopResearch,
  type ResearchSession,
  type ResearchSummary,
} from '@/api/research';
import { EVAL_MODE_LABELS, EventLogPanel, IterationsPanel } from '@/pages/research/panels';
import { replyLanguageSystem, tStatic, useT, type MessageKey } from '@/i18n';
import { moveSummaries, removeSummaries } from '@/agent/history';
import { useApproval } from '@/agent/useApproval';
import { buildSkillsSystem, listSkills } from '@/api/skills';
import { fsTool } from '@/api/tools';
import { resolvePersona } from '@/store/systemPrompts';
import {
  submitTurn,
  openTurnLive,
  abortTurn,
  fetchConvBuckets,
  fetchPendingPageTools,
  resolvePageTool,
  deleteConv,
  moveConvBuckets,
} from '@/api/turns';
import { useSettings } from '@/settings/SettingsContext';
import { useRemoteLoras } from '@/hooks/useRemoteListing';
import { isTwinkleBaseUrl, remoteLoraOption } from '@/api/catalog';
import { convTokens, fmtTokens } from '@/lib/tokenStats';
import { translateHistoryMessages, type PanelTrCtx } from '@/api/translate';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';

/** Thinking level: a three-stop slider like temperature (left/middle/right), labeled none/low/high on the right. State stores the semantic value off/mid/high, converted to and from the slider index */
/** Default hero prompt, used as a plain placeholder: muted, non-editable, disappears once the user types */
const DEFAULT_PROMPT_KEY: MessageKey = 'chat.defaultPrompt';

/** Research session bound to a conversation (latest match by convId; stopped counts as unbound) */
function boundResearch(list: ResearchSummary[], convId: string): ResearchSummary | null {
  return [...list].reverse().find((s) => s.convId === convId && s.status !== 'stopped') ?? null;
}

const THINKING_VALUES = ['off', 'mid', 'high'];
const THINKING_LABEL_KEYS = ['settings.thinkingOff', 'settings.thinkingMid', 'settings.thinkingHigh'] as const;

/** Background colors of the three compare-mode columns (indigo/blue/purple sampled from the logo gradient, chart-1..3), so each model's messages are distinguishable at a glance; single-column view uses the brand color */
const COLUMN_TONES = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3'];

/** Toggleable tool capsule, tinted with the light brand color when selected */
function Chip({
  active,
  onClick,
  icon,
  label,
}: {
  active?: boolean;
  onClick?: () => void;
  icon: ReactNode;
  label: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onClick}
      className={cn(
        'h-7 rounded-full px-2.5 text-xs font-normal',
        active && 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary font-medium',
      )}
    >
      {icon}
      {label}
    </Button>
  );
}

interface ComposerState {
  value: string;
  onChange: (v: string) => void;
  web: boolean;
  setWeb: (v: boolean) => void;
  code: boolean;
  setCode: (v: boolean) => void;
  model: string;
  setModel: (v: string) => void;
  modelOptions: { value: string; label: string }[];
  thinking: string;
  setThinking: (v: string) => void;
  temperature: number;
  setTemperature: (v: number) => void;
  topP: number;
  setTopP: (v: number) => void;
  /** Response length (max_tokens), default 8192; when cleared it is omitted and the server default applies */
  maxTokens: number | undefined;
  setMaxTokens: (v: number | undefined) => void;
  /** Pending image attachments (data URLs); sent with the next message, then cleared */
  attachments: string[];
  addImages: (files: File[]) => void;
  removeAttachment: (i: number) => void;
  onSend: () => void;
  /** Streaming in progress: the send button becomes a stop button */
  streaming: boolean;
  /** Stop requested but the stream has not ended yet: the button shows a spinner */
  stopping: boolean;
  onStop: () => void;
  /** Session-level 'no approval' switch: when on, all later tool operations in this session (including training launch) run directly without approval cards. Component state only: refresh or session switch resets it to off */
  noApproval: boolean;
  setNoApproval: (v: boolean) => void;
}

/** One row in the settings popover: fixed-width label plus a flexible control */
function ParamRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-muted-foreground w-14 flex-none text-xs">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Main composer: large (big) in hero state, normal size pinned to the bottom during a conversation */
function Composer({ big, placeholder, state }: { big?: boolean; placeholder?: string; state: ComposerState }) {
  const { t } = useT();
  return (
    <div
      className={cn(
        'bg-card border-border w-full rounded-2xl border p-3.5',
        big && 'max-w-[720px] shadow-lg',
      )}
    >
      {/* Height doesn't use antd's autoSize: the shadcn textarea has field-sizing-content and grows with content, so a single max-h equals the old maxRows. */}
      <Textarea
        value={state.value}
        onChange={(e) => state.onChange(e.target.value)}
        placeholder={placeholder}
        onKeyDown={(e) => {
          /* Enter sends, Shift+Enter inserts a newline; Enter while an IME is composing selects a candidate and does not send */
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            state.onSend();
          }
        }}
        className={cn(
          'max-h-40 resize-none border-0 bg-transparent px-1.5 py-0.5 shadow-none focus-visible:ring-0 md:text-[15px]',
          big ? 'min-h-12' : 'min-h-7',
        )}
      />
      {/* Pending attachment thumbnails: shown immediately after selection, hover reveals a remove cross, so the user can back out before sending. Size pinned to size-16; this only confirms which images go along, view the full image in the sent message. */}
      {state.attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {state.attachments.map((src, i) => (
            <span key={i} className="group relative">
              <img
                src={src}
                alt={t('chat.attachmentAlt', { i: i + 1 })}
                className="border-border size-16 rounded-lg border object-cover"
              />
              <button
                type="button"
                title={t('settings.remove')}
                onClick={() => state.removeAttachment(i)}
                className="bg-foreground/80 text-background absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        {/* The upload button is a label wrapping a hidden input rather than a Button onClick: there is no reliable API to open the file picker programmatically (it must be triggered by a user gesture). Clearing value after selection lets the same image fire onChange again once removed and re-picked. */}
        <label
          title={t('chat.addImage')}
          className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex size-7 cursor-pointer items-center justify-center rounded-full [&>svg]:size-4"
        >
          <Paperclip />
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              state.addImages(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
        </label>
        <Chip active={state.web} onClick={() => state.setWeb(!state.web)} icon={<Globe />} label={t('chat.webSearch')} />
        <Chip active={state.code} onClick={() => state.setCode(!state.code)} icon={<FlaskConical />} label={t('nav.research')} />
        <div className="ms-auto flex items-center gap-2">
          {/* When there are no model configs, hold the slot and disable; an empty dropdown looks like a broken load */}
          <SelectInput
            value={state.model}
            onChange={state.setModel}
            options={state.modelOptions}
            placeholder={t('assistant.noModel')}
            disabled={state.modelOptions.length === 0}
            className="text-muted-foreground h-7 max-w-56 w-auto gap-1.5 truncate border-0 px-2 text-xs shadow-none"
          />
          {/* Sampling config goes into one popover: four knobs in the toolbar row would fill a whole row. temperature/top_p/response length are sent with the request (standard OpenAI fields, passed through by the server); the thinking level is frontend-only for now since the deployment gateway doesn't yet allow chat_template_kwargs like enable_thinking, it would be dropped; no fake wiring. */}
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="secondary"
                size="sm"
                className="text-muted-foreground h-7 gap-1.5 rounded-full px-2.5 text-xs font-normal"
              >
                <SlidersHorizontal size={12} /> {t('chat.config')}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-90">
              <div className="flex flex-col gap-3.5">
                <ParamRow label={t('chat.thinking')}>
                  <div className="flex items-center gap-3">
                    <Slider
                      value={[Math.max(0, THINKING_VALUES.indexOf(state.thinking))]}
                      min={0}
                      max={2}
                      step={1}
                      onValueChange={([v]) => state.setThinking(THINKING_VALUES[v] ?? 'mid')}
                      className="min-w-0 flex-1"
                    />
                    <span className="text-foreground w-8 text-right text-xs">
                      {t(THINKING_LABEL_KEYS[Math.max(0, THINKING_VALUES.indexOf(state.thinking))] ?? 'settings.thinkingOff')}
                    </span>
                  </div>
                </ParamRow>
                <ParamRow label={t('chat.temperature')}>
                  <div className="flex items-center gap-3">
                    <Slider
                      value={[state.temperature]}
                      min={0}
                      max={2}
                      step={0.1}
                      onValueChange={([v]) => state.setTemperature(v)}
                      className="min-w-0 flex-1"
                    />
                    {/* tabular: non-fixed-width digits make the whole row jitter while dragging */}
                    <span className="text-foreground tabular w-8 text-right text-xs">
                      {state.temperature.toFixed(1)}
                    </span>
                  </div>
                </ParamRow>
                <ParamRow label="Top-P">
                  <div className="flex items-center gap-3">
                    <Slider
                      value={[state.topP]}
                      min={0}
                      max={1}
                      step={0.05}
                      onValueChange={([v]) => state.setTopP(v)}
                      className="min-w-0 flex-1"
                    />
                    <span className="text-foreground tabular w-8 text-right text-xs">
                      {state.topP.toFixed(2)}
                    </span>
                  </div>
                </ParamRow>
                <ParamRow label={t('chat.maxTokens')}>
                  {/* Default to concrete values rather than placeholders: a number input's arrows can only start from min when empty and only link to the current value once filled. */}
                  <NumberInput
                    value={state.maxTokens}
                    onChange={state.setMaxTokens}
                    min={256}
                    step={256}
                    className="h-8 w-30 text-[13px]"
                  />
                </ParamRow>
                {/* Session-level approval bypass: long Research chains (serial read-only probes + training launch) are tedious to approve one by one. It only applies to the rest of this session and resets on refresh/switch; the UI highlights it in red while on. */}
                <ParamRow label={t('chat.noApproval')}>
                  <div className="flex items-center gap-2">
                    <Switch checked={state.noApproval} onCheckedChange={state.setNoApproval} />
                    {state.noApproval && (
                      <span className="text-destructive text-xs">{t('chat.noApprovalOn')}</span>
                    )}
                  </div>
                </ParamRow>
              </div>
            </PopoverContent>
          </Popover>
          {/* Send / stop button: switches to stop while streaming; without it a long generation or chained tool rounds can only be waited out. Stop goes through AbortController and keeps the deltas already received. Feedback trio: press scale (active:scale), breathing halo while streaming (ping), and a spinning 'stopping' state after click since abort takes effect with a delay (e.g. a running tool); the spinner makes 'accepted' visible on the button. */}
          {state.streaming ? (
            <Button
              size="icon"
              className="bg-state-failed hover:bg-state-failed/90 relative size-8 rounded-full text-white transition-transform active:scale-90"
              onClick={state.onStop}
              disabled={state.stopping}
              title={state.stopping ? t('chatPanel.stopping') : t('chatPanel.stopGen')}
            >
              {state.stopping ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <>
                  <span className="bg-state-failed/40 pointer-events-none absolute inset-0 animate-ping rounded-full" />
                  <Square size={14} className="relative" />
                </>
              )}
            </Button>
          ) : (
            <Button
              size="icon"
              className="size-8 rounded-full transition-transform active:scale-90"
              onClick={state.onSend}
              title={t('chat.send')}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Tech notice under the hero input: {twinkle}/{swift} placeholders in the text render as GitHub links to the upstream repos */
function HeroTechNote() {
  const { t } = useT();
  return (
    <div className="text-muted-foreground text-xs">
      {/* split with a capture group extracts the placeholder and replaces it with <a>; the surrounding text segments are kept as is */}
      {t('chat.heroTechNote')
        .split(/\{(twinkle|swift)\}/)
        .map((seg, i) =>
          seg === 'twinkle' ? (
            <a
              key={i}
              href="https://github.com/modelscope/twinkle"
              target="_blank"
              rel="noreferrer"
              className="text-primary underline-offset-2 hover:underline"
            >
              twinkle
            </a>
          ) : seg === 'swift' ? (
            <a
              key={i}
              href="https://github.com/modelscope/ms-swift"
              target="_blank"
              rel="noreferrer"
              className="text-primary underline-offset-2 hover:underline"
            >
              ms-swift
            </a>
          ) : (
            <span key={i}>{seg}</span>
          ),
        )}
    </div>
  );
}

/** Pending navigation intent raised by create_* tools: the link plus the engine suspension id (callId). Sent back through resolvePageTool after the user clicks 'View' or 'Later' so the engine resumes the turn and the model knows whether the user navigated; while the page is absent, a wakeup turn stays suspended until the browser returns */
interface PendingLink {
  link: CreatedLink;
  /** Engine suspension id, used to resume the turn (silently fails if the turn already ended; navigation still works) */
  callId: string;
}

/** One conversation column; several sit side by side in compare mode. tone is a background class, see COLUMN_TONES. messages is the full dialogue between the user and this column's model; a cursor is drawn at the end while streaming */
function ChatColumn({
  model,
  tone,
  messages,
  tokens,
  streaming,
  links,
  onGo,
  onLater,
}: {
  model: string;
  tone: string;
  messages: ChatMessage[];
  /* Estimated cumulative token usage of this column; omitted and not rendered when the column is empty */
  tokens?: number;
  /* Navigation intent prepared by a create_* tool: rendered at the end of the message stream; clicking applies the prefill and navigates */
  links?: PendingLink[];
  /* Click callback (apply prefill + navigate + notify the engine + consume the intent); omitted when there is no intent */
  onGo?: (item: PendingLink) => void;
  /* 'Later' callback (no navigation, button stays, notifies the engine so the turn can finish); omitted when there is no intent */
  onLater?: (item: PendingLink) => void;
  streaming?: boolean;
}) {
  const { t } = useT();
  /* Display-layer translation context for wakeup event card bodies: one instance per column (cards do not refetch the model list) */
  const trCtx = useTrCtx();
  /* Follow scrolling: auto-scrolls with the stream while the user is at the bottom; scrolling up pauses following, and returning to the bottom (< 80px) resumes it. Height changes fire no scroll event, so atBottom only updates on user scrolls */
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  return (
    <div className="border-border/60 flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border">
      <div className="border-border/60 bg-muted/50 flex items-center gap-2 border-b px-3.5 py-2">
        <Badge className={cn('gap-1.5 text-white', tone)}>
          <Bot /> {model}
        </Badge>
        {/* Usage badge: in compare mode the columns sit side by side, so numbers on the same row compare models horizontally */}
        {tokens ? (
          <span className="text-muted-foreground tabular ml-auto text-xs">
            {fmtTokens(tokens)} tokens
          </span>
        ) : null}
      </div>
      <div ref={scrollRef} onScroll={onScroll} className="flex flex-1 flex-col gap-3.5 overflow-auto p-4">
        {messages.length === 0 && (
          <div className="text-muted-foreground m-auto text-[13px]">
            {t('chat.emptyConv', { model })}
          </div>
        )}
        {messages.map((m, i) => {
          /* Tool result message: a small card on its own row, paired with the call block that triggered it */
          if (m.role === 'tool') {
            return (
              <div key={i} className="flex gap-2.5">
                <span className="bg-muted text-muted-foreground flex size-7 flex-none items-center justify-center rounded-full [&>svg]:size-3.5">
                  <Terminal />
                </span>
                <div className="flex min-w-0 max-w-[78%] flex-col">
                  <ToolFold label={t('chat.toolResult')} text={m.content} />
                </div>
              </div>
            );
          }
          /* Wakeup event message (script finished / Research): still a user-role entry in model history; the renderer recognizes a fixed prefix and draws a centered event card, i.e. a system notification to the user, not a user utterance */
          if (m.role === 'user' && isWakeEvent(m.content)) {
            return <WakeEventCard key={i} text={m.content} trCtx={trCtx} />;
          }
          const mine = m.role === 'user';
          const isLast = i === messages.length - 1;
          /* Reasoning display rules: while reasoning streams and no body text exists yet, the collapse block is shown alone with the title 'Thinking...'; once body text appears, the block is collapsed next to the body bubble; if the stream ends with an empty body, the reasoning becomes the body. The last case covers non-thinking models (no tags in the whole stream, everything lands in the reasoning bucket) and reasoning truncated by max_tokens: emitted deltas cannot be withdrawn, so it is decided at render time */
          const think = mine ? undefined : m.reasoning;
          const thinkingNow = Boolean(think) && streaming && isLast && !m.content;
          const showThink = Boolean(think) && (thinkingNow || Boolean(m.content));
          const body = m.content || (!thinkingNow && think ? think : '');
          return (
            <div key={i} className={cn('flex gap-2.5', mine && 'flex-row-reverse')}>
              <span
                className={cn(
                  'flex size-7 flex-none items-center justify-center rounded-full [&>svg]:size-3.5',
                  mine ? 'bg-secondary text-secondary-foreground' : cn('text-white', tone),
                )}
              >
                {mine ? <User /> : <Bot />}
              </span>
              <div className="flex min-w-0 max-w-[78%] flex-col">
                {showThink ? <ThinkingBlock text={think ?? ''} active={thinkingNow} /> : null}
                {m.toolCalls?.map((c) => (
                  <ToolFold key={c.id} label={t('chat.toolCall', { name: c.name })} text={fmtCallArgs(c)} />
                ))}
                {!thinkingNow && (
                  <div
                    className={cn(
                      'text-foreground rounded-lg px-3.5 py-2.5 text-sm leading-[22px]',
                      mine ? 'bg-primary/10' : 'bg-card',
                    )}
                  >
                    {mine && m.images?.length ? (
                      /* Images attached to a message: data URLs used directly as src; max-h keeps long screenshots in check */
                      <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
                        {m.images.map((src, j) => (
                          <img
                            key={j}
                            src={src}
                            alt={t('chat.attachedImage', { j: j + 1 })}
                            className="border-border max-h-40 rounded-lg border object-contain"
                          />
                        ))}
                      </div>
                    ) : null}
                    {/* Assistant body renders as markdown; user input stays plain text (no layout semantics) */}
                    {mine || !body ? body : <MarkdownBody text={body} />}
                    {!mine && streaming && isLast && (
                      <span className="animate-pulse">▍</span>
                    )}
                  </div>
                )}
                {!mine && m.notice ? (
                  /* Non-fatal notices (e.g. truncation) on their own row: shown to the user only, never sent in model requests (avoids echo amplification) */
                  <div className="text-muted-foreground mt-1 whitespace-pre-wrap text-xs leading-[18px]">
                    {m.notice}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        {/* Navigation intent from create_* tools: don't hijack the route mid-stream; wait until the model finishes and let the user decide */}
        {!!links?.length && onGo && (
          <div className="flex flex-wrap gap-2 pl-9.5">
            {links.map((item, i) => (
              <span key={`${item.link.to}-${i}`} className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5 px-3 text-xs"
                  onClick={() => onGo(item)}
                >
                  {/* The module name goes through i18n by the module key so it follows the UI language; link.label is a Chinese snapshot fixed at construction, concatenating it directly yields mixed Chinese/English text */}
                  {t('chat.goLink', { label: t(MODULES[item.link.module].label) })}
                  <ChevronRight size={12} />
                </Button>
                {/* 'Later': no navigation, but the pending turn wraps up so the model can keep helping tune params; the button stays clickable */}
                {onLater && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground h-7 px-2 text-xs"
                    onClick={() => onLater(item)}
                  >
                    {t('chat.laterLink')}
                  </Button>
                )}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* Fixed prefixes of wakeup event messages, kept in sync with the composing side (the script pump and the research pump's composeWakeupMessage). Still a user-role entry in model history (protocol constraint); the renderer uses the prefix only to choose the display form */
const SCRIPT_EVENT_PREFIX = '[脚本事件]';
const RESEARCH_EVENT_PREFIX = '[Auto Research 唤醒]';

function isWakeEvent(text: string): boolean {
  return text.startsWith(SCRIPT_EVENT_PREFIX) || text.startsWith(RESEARCH_EVENT_PREFIX);
}

/** Wakeup event card: a centered system notification with no avatar or user slot; the body shows the log tail in small monospace text */
function WakeEventCard({ text, trCtx }: { text: string; trCtx: PanelTrCtx | null }) {
  const { t } = useT();
  const script = text.startsWith(SCRIPT_EVENT_PREFIX);
  const body = text.replace(script ? SCRIPT_EVENT_PREFIX : RESEARCH_EVENT_PREFIX, '').trim();
  /* Display-layer translation: the stored body is the scheduling instruction for the model (user role, not translated in history), but the card is an event notification for the user, so its body follows the UI language (tracebacks keep the original text). trCtx comes from the page top level: the card does not call useTrCtx, avoiding duplicate model-list fetches across cards */
  const bodyTr = useTrMap(body ? [body] : [], trCtx);
  return (
    <div className="mx-auto w-full max-w-[85%]">
      <div className="border-border/60 bg-muted/40 rounded-lg border px-3 py-2">
        <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
          {script ? <Terminal size={12} className="flex-none" /> : <FlaskConical size={12} className="flex-none" />}
          {script ? t('chat.scriptEvent') : t('chat.researchEvent')}
        </div>
        <pre className="text-muted-foreground mt-1.5 max-h-40 overflow-auto font-mono text-[11.5px] leading-[18px] break-all whitespace-pre-wrap">
          {bodyTr.get(body) ?? body}
        </pre>
      </div>
    </div>
  );
}

/** Markdown rendering of assistant bodies. Styles use a handwritten components map to match the existing bubble system (no tailwind typography plugin for a single consumer). react-markdown escapes raw HTML by default, so injected fragments in model output are not executed. Unclosed bold/heading markers during streaming briefly show as literal symbols: a transient state common to all streaming markdown renderers, left unhandled */
/* Markdown link routing: in-app links from the agent (e.g. /research/:id/scripts#scripts in a summary) use SPA navigation to keep chat page state, with the hash anchor handled by the detail shell's scroll-to mechanism; external links still open in a new tab. The <a> element is preserved so middle-click and copy-link semantics are unchanged */
function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const navigate = useNavigate();
  const internal = Boolean(href && href.startsWith('/') && !href.startsWith('//'));
  return (
    <a
      href={href}
      {...(internal ? {} : { target: '_blank', rel: 'noreferrer' })}
      className="text-primary underline underline-offset-2"
      onClick={(e) => {
        if (!internal) return;
        e.preventDefault();
        if (href) navigate(href);
      }}
    >
      {children}
    </a>
  );
}

const markdownComponents: NonNullable<Parameters<typeof ReactMarkdown>[0]['components']> = {
  h1: ({ children }) => <h1 className="text-[15px] font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="text-[14px] font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="text-sm font-semibold">{children}</h3>,
  h4: ({ children }) => <h4 className="text-sm font-semibold">{children}</h4>,
  pre: ({ children }) => (
    <pre className="bg-muted overflow-auto rounded-lg p-3 font-mono text-xs leading-5">
      {children}
    </pre>
  ),
  code: ({ className, children }) =>
    String(className).includes('language-') ? (
      <code className="font-mono text-xs">{children}</code>
    ) : (
      <code className="bg-muted rounded px-1 py-0.5 font-mono text-[13px]">{children}</code>
    ),
  a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  table: ({ children }) => (
    <div className="overflow-auto">
      <table className="border-border w-full border-collapse [&_td]:border-border [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border-border [&_th]:bg-muted/50 [&_th]:border [&_th]:px-2 [&_th]:py-1">
        {children}
      </table>
    </div>
  ),
  ul: ({ children }) => <ul className="list-disc ps-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal ps-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="border-primary/40 text-muted-foreground border-s-2 ps-3">{children}</blockquote>
  ),
  hr: () => <hr className="border-border" />,
};

// Unchanged history bodies are not re-parsed; the last message keeps updating from text while streaming.
const MarkdownBody = memo(function MarkdownBody({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2">
      <ReactMarkdown components={markdownComponents}>{text}</ReactMarkdown>
    </div>
  );
});

/** Relative time: coarse granularity ('x minutes ago') is enough for the session list; t is passed by the caller */
function fmtAgo(at: number, t: (key: MessageKey, vars?: Record<string, string | number>) => string): string {
  const s = Math.max(0, Date.now() - at) / 1000;
  if (s < 60) return t('chat.justNow');
  if (s < 3600) return t('chat.minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('chat.hoursAgo', { n: Math.floor(s / 3600) });
  return t('chat.daysAgo', { n: Math.floor(s / 86400) });
}

/* web_search tool result: numbered blocks of title/link/snippet. The instruction to cite 'source [n]' lives in the tool description and WEB_SEARCH_SYSTEM; only the data is given here */
/** Left session list (conversation state only; not rendered in hero state). No 'new chat' entry here: the sidebar chat nav and the header back button already lead back home */
function ConversationList({
  chats,
  activeConv,
  onOpen,
  onRemove,
}: {
  chats: ChatMeta[];
  activeConv: string;
  onOpen: (id: string) => void;
  /** Deletes a conversation; when omitted, no delete entry is shown */
  onRemove?: (id: string) => void;
}) {
  const { t } = useT();
  /* Display-layer translation of conversation names (AI-generated title / first-message summary): uses the global AI model memory (useTrCtx); the name cache is shared site-wide */
  const trCtx = useTrCtx();
  const titleTr = useTrMap(chats.map((c) => c.title), trCtx);
  return (
    <div className="border-border/60 flex w-62 flex-none flex-col border-e">
      <div className="flex-1 overflow-auto">
        {chats.length === 0 && (
          <div className="text-muted-foreground px-3.5 py-2.5 text-[13px]">{t('chat.noChats')}</div>
        )}
        {chats.map((c) => (
          /* The row is a div rather than a button because it contains a delete button (nested buttons are invalid). The delete button appears on hover; the title row reserves pe-5 for it */
          <div
            key={c.id}
            role="button"
            tabIndex={0}
            onClick={() => onOpen(c.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onOpen(c.id);
            }}
            className={cn(
              'group relative flex w-full cursor-pointer flex-col gap-0.5 border-s-2 px-3.5 py-2.5 text-left outline-none',
              c.id === activeConv
                ? 'border-primary bg-primary/8'
                : 'hover:bg-muted border-transparent',
            )}
          >
            <span className="text-foreground truncate pe-5 text-[13px]">{titleTr.get(c.title) ?? c.title}</span>
            <span className="text-muted-foreground text-xs">{fmtAgo(c.updatedAt, t)}</span>
            {onRemove && (
              /* Deletion asks for confirmation, but not via window.confirm: without allow-modals in the preview iframe it never opens and always returns false, so the button looks unresponsive. AlertDialog is rendered by React and unaffected by the sandbox */
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <button
                    type="button"
                    title={t('chat.deleteChat')}
                    className="text-muted-foreground/60 hover:text-state-failed absolute top-2 right-2 rounded p-1 opacity-0 transition-opacity group-hover:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Trash2 size={12} />
                  </button>
                </AlertDialogTrigger>
                {/* Content renders in a portal (DOM under body), but React's synthetic events bubble along the React tree; it is still a descendant of the list row div, so clicking cancel/delete would reach the row's onClick (switch session / go home) and tear down the dialog along with the deletion. Stop propagation here so clicks inside the popover don't affect the outer layer. */}
                <AlertDialogContent onClick={(e) => e.stopPropagation()}>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('chat.deleteChatTitle')}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('chat.deleteChatDesc', { title: titleTr.get(c.title) ?? c.title })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                    <AlertDialogAction onClick={() => onRemove(c.id)}>{t('common.delete')}</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Chat page. Opens with a centered hero composer; after the first message or when opening a past conversation it switches to a left list plus a right conversation area. In compare mode the right side becomes multiple columns, one per model */
export function ChatPage() {
  const { t, locale } = useT();
  /* Mirror of the current locale: when an async translation finishes, check that the locale has not changed (if it has, drop the patch; the refetch for the new locale is already in flight). The locale effect relies on it to align the refetch on language switch */
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const mod = MODULES.chat;
  const navigate = useNavigate();
  const [started, setStarted] = useState(false);
  const [compare, setCompare] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const convParam = searchParams.get('conv');

  /* Model config comes from ~/.trainbench/models.json, managed on the Models page; expo mode also prepends the default models */
  const [modelConfigs, setModelConfigs] = useState<ModelConfig[]>([]);
  const ids = modelConfigs.map((m) => m.id);
  const [models, setModels] = useState<string[]>([]);
  const [single, setSingle] = useState('');
  /* Login session and default models: msModelIds marks the models that authenticate with the session token (sent as the x-swift-api-key header on submit). Always empty when logged out: one code path for both modes */
  /* Global (machine-side) settings: the persona prompt is resolved here, default sampling is synced once after load, and the token shares the same origin */
  const { mode: launch, settings, loaded: settingsLoaded } = useSettings();
  const token = settings.msToken;
  const [msModelIds, setMsModelIds] = useState<Set<string>>(new Set());
  /* twinkle-server connections authenticate with the session token like the MS default models:
     their LoRA checkpoints live under the visitor's own token (the proxy prefers the header key). */
  const twinkleIds = useMemo(
    () => new Set(modelConfigs.filter((c) => isTwinkleBaseUrl(c.baseUrl, settings.serverBaseUrl)).map((c) => c.id)),
    [modelConfigs, settings.serverBaseUrl],
  );
  const needsToken = (modelId: string) => msModelIds.has(modelId) || twinkleIds.has(modelId);
  /* twinkle-server LoRA of the single-model chat: the user's remote checkpoints (twinkle:// paths;
     the hub id once pushed). Each turn sends the pick as adapter_uri; needs a credential - the
     machine-side key in normal mode, the session token in expo. */
  const [loraUri, setLoraUri] = useState('');
  const sessionToken = token && token !== '***' ? token : '';
  const { loras: remoteLoras } = useRemoteLoras(launch !== 'expo' || !!sessionToken, {
    token: sessionToken,
    base: settings.serverBaseUrl,
  });
  /* Current conversation: '' = not started yet (hero state or right after 'New chat'); created when the first message is sent */
  const [activeConv, setActiveConv] = useState('');
  /* The home session list only shows home conversations: PageAssistant sessions carry a page marker and continue in their own page's assistant list */
  const chats = useChats().filter((c) => !c.page);

  /* Research binding: the research session attached to the current conversation. Discovered on conversation switch and refreshed after each send completes (create_research is persisted server-side only after the round trip ends). When bound: event polling (see the wakeup effect below send), a research status badge next to the column's model selector, and constant injection of the Research guide and tools */
  const [research, setResearch] = useState<ResearchSummary | null>(null);
  /* Research panel (research record + event stream embedded in the conversation area); toggled by the badge, full detail is fetched only while open */
  const [researchPanelOpen, setResearchPanelOpen] = useState(false);
  const [researchDetail, setResearchDetail] = useState<ResearchSession | null>(null);
  useEffect(() => {
    if (!activeConv) {
      setResearch(null);
      return;
    }
    listResearch()
      .then((list) => setResearch(boundResearch(list, activeConv)))
      .catch(() => {
        /* Server research endpoint temporarily unavailable: this turn carries no binding, the conversation is not blocked */
      });
  }, [activeConv]);
  const refreshResearchBinding = (conv: string) => {
    listResearch()
      .then((list) => setResearch(boundResearch(list, conv)))
      .catch(() => {});
  };

  /* turns is a render cache (the source of truth is the server's convs.json): filled by the convParam effect's fetch on conversation switch/refresh, with turn increments applied via SSE patches. localStorage is no longer the storage of the conversation itself */
  const [turns, setTurns] = useState<Record<string, Record<string, ChatMessage[]>>>({});
  /* Columns with a running turn (maintained via SSE); streaming is derived from it. Turns execute on the server, and after a refresh the busy state is restored by the first SSE sync event rather than reset with the component lifecycle */
  const [busyList, setBusyList] = useState<string[]>([]);
  const streaming = busyList.length > 0;
  /* Navigation intents raised by create_* tools, bucketed by 'conversation :: model column', including the engine suspension callId so the turn resumes after 'View'/'Later'. Prefill and navigation happen only on click (the user may prefer to keep chatting, and auto-navigation would interrupt). A clicked button is consumed; an unclicked one stays and is replayed after a refresh through SSE-suspended replay (component state only: navigation is an immediate decision and is not persisted in turns) */
  const [pendingLinks, setPendingLinks] = useState<Record<string, PendingLink[]>>({});
  /** Skill injection block: the list is fetched and assembled once on mount and consumed by send() (empty string = no skills, nothing injected) */
  const [skillsSystem, setSkillsSystem] = useState('');

  /* The URL conv param is the only switch for conversation state: a value enters that conversation; clearing it (sidebar 'Chat' nav, 'New chat', or clicking the current session again) returns home. convParam is the only dependency: the hero first send writes conv (see send), and the effect's if branch is idempotent with the send side's setActiveConv/setStarted, so send state is never reset. Entering a conversation also restores the model it actually used: the default selection (first list entry or official default model) may differ from the bucket holding the messages, which would leave the right side empty (messages sit in another model's bucket and the history looks lost). The selected bucket is kept if it has messages; otherwise the bucket with the most messages is selected (the primary column of a compare conversation, the only bucket of a single-model one). Only the closure mirror is read: switching happens after mount with turns in hand, and the effect does not rerun mid-stream (convParam is the only dependency), so a manually selected model is not reverted */
  useEffect(() => {
    if (convParam) {
      setActiveConv(convParam);
      setStarted(true);
      restoreBucketModel(convParam, turns[convParam] ?? {});
      /* Fetch server buckets (when the conversation activates; redone by the same function on visibility restore, see the listener below) */
      void pullServerTurns();
    } else {
      setActiveConv('');
      setStarted(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convParam]);

  /* Restore the conversation's primary column: keep the selected bucket if it has messages (manual switches and model-change moves are respected); otherwise select the bucket with the most messages. On refresh the convParam effect runs before the fetch (turns still empty), so the restore is redone by pullServerTurns once the server buckets arrive; otherwise single mode would stay on the default model and show an empty column while the messages sit in another model's bucket */
  const restoreBucketModel = (conv: string, buckets: Record<string, ChatMessage[]>) => {
    if ((buckets[single] ?? []).length) return;
    let best = '';
    let bestLen = 0;
    for (const [m, msgs] of Object.entries(buckets)) {
      if (msgs.length > bestLen) {
        best = m;
        bestLen = msgs.length;
      }
    }
    if (best) setSingle(best);
  };

  /* Display-layer translation: assistant messages in fetched server buckets are translated into the current UI language for display; stored originals are untouched. Originals enter the column first (non-blocking) and translations are patched in place afterwards. The updater is a pure mapping (idempotent under StrictMode double invoke), so messages appended by SSE during translation survive (when base is longer only the covered prefix is patched; when base is shorter nothing changes). The patch is dropped if the locale changed meanwhile; a locale switch refetches via the deps effect. Each bucket is translated with its column's model (the MS default column carries the session token, models.json columns do not: same auth rule as turn submission); cache hits cost zero model calls */
  const translateAndPatch = async (conv: string, buckets: Record<string, ChatMessage[]>) => {
    const entries = Object.entries(buckets);
    const translated = await Promise.all(
      entries.map(([m, msgs]) =>
        translateHistoryMessages({
          locale,
          model: m,
          apiKey: needsToken(m) && token ? token : undefined,
          msgs,
        }),
      ),
    );
    if (localeRef.current !== locale) return;
    const trMap: Record<string, ChatMessage[]> = {};
    entries.forEach(([m], i) => {
      trMap[m] = translated[i];
    });
    setTurns((prev) => {
      const cur = prev[conv];
      if (!cur) return prev;
      let changed = false;
      const merged = { ...cur };
      for (const [m, msgs] of Object.entries(trMap)) {
        const base = cur[m];
        if (!base || base.length < msgs.length) continue;
        const next = base.map((msg, i) => {
          const tr = msgs[i];
          /* Replace when any of content/reasoning/notice has a translation: a truncation notice only changes notice (content is unchanged), so comparing content alone would drop the notice translation */
          return msg.role === 'assistant' && tr &&
            (tr.content !== msg.content || tr.reasoning !== msg.reasoning || tr.notice !== msg.notice)
            ? tr
            : msg;
        });
        if (next.some((msg, i) => msg !== base[i])) {
          merged[m] = next;
          changed = true;
        }
      }
      return changed ? { ...prev, [conv]: merged } : prev;
    });
  };
  const translateAndPatchRef = useRef(translateAndPatch);
  translateAndPatchRef.current = translateAndPatch;

  /* Display-layer translation of the embedded research panel title (research goal): trCtx uses the currently selected model (same as the embedded panel); the original is kept when no model is selected */
  const goalTr = useTrMap(
    research?.goal ? [research.goal] : [],
    single ? { locale, model: single, apiKey: needsToken(single) && token ? token : undefined } : null,
  );

  /* Bucket fetch (shared by conversation activation and page visibility restore): the server is the single source of truth; when the local copy is shorter than the server's, the server version is adopted (turns written by wakeup turns while the page was closed and increments lost to dropped SSE frames are filled in here). The component does not remount when the tab becomes visible again, so the fetch must follow visibility */
  const pullServerTurns = async (): Promise<void> => {
    if (!convParam) return;
    const buckets = await fetchConvBuckets(convParam);
    if (!Object.keys(buckets).length) return;
    /* Once the server buckets arrive, rerun the primary-column restore (on refresh the convParam effect runs before the fetch) */
    restoreBucketModel(convParam, buckets);
    setTurns((prev) => {
      const cur = prev[convParam] ?? {};
      let changed = false;
      const merged = { ...cur };
      for (const [m, msgs] of Object.entries(buckets)) {
        if (msgs.length > (cur[m]?.length ?? 0)) {
          merged[m] = msgs;
          changed = true;
        }
      }
      if (!changed) return prev;
      return { ...prev, [convParam]: merged };
    });
    /* Display-layer translation: originals enter the column first and translations are patched in place afterwards (non-blocking); goes through a ref because the convParam effect closure is the render at creation time, while this needs the latest locale/token/model list */
    void translateAndPatchRef.current(convParam, buckets);
  };
  const pullServerTurnsRef = useRef(pullServerTurns);
  pullServerTurnsRef.current = pullServerTurns;
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pullServerTurnsRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  /* Locale switch: refetch server buckets and retranslate for display under the new locale (the cache key includes the locale, so the old locale's cache is kept and switching back is free); with no conversation, pullServerTurns returns immediately */
  useEffect(() => {
    void pullServerTurnsRef.current();
  }, [locale]);

  useEffect(() => {
    void (async () => {
      try {
        /* When logged in, move the server-picked default models (the first available DeepSeek/Kimi/Qwen on dolphin) to the top of the dropdown and select the very first one by default; a failed list fetch does not block chat and falls back to the models.json entries. When logged out only models.json is loaded. Manually added MS inference entries are not duplicated against the popularity list */
        const [configs, ms] = await Promise.all([
          listModels(),
          token ? listMsModels({ apiKey: token }).catch(() => null) : Promise.resolve(null),
        ]);
        if (ms) setMsModelIds(new Set(ms.models.map((m) => m.model)));
        const merged = mergeMsModels(ms, configs);
        setModelConfigs(merged);
        setSingle((prev) => prev || ms?.default || merged[0]?.id || '');
        setModels((prev) => (prev.length ? prev : merged.slice(0, 2).map((c) => c.id)));
      } catch (e) {
        toast.error(String(e));
      }
    })();
  }, [token]);

  /* Skill list: fetched once on mount and assembled into the system injection block. Failures are silent (skills are an enhancement, not a dependency; a broken endpoint must not block chat); an empty list injects nothing */
  useEffect(() => {
    listSkills()
      .then((skills) => setSkillsSystem(buildSkillsSystem(skills)))
      .catch(() => {
        /* Server skill endpoint temporarily unavailable: this session turn carries no skill context */
      });
  }, []);

  const modelOptions = ids.map((m) => ({ value: m, label: m }));
  /* LoRA candidates follow the selected model: a LoRA only loads on its own base. A pick that no
     longer matches the model (switched afterwards) is not sent. */
  const loraOptions = useMemo(() => {
    const base = modelConfigs.find((c) => c.id === single)?.model;
    if (!base) return [];
    return remoteLoras
      .filter((l) => l.baseModel === base)
      .flatMap((l) => [
        ...l.checkpoints.map((c) => remoteLoraOption(l, c)),
        /* The pushed copy outlives the server's checkpoint store */
        ...(l.hubModelId ? [{ value: l.hubModelId, label: l.hubModelId, hint: l.runId }] : []),
      ]);
  }, [modelConfigs, single, remoteLoras]);
  const activeLora = loraOptions.some((o) => o.value === loraUri) ? loraUri : '';
  /* Radix items reject an empty value: the bare-model entry is this sentinel */
  const NO_LORA = 'base';
  const columnTurns = (modelId: string): ChatMessage[] => turns[activeConv]?.[modelId] ?? [];

  /* Estimated token usage per column of the current conversation: memoized per message so streaming increments only recompute the last message (the only one whose reference changes per frame); history entries are never recalculated. Columns sit side by side in compare mode, so the header numbers compare directly */
  const activeBuckets = turns[activeConv];
  const convTokensMap = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [m, msgs] of Object.entries(activeBuckets ?? {})) {
      if (msgs.length) out[m] = convTokens(msgs);
    }
    return out;
  }, [activeBuckets]);

  /* Next auto-wakeup during a research stall (minutes): stallSince is set when nothing is in flight and the session is non-terminal (maintained by the server sentinel every 2s, cleared whenever a task or turn is running). Next trigger = 30 minutes with nothing in flight and at least 1 hour since the last stall event (cooldown); both parameters mirror the sentinel in vite.config.ts. The decision badge shows it so the user need not guess whether the background job is still alive */
  const idleWakeMin = (() => {
    if (!research || research.status !== 'deciding' || !research.stallSince) return null;
    const next = Math.max(research.stallSince + 30 * 60_000, (research.lastStallAt ?? 0) + 60 * 60_000);
    return Math.max(Math.ceil((next - Date.now()) / 60_000), 1);
  })();

  /* Click: apply the prefill (with conversation context) -> navigate -> notify the engine to resume the turn (the model learns that the user navigated) -> consume the intent */
  const goCreatedLink = (modelId: string, item: PendingLink) => {
    writePrefill(item.link.module, item.link.payload);
    navigate(item.link.to);
    setPendingLinks((prev) => {
      const rest = (prev[`${activeConv}::${modelId}`] ?? []).filter((x) => x !== item);
      const next = { ...prev };
      if (rest.length) next[`${activeConv}::${modelId}`] = rest;
      else delete next[`${activeConv}::${modelId}`];
      return next;
    });
    void resolvePageTool(
      activeConv,
      modelId,
      item.callId,
      `用户已点击跳转到 ${item.link.to}，表单已按上述参数预填；目标页的 AI 助手会带着这段对话续聊，后续引导交给它。`,
    );
  };
  /* Later: no navigation, the button stays (still clickable later), and the engine is notified so the suspended turn finishes and the model can keep tuning parameters */
  const laterCreatedLink = (modelId: string, item: PendingLink) => {
    void resolvePageTool(
      activeConv,
      modelId,
      item.callId,
      '用户暂未跳转（"前往查看"按钮保留在对话里）；可继续在本对话里调整参数，用户也可能稍后自行前往页面创建。',
    );
  };

  /* Send re-entrancy guard: streaming / draft / activeConv are asynchronously committed React state, so a double click or a second Enter before the commit reads stale guard values (streaming still false, activeConv still empty) and the same message creates two conversations (paired same-name entries in the list). The ref takes effect synchronously and locks the whole streaming round trip */
  const sending = useRef(false);

  /* Session-level shell allow set: command names approved with 'always allow' run directly on later occurrences */
  const allowedCommands = useRef(new Set<string>());

  /* Session-level 'no approval' master switch (in the settings popover): when on, requestApproval approves directly, covering shell, training launch and all other approval surfaces. The source of truth is engine-side (persisted in approvals.json, also effective for background wakeup turns): shown as-is on entering a conversation and synced immediately on toggle. The hero-state sessionStorage key is only a one-shot intent for the 'next conversation', consumed when carried over */
  const [noApproval, setNoApprovalState] = useState(false);
  /* Lets polling closures read the latest master-switch state (noApproval is not in the effect deps, to avoid resubscribing) */
  const noApprovalRef = useRef(false);
  noApprovalRef.current = noApproval;
  useEffect(() => {
    if (!activeConv) {
      /* Hero state: the switch reflects the 'next conversation' intent (sessionStorage key with a suffix) */
      try {
        setNoApprovalState(sessionStorage.getItem('trainbench-noapproval:') === '1');
      } catch {
        setNoApprovalState(false);
      }
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        /* The switch's source of truth is the engine-side session-level exemption (persisted in approvals.json, also effective for background wakeup turns): on entering a conversation, ask the engine first and show its state (including one left on by a previous session; closing the tab does not clear the engine side). The hero intent is consulted only when the engine side is off: the hero key is a one-shot 'next conversation' intent, consumed when carried over, so later new conversations in a long-lived tab do not silently inherit it */
        const res = await fetch(`/api/headless/approvals?conv=${encodeURIComponent(activeConv)}`);
        const r = res.ok ? ((await res.json()) as { bypass?: boolean }) : {};
        if (cancelled) return;
        if (r.bypass === true) {
          setNoApprovalState(true);
          return;
        }
        const hero = sessionStorage.getItem('trainbench-noapproval:') === '1';
        sessionStorage.removeItem('trainbench-noapproval:');
        setNoApprovalState(hero);
        if (hero) sessionStorage.setItem(`trainbench-noapproval:${activeConv}`, '1');
      } catch {
        if (!cancelled) setNoApprovalState(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeConv]);
  const setNoApproval = (v: boolean) => {
    setNoApprovalState(v);
    try {
      if (v) sessionStorage.setItem(`trainbench-noapproval:${activeConv}`, '1');
      else sessionStorage.removeItem(`trainbench-noapproval:${activeConv}`);
    } catch {
      /* sessionStorage unavailable (e.g. privacy mode): fall back to pure component state (closed on refresh) */
    }
    /* Sync to the engine immediately instead of waiting for the next turn submission: research sessions are driven by event wakeups and have no page submission to wait for, so deferring would make the switch impossible to turn off; enabling likewise takes effect for background wakeup turns right away */
    if (activeConv) {
      void fetch('/api/headless/approvals/bypass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conv: activeConv, on: v }),
      }).catch(() => undefined);
    }
  };

  /* Approval state machine for immediately executed operations such as shell (a unified agent-layer hook; cards are rendered below) */
  const { approval, alwaysAllow, setAlwaysAllow, requestApproval, settleApproval } = useApproval({
    onAlwaysAllow: (command) => {
      allowedCommands.current.add(command);
      /* Sync the server allowlist: headless resumed turns after the browser closes use the same list */
      void fetch('/api/headless/approvals/allow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command }),
      }).catch(() => undefined);
    },
  });
  /* Headless approvals: approvals suspended by server-side research turns while the browser was closed are fetched and rendered when the page opens (decisions go via POST; the suspended server turn resumes within 1s). The shared allowlist is loaded into the local allow set at the same time, so 'always allow' holds across headless and browser */
  const [headlessApprovals, setHeadlessApprovals] = useState<
    { id: string; title: string; reason: string; command?: string }[]
  >([]);
  const [headlessAlways, setHeadlessAlways] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!activeConv) {
      setHeadlessApprovals([]);
      return;
    }
    const tick = async () => {
      try {
        const res = await fetch(`/api/headless/approvals?conv=${encodeURIComponent(activeConv)}`);
        if (!res.ok) return;
        const r = (await res.json()) as {
          approvals?: { id: string; title: string; reason: string; command?: string }[];
          allowed?: string[];
        };
        for (const c of r.allowed ?? []) allowedCommands.current.add(c);
        const list = r.approvals ?? [];
        /* Master switch on: suspended engine approvals (including those suspended while the browser was closed) are approved automatically with no card rendered, i.e. the same 'no approval within this session' semantics. alwaysAllow is not passed: the exemption is a session-scoped intent and does not enter the cross-session allowlist */
        if (list.length && noApprovalRef.current) {
          for (const a of list) resolveHeadlessApproval(a.id, true, false);
          return;
        }
        setHeadlessApprovals(list);
      } catch {
        /* Approval endpoint temporarily unreachable: retry on the next tick */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 5000);
    return () => clearInterval(timer);
  }, [activeConv]);
  const resolveHeadlessApproval = (id: string, approve: boolean, allowCommand: boolean) => {
    setHeadlessApprovals((prev) => prev.filter((a) => a.id !== id));
    void fetch(`/api/headless/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve, ...(allowCommand ? { alwaysAllow: true } : {}) }),
    }).catch(() => undefined);
  };
  /* Approval entry under the master switch: the unified form handed to the agent tool layer */
  const approveOrBypass = (title: string, reason: string, command?: string) =>
    noApproval ? Promise.resolve(true) : requestApproval(title, reason, command);

  /* Stop button handle: one controller per send, shared by all compare-mode columns, so stopping stops everything. Stopping also settles pending approvals as rejected so no card is left dangling (the rejection text is fed back and the model wraps up differently). The stopping flag means 'stop clicked, stream not yet finished': abort takes effect with a delay (a running tool completes), so the button spins meanwhile and an effect resets it when the stream ends */
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!streaming) setStopping(false);
  }, [streaming]);
  /* Stop button: aborts the page turns of running columns (engine-side abort; wakeup turns are not page-controlled). Pending approvals are settled as rejected so no card is left dangling */
  const stop = () => {
    if (!streaming || !activeConv) return;
    setStopping(true);
    for (const m of busyList) void abortTurn(activeConv, m);
    settleApproval(false);
  };

  /* Send: append the user message (text + image attachments) to each target column and stream a reply for each. preset is a synthesized message from the Research wakeup channel: text and target columns are fixed (the conversation's bound research model) and ignore the composer draft and attachments. Returns whether anything was actually sent (the wakeup side uses it to decide whether the event was delivered; otherwise it stays pending and retries next tick) */
  const send = async (preset?: { text: string; modelId?: string }): Promise<boolean> => {
    /* In hero state (no conversation yet), sending with empty input sends the default prompt as the first message: the placeholder stays native (muted, non-editable, disappears on input) and its text is read only at send time. Once a conversation has started, empty input does nothing (prevents accidental sends) */
    const text = preset ? preset.text : draft.trim() || (!started ? t(DEFAULT_PROMPT_KEY) : '');
    /* Image-only messages are valid: text may be empty, but there must be at least one image or some text */
    if ((!text && !attachments.length) || streaming || sending.current) return false;
    const targets = preset?.modelId ? [preset.modelId] : compare ? models : [single];
    if (!targets.length) {
      toast.error(compare ? t('chat.errCompareModels') : t('chat.errPickModel'));
      return false;
    }
    /* Default models authenticate with the session token: without login there are no usable credentials (same rule in both modes) */
    if (!token && targets.some((x) => needsToken(x))) {
      toast.error(t('chat.errLoginDefault'));
      return false;
    }
    sending.current = true;
    /* Send the session token when the target columns include an MS login default model (same auth rule as page-side at the engine proxy) */
    const apiKey = targets.some((x) => needsToken(x)) ? token : undefined;
    /* With no conversation (hero first send / right after 'New chat') create one titled from the first sentence; continuing only refreshes the time */
    const conv = activeConv || `c${Date.now().toString(36)}`;
    if (!activeConv) setActiveConv(conv);
    /* The send side keeps 'URL <-> current conversation' in sync: if the URL lags behind activeConv it is rewritten (replace: address only, no history entry). SSE subscription and the convParam restore chain are both keyed on the URL, so a stale URL leaves the turn unwatched: it still runs and persists on the server while the page receives no increments (button state is restored by the sync event after subscribing). The convParam effect's if branch is idempotent with the setActiveConv/setStarted here, so send state is not reset */
    if (convParam !== conv) setSearchParams({ conv }, { replace: true });
    const title = text
      ? text.length > 16
        ? `${text.slice(0, 16)}…`
        : text
      : t('chat.imageTitle', { n: attachments.length });
    pushChat(conv, title);
    setStarted(true);
    /* Synthesized messages do not clear the user's draft and attachments (they stay in the composer for the next normal send) */
    if (!preset) {
      setDraft('');
      setAttachments([]);
    }
    /* Add the conversation to the sidebar 'Recent' list: deduplicated by conversation, so continuing only moves it up. The path carries the conv param so clicking opens that conversation directly (this page listens for ?conv=) instead of a no-op same-route jump */
    pushRecent({
      id: `chat:${conv}`,
      label: title,
      path: `/chat?conv=${encodeURIComponent(conv)}`,
    });

    const userMsg: ChatMessage = {
      role: 'user',
      content: text,
      ...(!preset && attachments.length ? { images: [...attachments] } : {}),
    };
    /* Single-writer architecture: the page only submits turns and locally displays user messages. Execution (history compression, model streaming, tool loop, persistence) lives in the server turn engine, so refreshing or closing the page does not affect a running turn. Increments reach the view via SSE subscription (see the subscription effect below); engine-persisted messages are the single source of truth and page state is only a render cache */
    setTurns((prev) => {
      const buckets = { ...(prev[conv] ?? {}) };
      for (const x of targets) buckets[x] = [...(buckets[x] ?? []), userMsg];
      return { ...prev, [conv]: buckets };
    });

    /* The base system prompt is resolved from the global settings prompt library (machine-side, persisted, effective immediately after edits): the default form injects the 'chat base' prompt, and the 'Research' capsule switches to the research-mode prompt, which is the only difference between the chat page's two roles (testing training results / Research assistance). An empty value injects nothing (blank persona). Research mode additionally gets behavior guidance (docs first, few local file reads), injected in code so it does not drift with old preset text in user settings */
    const { base: basePrompt, research: researchPrompt } = resolvePersona(settings.systemPrompts);
    const persona = (code ? researchPrompt : basePrompt).trim();

    /* Lessons learned are always injected (research/code modes): the first 60 lines of workspace/EXPERIMENTS.md (entries are prepended, newest first). Cross-session failure root causes rely on neither model memory nor conversation summaries: summaries are lossy, while system injection is present verbatim every turn (compressHistory only compresses the dialogue itself). A missing file is skipped silently; the guide teaches the model to create it after the first mistake */
    let lessonsSystem = '';
    if (code || research) {
      try {
        const r = await fsTool({ op: 'read', path: 'EXPERIMENTS.md', root: 'workspace', limit: 60 });
        const c = (r.content ?? '').trim();
        if (c) lessonsSystem = `## 过往实验与踩坑记录（workspace/EXPERIMENTS.md 头部，最新在前；更早的条目用 read_file 读全文件）\n${c}`;
      } catch {
        /* File missing or unreadable: no lessons to inject */
      }
    }

    /* The system block and tool name list are handed to the engine for assembly and execution (the engine builds tools by name; tool executions call the local HTTP API via apiBase(), the same execution surface as the browser). Tool name registry: buildTools in server/turnEngine.ts */
    const systemBlocks = [
      /* Replies follow the UI language: the instruction comes first and later mixed Chinese/English blocks do not change it */
      replyLanguageSystem(settings.locale),
      ...(persona ? [persona] : []),
      ...(web ? [WEB_SEARCH_SYSTEM] : []),
      ...(code ? [RESEARCH_GUIDANCE] : []),
      /* Research guide: always present in research mode (interview stage) or when the conversation is bound to a research session (loop stage) */
      ...((code || research) ? [RESEARCH_GUIDE] : []),
      ...(lessonsSystem ? [lessonsSystem] : []),
      HOME_SYSTEM,
      /* Workbench action guide: the right pointers for swift usage / dataset entry points / model choice / compute sharding */
      WORKBENCH_GUIDE,
      /* Skill docs are always injected on the home page (same role as task tools: inherent workbench context) */
      ...(skillsSystem ? [skillsSystem] : []),
    ];
    const toolNames = [
      'read_skill',
      'list_catalog',
      'env_info',
      'read_swift_source',
      /* Conversations bound to a research session get the workspace tools: data preparation in the loop (writing preprocessing scripts, running Challenger components, inheriting and rewriting) relies on write_file/run_script and must not depend on the user remembering to turn on the 'Research' capsule, which may be off during an event wakeup */
      ...((code || research) ? ['workspace', 'research'] : []),
      ...(web ? ['web'] : []),
      'home',
    ];

    sending.current = true;
    try {
      const r = await submitTurn(conv, {
        text,
        models: targets,
        ...(!preset && attachments.length ? { images: [...attachments] } : {}),
        system: systemBlocks,
        tools: toolNames,
        /* New conversations are registered by the engine with this title (the server-side chats registry stays in sync with the local pushChat) */
        ...(activeConv ? {} : { title }),
        ...(apiKey ? { apiKey } : {}),
        /* Master switch: the engine approves every approval in this turn directly (the engine-side equivalent of the former approveOrBypass) */
        ...(noApproval ? { noApproval: true } : {}),
        /* The LoRA choice is explicit: a pick, or '' for the bare base model over a connection's default LoRA */
        sampling: {
          temperature,
          topP,
          maxTokens,
          ...(!compare && activeLora ? { adapterUri: activeLora } : {}),
          ...(!compare && !activeLora && modelConfigs.find((c) => c.id === single)?.adapterUri ? { adapterUri: '' } : {}),
        },
      });
      if ('error' in r) {
        toast.error(t('chat.errSubmit'));
        return false;
      }
      /* Optimistically busy (cleared by the SSE turn-done event; restored by the sync event after refresh) */
      setBusyList((prev) => [...new Set([...prev, ...targets])]);
      /* Re-run binding discovery after this submission: create_research is persisted within the round trip, so refreshing here lets event wakeups connect immediately (otherwise it would wait for the next conversation switch). Returns true = the message was actually sent */
      refreshResearchBinding(conv);
      return true;
    } finally {
      sending.current = false;
    }
  };

  /* Turn increment subscription (SSE): the viewing side of the single-writer architecture. Events patch the turns state (render cache) directly; engine-persisted messages remain the single source of truth, and on turn-done the single-conversation bucket is fetched as a reconciliation fallback (fills gaps after dropped SSE frames or a refresh reconnect). busyList is maintained from the same source: the first sync event after a refresh restores button state. Turns from event wakeups (research/scripts) are started by the server's turnTick, and the synthesized message and subsequent increments are seen here live */
  useEffect(() => {
    if (!convParam) {
      setBusyList([]);
      return;
    }
    const conv = convParam;
    /* Suspend restore: on reconnect (refresh / switching back to a conversation) replay pending create_link navigation intents (the button returns and stays clickable; deduplicated by callId for idempotency) */
    void fetchPendingPageTools(conv).then((calls) => {
      for (const c of calls) {
        if (c.name !== 'create_link') continue;
        /* executor = the model actually executing the suspended turn (the column name under home-page bucketing) */
        const m = c.executor;
        if (!m) continue;
        try {
          const link = JSON.parse(c.arguments) as CreatedLink;
          if (!link || typeof link !== 'object' || !link.to || !link.module) continue;
          setPendingLinks((prev) => {
            const bucket = (prev[`${conv}::${m}`] ?? []).filter((x) => x.callId !== c.id);
            return { ...prev, [`${conv}::${m}`]: [...bucket, { link, callId: c.id }] };
          });
        } catch {
          /* Skip a bad payload: the button doesn't replay; the pending turn is settled by stop/generation bump */
        }
      }
    });
    const patchColumn = (model: string, fn: (msgs: ChatMessage[]) => ChatMessage[]): void => {
      setTurns((prev) => {
        const bucket = prev[conv]?.[model] ?? [];
        return { ...prev, [conv]: { ...(prev[conv] ?? {}), [model]: fn(bucket) } };
      });
    };
    const close = openTurnLive(conv, (ev) => {
      if (ev.conv !== conv) return;
      switch (ev.type) {
        case 'sync':
          setBusyList(ev.models ?? []);
          return;
        case 'turn-start':
          setBusyList((prev) => (prev.includes(ev.model) ? prev : [...prev, ev.model]));
          return;
        case 'user': {
          /* Synthesized wakeup message: appended locally only if not already present (deduplicated by role + content) */
          const incoming = ev.message;
          if (!incoming) return;
          setTurns((prev) => {
            const bucket = prev[conv]?.[ev.model] ?? [];
            const last = bucket[bucket.length - 1];
            if (last?.role === 'user' && last.content === incoming.content) return prev;
            return { ...prev, [conv]: { ...(prev[conv] ?? {}), [ev.model]: [...bucket, incoming] } };
          });
          return;
        }
        case 'page-tool': {
          /* Suspended create_* intents (the engine is waiting for the user's decision): render a 'View' button and a 'Later' button. Other page tools (set_form_fields etc.) belong to each page's AI panel and are not consumed here */
          const call = ev.call;
          if (!call || call.name !== 'create_link') return;
          try {
            const link = JSON.parse(call.arguments) as CreatedLink;
            if (!link || typeof link !== 'object' || !link.to || !link.module) return;
            setPendingLinks((prev) => ({
              ...prev,
              [`${conv}::${ev.model}`]: [...(prev[`${conv}::${ev.model}`] ?? []), { link, callId: call.id }],
            }));
          } catch {
            /* Drop a bad payload: the turn is settled as pending-wait or stopped */
          }
          return;
        }
        case 'assistant-start':
          patchColumn(ev.model, (msgs) => [...msgs, { role: 'assistant', content: '' }]);
          return;
        case 'delta':
          patchColumn(ev.model, (msgs) => {
            const last = msgs[msgs.length - 1];
            if (!last || last.role !== 'assistant') return msgs; /* Out-of-order guard */
            return [
              ...msgs.slice(0, -1),
              {
                role: 'assistant' as const,
                content: last.content + (ev.content ?? ''),
                reasoning: (last.reasoning ?? '') + (ev.reasoning ?? ''),
                toolCalls: ev.toolCalls?.length ? [...(last.toolCalls ?? []), ...ev.toolCalls] : last.toolCalls,
              },
            ];
          });
          return;
        case 'assistant':
        case 'tool':
        case 'error': {
          /* Full engine-persisted message: aligned at the tail (an equivalent replacement when deltas are already concatenated, a fill-in for dropped frames) */
          if (!ev.message) return;
          const incoming = ev.message;
          patchColumn(ev.model, (msgs) => {
            const last = msgs[msgs.length - 1];
            if (last && last.role === 'assistant' && incoming.role === 'assistant') {
              return [...msgs.slice(0, -1), incoming];
            }
            return [...msgs, incoming];
          });
          return;
        }
        case 'turn-done': {
          setBusyList((prev) => prev.filter((m) => m !== ev.model));
          /* Reconciliation fallback: lightweight fetch of the single-conversation bucket; the server version is adopted when the page is shorter */
          void fetchConvBuckets(conv).then((buckets) => {
            setTurns((prev) => {
              const cur = prev[conv] ?? {};
              let changed = false;
              const merged = { ...cur };
              for (const [m, msgs] of Object.entries(buckets)) {
                if (msgs.length > (cur[m]?.length ?? 0)) {
                  merged[m] = msgs;
                  changed = true;
                }
              }
              return changed ? { ...prev, [conv]: merged } : prev;
            });
            /* Display-layer translation: assistant replies of new turns are shown in the current UI language; cache hits cost zero calls, and uncached history segments are translated in batches */
            void translateAndPatchRef.current(conv, buckets);
          });
          return;
        }
      }
    });
    return close;
  }, [convParam]);

  /* Lightweight research status polling (status only, after the event pump was split out): status changes of the bound research session (e.g. deciding -> training) update the badge; event wakeups and resumed turns are started by the server's turnTick and their increments arrive through the SSE subscription above */
  useEffect(() => {
    const id = research?.id;
    if (!id) return;
    const tick = async () => {
      try {
        const s = await getResearch(id);
        setResearch((prev) => {
          if (!prev || prev.id !== id || prev.status === s.status) return prev;
          const { events: _pending, ...summary } = s;
          return summary;
        });
      } catch {
        /* Research endpoint temporarily unavailable: keep the previous frame */
      }
    };
    const timer = setInterval(() => void tick(), 2000);
    return () => clearInterval(timer);
  }, [research?.id]);

  /* Background script presence indicator: a model turn ends naturally when a script moves to the background (the send button is restored), so 'tasks are still running' must stay visible. Polls /api/scripts every 2s filtered by conv for the running state; completion notifications are handled by the event pump, this only renders the running status bar */
  const [bgScripts, setBgScripts] = useState<{ id: string; script: string }[]>([]);
  useEffect(() => {
    if (!activeConv) {
      setBgScripts([]);
      return;
    }
    const tick = async () => {
      try {
        const res = await fetch('/api/scripts');
        if (!res.ok) return;
        const { tasks } = (await res.json()) as {
          tasks: { id: string; script: string; status: string; conv?: string }[];
        };
        const running = tasks
          .filter((x) => x.conv === activeConv && x.status === 'running')
          .map(({ id, script }) => ({ id, script }));
        setBgScripts((prev) =>
          prev.length === running.length && prev.every((p, i) => p.id === running[i]?.id && p.script === running[i]?.script)
            ? prev
            : running,
        );
      } catch {
        /* Status endpoint temporarily unavailable: keep the previous frame */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2000);
    return () => clearInterval(timer);
  }, [activeConv]);

  /* Research panel details: while the panel is open, fetch the full session (including eventLog) every 2s so the research record and event stream are visible inside the conversation without visiting the research page; fetching stops when collapsed */
  useEffect(() => {
    const id = research?.id;
    if (!id || !researchPanelOpen) {
      setResearchDetail(null);
      return;
    }
    let alive = true;
    const pull = async () => {
      try {
        const s = await getResearch(id);
        if (alive) setResearchDetail(s);
      } catch {
        /* keep last frame */
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [research?.id, researchPanelOpen]);

  // Composer shared state. Capsule toggles persist across refresh: the history still contains tool-use records,
  // so resetting them to off would make the model keep calling tools that all fail as 'unknown tool' (feels like broken tools)
  const [draft, setDraft] = useState('');
  const [web, setWeb] = useState(() => localStorage.getItem('chat:web') !== '0');
  const [code, setCode] = useState(() => localStorage.getItem('chat:code') === '1');
  useEffect(() => {
    localStorage.setItem('chat:web', web ? '1' : '0');
    localStorage.setItem('chat:code', code ? '1' : '0');
  }, [web, code]);
  const [thinking, setThinking] = useState('mid');
  const [temperature, setTemperature] = useState(0.7);
  const [topP, setTopP] = useState(0.8);
  const [maxTokens, setMaxTokens] = useState<number | undefined>(8192);
  const [attachments, setAttachments] = useState<string[]>([]);
  /* Default sampling comes from global settings (configurable on the preferences page): settings load asynchronously, so a one-time sync runs once loaded; later manual slider changes are not overwritten (synced flips once) */
  const samplingSynced = useRef(false);
  useEffect(() => {
    if (!settingsLoaded || samplingSynced.current) return;
    samplingSynced.current = true;
    const d = settings.chatDefaults;
    setThinking(d.thinking);
    setTemperature(d.temperature);
    setTopP(d.topP);
    setMaxTokens(d.maxTokens);
  }, [settingsLoaded, settings.chatDefaults]);
  /* Attachments are normalized asynchronously one by one (canvas compression), each added as it completes; a decode failure is reported only for that image and does not affect the rest of the batch. Non-image items are skipped silently (the input's accept attribute already filters; this covers drag-and-drop and other bypasses) */
  const addImages = (files: File[]) => {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      normalizeImage(f, t)
        .then((url) => setAttachments((prev) => [...prev, url]))
        .catch((e) => toast.error(t('chat.readImageFail', { name: f.name, err: String(e) })));
    }
  };
  const removeAttachment = (i: number) =>
    setAttachments((prev) => prev.filter((_, j) => j !== i));

  /* Switching the model keeps the conversation and moves the message stream with it: the current bucket (including the compressed summary) is moved wholesale into the new model's bucket, so the right side keeps showing the full history and later messages go to the new model. If the target bucket already has messages (the conversation's existing stream under that model), nothing is moved since overwriting would lose data; it is simply selected. Switching is forbidden while streaming: the background loop is still writing the old bucket, and moving it would split the conversation into two streams */
  const switchModel = (v: string) => {
    if (v === single) return;
    if (streaming) {
      toast.error(tStatic('chat.noSwitchStreaming'));
      return;
    }
    if (started && activeConv) {
      void moveConvBuckets(activeConv, single, v);
      moveSummaries(activeConv, single, v);
      setTurns((prev) => {
        const buckets = { ...(prev[activeConv] ?? {}) };
        const moving = buckets[single];
        if (moving?.length && !buckets[v]?.length) {
          delete buckets[single];
          buckets[v] = moving;
          return { ...prev, [activeConv]: buckets };
        }
        return prev;
      });
    }
    setSingle(v);
  };

  const composer: ComposerState = {
    value: draft,
    onChange: setDraft,
    web,
    setWeb,
    code,
    setCode,
    model: single,
    setModel: switchModel,
    modelOptions,
    thinking,
    setThinking,
    temperature,
    setTemperature,
    topP,
    setTopP,
    maxTokens,
    setMaxTokens,
    attachments,
    addImages,
    removeAttachment,
    /* send has only finally, no catch: throws (connection failure / upstream rejection) are caught and surfaced here. A bare void would swallow the rejection as unhandled, appearing as 'message listed but no feedback, button instantly idle', making it impossible to tell whether a request got no response or was never sent */
    onSend: () => void send().catch((e) => toast.error(String(e))),
    streaming,
    stopping,
    onStop: stop,
    noApproval,
    setNoApproval,
  };

  /* Back to home: clear the conv param and leave conversation state. When the URL has no query (conversation state entered via the 'History' button), setSearchParams triggers no change, so the state is reset manually. The compare switch is reset too: hero state has a single large input with no mode indicator, and a leftover compare flag would silently send the first message to multiple columns (the user thinks they are chatting with one model but lands in compare mode). Compare can be re-enabled via the switch, which is always visible and toggleable in the conversation-state header */
  const goHome = () => {
    setSearchParams({});
    setActiveConv('');
    setStarted(false);
    setCompare(false);
  };

  /* Delete a conversation (the confirmation dialog is in the list component): the registry, 'Recent' and the messages (including summaries) are cleaned up together; if it is the current conversation, switch to the most recent other one (staying on the chat page) */
  const removeChat = (id: string) => {
    deleteChat(id);
    removeRecent(`chat:${id}`);
    void deleteConv(id);
    removeSummaries(id);
    setTurns((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (id === activeConv) {
      /* Deleting the current conversation: switch to the most recent other one in the list (staying on the chat page); only return to the new-chat state when none is left */
      const rest = chats.filter((c) => c.id !== id);
      if (rest.length) setSearchParams({ conv: rest[0].id });
      else goHome();
    }
  };

  // Not started: a full-screen centered composer, with a history entry at the top right of the input
  if (!started) {
    return (
      <div
        /* Visual center sits slightly above the geometric one: extra bottom padding lifts the logo and input by about 36px */
        className="flex flex-col items-center justify-center gap-6 p-6 pb-24"
        style={{ height: contentHeight() }}
      >
        <div className="flex flex-col items-center gap-4">
          {/* Brand row: wing logo + wordmark (public/trainbench.png, Exo2 Italic wght 700 bitmap, solid #4a5588 matching the logo on a transparent background, rendered 305px tall with 4x supersampling) */}
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="" className="h-15 w-15 translate-y-1" />
            <img src="/trainbench.png" alt="TrainBench" className="h-15 w-auto" />
          </div>
          <div className="text-foreground text-[26px] font-semibold">{t('chat.heroTitle')}</div>
        </div>
        {/* The history entry sits above the input on the right (half the outer rhythm as spacing to group them), aligned to the input width. No placeholder without history; the home page stays a single clean input. */}
        <div className="flex w-full max-w-[720px] flex-col items-center gap-3">
          {chats.length > 0 && (
            <div className="flex w-full justify-end">
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground h-7 gap-1.5 px-2.5 text-xs font-normal"
                onClick={() => setStarted(true)}
              >
                <History size={13} /> {t('chat.history')}
              </Button>
            </div>
          )}
          <Composer big placeholder={t(DEFAULT_PROMPT_KEY)} state={composer} />
          {/* Technical notice: centered at the input's width right below it */}
          <HeroTechNote />
        </div>
      </div>
    );
  }

  // In conversation: left session list + right conversation area
  return (
    <>
      <PageHeader
        module={mod}
        wide
        title={t(mod.label)}
        desc={t(mod.desc)}
        back={
          /* Same back link as form pages such as new training (ConfigFormShell form): a subdued small-text link */
          <button
            type="button"
            onClick={goHome}
            className="text-muted-foreground hover:text-foreground mb-0.5 inline-flex cursor-pointer items-center gap-1 text-[12.5px] transition-colors"
          >
            <ArrowLeft size={12} /> {t('common.back')}
          </button>
        }
        extra={
          features.chatCompare ? (
            <SegmentedControl
              value={compare ? 'compare' : 'single'}
              onChange={(v) => setCompare(v === 'compare')}
              options={[
                { value: 'single', label: t('chat.single') },
                {
                  value: 'compare',
                  label: (
                    <span className="flex items-center gap-1.5">
                      <Columns2 size={13} /> {t('chat.compare')}
                    </span>
                  ),
                },
              ]}
            />
          ) : undefined
        }
      />

      {/* 74px is the header strip above. The whole page fits into the same wide Column as the header so the 'Chat' title, the session list on the left and the chat area on the right align strictly on the left; the header block position matches form pages like 'New Training'. Header and body sharing one column is a site-wide rule (same as ConfigFormShell). */}
      <Column wide>
      <div className="flex" style={{ height: contentHeight(74) }}>
        <ConversationList
          chats={chats}
          activeConv={activeConv}
          onOpen={(id) => {
            /* Clicking the current session is a no-op (standard chat semantics); return home via the sidebar 'New chat' nav or the header back link */
            if (id === activeConv) return;
            setStarted(true);
            setSearchParams({ conv: id });
          }}
          onRemove={removeChat}
        />

        <div className="flex min-w-0 flex-1 flex-col p-4">
          <div className="mb-3">
            {compare ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="text-muted-foreground text-[13px]">{t('chat.compareModels')}</span>
                {/* Previously a mode="multiple" dropdown + maxCount. Flattened into checkboxes for the same reason as form pages: with only 5 options, ticking is two steps fewer than open, tick, click outside to close. max=3 is a layout limit; any more columns and each is too narrow to read a full answer. */}
                <CheckboxGroup value={models} onChange={setModels} options={modelOptions} max={3} />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge variant="outline" className="cursor-help">
                      {t('chat.fromDeploy')}
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent>{t('chat.fromDeployHint')}</TooltipContent>
                </Tooltip>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <SelectInput value={single} onChange={switchModel} options={modelOptions} className="w-80" />
                {/* twinkle-server LoRA: only the remote checkpoints trained on the selected base; the first entry is the bare model */}
                {loraOptions.length > 0 && (
                  <SelectInput
                    value={activeLora || NO_LORA}
                    onChange={(v) => setLoraUri(v === NO_LORA ? '' : v)}
                    options={[{ value: NO_LORA, label: t('chat.noLora') }, ...loraOptions]}
                    className="w-72"
                  />
                )}
                {/* Research status badge doubling as panel toggle: opens an inline research record + event stream inside the chat area */}
                {research && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1 px-2.5 text-xs font-normal"
                        onClick={() => setResearchPanelOpen((v) => !v)}
                      >
                        <FlaskConical size={12} />
                        {t(RESEARCH_STATUS_LABELS[research.status])}
                        {idleWakeMin !== null && (
                          <span className="text-muted-foreground font-normal">
                            {' · '}
                            {t('rs.idleWakeShort', { min: idleWakeMin })}
                          </span>
                        )}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t('chat.researchTooltip', {
                        goal: research.goal,
                        done: research.iterations.length,
                        max: research.budget.maxIterations,
                        action: researchPanelOpen ? t('chat.collapse') : t('chat.expand'),
                      })}
                      {idleWakeMin !== null && <div>{t('rs.idleWake', { min: idleWakeMin })}</div>}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-1 gap-3.5">
            {compare ? (
              models.length ? (
                models.map((m, i) => (
                  <ChatColumn
                    key={m}
                    model={m}
                    tone={COLUMN_TONES[i % COLUMN_TONES.length]}
                    messages={columnTurns(m)}
                    tokens={convTokensMap[m]}
                    links={pendingLinks[`${activeConv}::${m}`]}
                    onGo={(item) => goCreatedLink(m, item)}
                    onLater={(item) => laterCreatedLink(m, item)}
                    streaming={streaming}
                  />
                ))
              ) : (
                <div className="text-muted-foreground m-auto text-[13px]">{t('chat.selectCompare')}</div>
              )
            ) : (
              <ChatColumn
                model={single || t('chat.noModelSel')}
                tone="bg-primary"
                messages={columnTurns(single)}
                tokens={convTokensMap[single]}
                links={pendingLinks[`${activeConv}::${single}`]}
                onGo={(item) => goCreatedLink(single, item)}
                onLater={(item) => laterCreatedLink(single, item)}
                streaming={streaming}
              />
            )}
          </div>

          {/* Research panel (inline research record): view the bound session's research state right in the chat: record table + event stream + eval plan + stop. Shares the same panel component with the research page; cross-session listing stays there. Height is capped with scrolling so the chat area isn't squeezed. */}
          {research && researchPanelOpen && (
            <div className="border-border bg-card mb-3 max-h-[55vh] overflow-auto rounded-xl border p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center gap-2">
                <FlaskConical size={14} className="text-primary flex-none" />
                <span className="text-foreground text-[13.5px] font-medium">{goalTr.get(research.goal) ?? research.goal}</span>
                <Badge variant="outline">{t(RESEARCH_STATUS_LABELS[research.status])}</Badge>
                <span className="text-muted-foreground tabular text-xs">
                  {t('chat.iterations', { done: research.iterations.length, max: research.budget.maxIterations })}
                </span>
                <div className="ml-auto flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs font-normal"
                    onClick={() => navigate(`/research/${research.id}/iterations`)}
                  >
                    {t('chat.researchPage')}
                  </Button>
                  {research.status !== 'done' && research.status !== 'escalated' && research.status !== 'stopped' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-state-failed hover:text-state-failed h-7 px-2.5 text-xs font-normal"
                      onClick={() =>
                        void stopResearch(research.id)
                          .then(() => {
                            toast.success(t('chat.stopResearchDone'));
                            refreshResearchBinding(activeConv);
                          })
                          .catch((e) => toast.error(String(e)))
                      }
                    >
                      {t('chat.stopResearch')}
                    </Button>
                  )}
                </div>
              </div>
              {(() => {
                /* Details not yet loaded (first fetch in flight): render an equivalent shape built from the binding summary */
                const view: ResearchSession = researchDetail ?? { ...research, events: [], eventLog: [] };
                const m = view.evalPlan.metric;
                return (
                  <>
                    <div className="text-muted-foreground mb-3 text-xs">
                      {t(EVAL_MODE_LABELS[view.evalPlan.mode])} · {m.dataset} → {m.metricName}
                      {m.limit ? t('chat.evalLimit', { n: m.limit }) : ''} · {t('chat.threshold', { v: view.evalPlan.threshold })}
                      （{view.evalPlan.direction === 'higher' ? t('chat.higherBetter') : t('chat.lowerBetter')}）
                    </div>
                    <IterationsPanel
                      s={view}
                      trCtx={single
                        ? { locale, model: single, apiKey: needsToken(single) && token ? token : undefined }
                        : null}
                    />
                    <div className="h-3" />
                    {/* Event text translation context uses the currently selected model (same as this page's turn submission); null without a model, the panel keeps raw text */}
                    <EventLogPanel
                      s={view}
                      trCtx={single
                        ? { locale, model: single, apiKey: needsToken(single) && token ? token : undefined }
                        : null}
                    />
                  </>
                );
              })()}
            </div>
          )}

          {/* Background script running status bar: makes 'the task isn't finished' visible while scripts are still running; disappears once all reach a terminal state. Completion notifications go through the event pump's wake card and don't overlap with this. */}
          {!!bgScripts.length && (
            <div className="border-border/60 bg-muted/40 mb-3 flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs">
              <Loader2 size={13} className="text-primary animate-spin flex-none" />
              <span className="text-muted-foreground flex-none">{t('chat.bgScripts', { n: bgScripts.length })}</span>
              <span className="text-muted-foreground/70 truncate font-mono text-[11px]">
                {bgScripts.map((s) => s.script).join(' · ')}
              </span>
            </div>
          )}

          {/* Shell approval card: dangerous commands wait for the user's OK here. Placed right above the input, the focus during a conversation, rather than an overlay covering the just-generated tool call block. Rejection isn't the end: the rejection text is fed back as the tool result so the model can try another path. A present command = shell approval, which gets an extra 'always allow this command in this session' checkbox: once checked and allowed, the same command runs directly without a card (task stop/submit approvals have no command and always need a human). */}
          {approval && (
            <div className="border-state-failed/50 bg-card mb-3 rounded-xl border p-3.5">
              <div className="text-foreground flex items-center gap-1.5 text-[13px] font-medium">
                <ShieldAlert size={14} className="text-state-failed flex-none" />
                {t('approval.title')}
              </div>
              <pre className="bg-muted mt-2 max-h-32 overflow-auto rounded-lg p-2.5 font-mono text-xs whitespace-pre-wrap break-all">
                {approval.title}
              </pre>
              {/* pre-line: batch launch approval reasons are multi-line experiment lists; keep the line breaks */}
              <div className="text-muted-foreground mt-1.5 text-xs whitespace-pre-line">{approval.reason}</div>
              {approval.command && (
                <label className="text-muted-foreground mt-2 flex w-fit cursor-pointer items-center gap-1.5 text-xs">
                  <Checkbox checked={alwaysAllow} onCheckedChange={(v) => setAlwaysAllow(v === true)} />
                  {t('approval.alwaysAllow', { command: approval.command })}
                </label>
              )}
              <div className="mt-2.5 flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => settleApproval(false)}>
                  {t('approval.deny')}
                </Button>
                <Button size="sm" onClick={() => settleApproval(true)}>
                  {t('approval.allow')}
                </Button>
              </div>
            </div>
          )}

          {/* Headless pending approval: what the server-side research turn waits on while the browser is closed; once decided, the server turn resumes and research continues iterating. Styled like the local approval card. */}
          {headlessApprovals.map((a) => (
            <div key={a.id} className="border-state-failed/50 bg-card mb-3 rounded-xl border p-3.5">
              <div className="text-foreground flex items-center gap-1.5 text-[13px] font-medium">
                <ShieldAlert size={14} className="text-state-failed flex-none" />
                {t('approval.title')}
              </div>
              <div className="text-muted-foreground mt-1 text-[11px]">{t('approval.headlessBadge')}</div>
              <pre className="bg-muted mt-2 max-h-32 overflow-auto rounded-lg p-2.5 font-mono text-xs whitespace-pre-wrap break-all">
                {a.title}
              </pre>
              <div className="text-muted-foreground mt-1.5 text-xs whitespace-pre-line">{a.reason}</div>
              {a.command && (
                <label className="text-muted-foreground mt-2 flex w-fit cursor-pointer items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={headlessAlways[a.id] === true}
                    onCheckedChange={(v) => setHeadlessAlways((prev) => ({ ...prev, [a.id]: v === true }))}
                  />
                  {t('approval.alwaysAllow', { command: a.command })}
                </label>
              )}
              <div className="mt-2.5 flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => resolveHeadlessApproval(a.id, false, false)}>
                  {t('approval.deny')}
                </Button>
                <Button size="sm" onClick={() => resolveHeadlessApproval(a.id, true, a.command ? headlessAlways[a.id] === true : false)}>
                  {t('approval.allow')}
                </Button>
              </div>
            </div>
          ))}

          <div className="mt-3.5">
            <Composer state={composer} />
          </div>
        </div>
      </div>
      </Column>
    </>
  );
}
