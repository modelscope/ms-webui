// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, Paperclip, X } from 'lucide-react';
import { listModels, listMsModels, mergeMsModels, type ChatMessage, type ModelConfig } from '@/api/models';
import { translateHistoryMessages } from '@/api/translate';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { pushChat, useChats } from '@/store/chats';
import { writePrefill } from '@/store/prefill';
import { useSettings } from '@/settings/SettingsContext';
import { replyLanguageSystem, useT, type MessageKey } from '@/i18n';
import {
  submitTurn,
  openTurnLive,
  abortTurn,
  fetchConvHistory,
  fetchPendingPageTools,
  resolvePageTool,
  type PageToolSpec,
} from '@/api/turns';
import { listSkills, buildSkillsSystem } from '@/api/skills';
import { CONFIG_ASSISTANT_GUIDE } from '@/agent/builtin';
import type { CreatedLink } from '@/agent/taskTools';
import { normalizeImage } from './attachments';
import { AiChatPanel, messageId, reconcileEngineMessages, toEngineDisplay, userMessage, type AiMessage, type ActionState } from './AiChatPanel';
import { EngineApprovalCard } from './EngineApprovalCard';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { SelectInput } from './FormField';
import type { ModuleKey } from '@/theme/modules';
import { MODULES } from '@/theme/modules';

/** Page AI assistant panel: real model (models.json config) + continued chat; turns run entirely in the server engine (single-writer: execution, persistence and approval suspension are server-side; the panel only submits and watches SSE). Two forms share this component: task list/detail pages pass toolNames 'task:<module>' (engine registry key); the create page (via ConfigFormShell) passes fields + onSubmit so the schema goes with the turn (pageTools) while the executor stays in the page - the engine suspends upward (SSE page-tool event), the page executes and returns the result to resume the turn. ActionCards are applied one by one. Chats are page-scoped: assistant-created chats carry a page tag in the chats registry and appear only in this page's panel (not on ChatPage). Single stream - history is model-agnostic (fixed '*' bucket); the model is only the next turn's executor. Defaults to a new chat (no context). The create page's config assistant injects the skills index and swift source/env tools with the turn (knowledge for filling swift CLI args). */

/** A form field the assistant can read and write (key matches the CLI flag / form key) */
export interface ConfigField {
  key: string;
  label: string;
  /** Current value. Always a string - the assistant only displays and writes back, never computes */
  value: string;
  /** How to write back when a proposal is applied; omit for read-only */
  apply?: (value: string) => void;
  /** Allowed value domain (for enum fields): out-of-domain proposals are rejected with the reason fed back, so the model cannot put an algorithm name into an unrelated enum field and produce an invalid form state */
  options?: readonly string[];
  /** Effectiveness predicate: input is the virtual form after this batch's proposals are applied over the current values (key -> value). When unmet the proposal is rejected with the reason fed back - the writable surface is always the full set, but conditional fields (e.g. RL-only params need task_type=rl) never reach the command unless the form matches, so the conditional field must be proposed in the same batch. Default = effective for any form. */
  active?: (form: Record<string, string>) => boolean;
  /** Human-readable description of the effectiveness condition (shared by the schema description and rejection receipts, e.g. 'task_type=rl and rl_type=grpo') */
  scopeNote?: string;
}

/** One set_form_fields proposal: set a field to a value; the link form is a navigation intent card raised by create_link */
export interface ConfigAction {
  key: string;
  to: string;
  /** Navigation intent card (a create_* from the home page brought into this panel): apply = go view (navigate + prefill), ignore = later */
  link?: CreatedLink;
  /** Suspended call id behind the link card (returned to the engine to resume the turn when the user decides) */
  callId?: string;
}

/** Proposal as shown on the card: field name and current value must both be visible so the user knows what they are clicking */
export function describeConfigAction(a: ConfigAction, fields: ConfigField[], t: (key: MessageKey, vars?: Record<string, string | number>) => string) {
  if (a.link) {
    /* Module name goes through i18n by module key (link.label is a zh snapshot fixed at construction; concatenating it directly yields mixed-language text) */
    return { label: t('assistant.linkActLabel', { label: t(MODULES[a.link.module].label) }) };
  }
  const f = fields.find((x) => x.key === a.key);
  const cur = f?.value;
  return {
    label: t('assistant.cfgActLabel', {
      label: f?.label ?? a.key,
      from: cur ? `${cur} → ` : t('assistant.cfgActFill'),
      to: a.to,
    }),
  };
}

/** Quick follow-up (plain text, prefills the input) */
const SUGGESTIONS: Partial<Record<ModuleKey, MessageKey[]>> = {
  train: ['assistant.quick1', 'assistant.quick2', 'assistant.quick3'],
  eval: ['assistant.quick4', 'assistant.quick5'],
  export: ['assistant.quick6', 'assistant.quick7'],
  deploy: ['assistant.quick8', 'assistant.quick9'],
};

/** ChatMessage from the chat bucket -> panel display message: shared base version + user image restoration (images survive turn-done reconciliation). */
function toDisplay(m: ChatMessage): AiMessage<ConfigAction> {
  return m.role === 'user' && m.images?.length
    ? { ...toEngineDisplay<ConfigAction>(m), images: m.images }
    : toEngineDisplay<ConfigAction>(m);
}

/* turn-done reconciliation merge: the bucket is rebuilt but local cards are re-inserted (see AiChatPanel reconcileEngineMessages). Card insertion relies on the bucket holding no copy of them - the engine only persists receipt text. */

export function PageAssistant({
  open,
  onClose,
  module,
  toolNames,
  fields,
  onSubmit,
  confirmBeforeApply,
  intro,
  initialConv,
  initialModel,
}: {
  open: boolean;
  onClose: () => void;
  module: ModuleKey;
  /** Tool name list (engine registry keys, e.g. 'task:train'): when provided and not in config mode, turns are submitted to the server engine (single-writer - only the engine writes convs.json). Otherwise (omitted, or config mode with fields form tools) the page executes and nothing is persisted. */
  toolNames?: string[];
  /** Form fields: when provided, enables set_form_fields (proposals applied one by one) */
  fields?: ConfigField[];
  /** Submit action: when provided, enables submit_form (heavy approval). Returns string = failure reason (fed back to the model for self-correction and resubmission); null/undefined = success */
  onSubmit?: () => string | null | undefined | Promise<string | null | undefined>;
  confirmBeforeApply: boolean;
  /** Opening message override (passed when arriving from a home-page AI create tool: requirement recap + prefilled overview) */
  intro?: string;
  /** Home-page chat id that initiated the creation (AI prefill navigation): its history is loaded on mount to continue that chat */
  initialConv?: string;
  /** Executor model at creation time (initial selection only; history is model-agnostic) */
  initialModel?: string;
}) {
  const { t, locale } = useT();
  const { settings, update } = useSettings();
  const label = t(MODULES[module].label);
  const navigate = useNavigate();
  const [modelConfigs, setModelConfigs] = useState<ModelConfig[]>([]);
  const [model, setModel] = useState(initialModel ?? settings.aiModel ?? '');
  const chats = useChats();
  /* Current chat: '' = new chat (no context); otherwise a single-stream history chat id. When an AI prefill navigation brings a home-page chat, continue that conversation directly - the 'open conversation' is the user's home-page one, not an empty chat out of nowhere. */
  const [convId, setConvId] = useState(initialConv ?? '');
  const [messages, setMessages] = useState<AiMessage<ConfigAction>[]>([]);
  /* Read the latest messages in SSE callbacks (page-tool etc.): render closures go stale, same pattern as aiAssist's ctxRef */
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  /* The same stale-closure issue applies to onSubmit and fields: SSE callbacks must call the latest render's closure (field values and the shape keys captured by active predicates change per render; an old snapshot computes the virtual form wrong) */
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  /* The confirm-free create_link branch reads the latest settings (SSE callback closures go stale, same as onSubmitRef) */
  const confirmBeforeApplyRef = useRef(confirmBeforeApply);
  confirmBeforeApplyRef.current = confirmBeforeApply;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  /* Multimodal attachments (data URLs): submitted to the engine with the turn, same compression entry as the home page */
  const [attachments, setAttachments] = useState<string[]>([]);
  /* Skills index section: injected by config pages (fields), fetched and assembled once on mount (empty string = no skills, not injected) */
  const [skillsSystem, setSkillsSystem] = useState('');
  /* Page tool call dedup: shared by live SSE frames and recovery replay (execute only on first sight of a callId) */
  const seenPageCalls = useRef(new Set<string>());
  /** Actual executor model of a suspended call (callId -> executor): card return still routes by it after a model switch */
  const pageToolExecutors = useRef(new Map<string, string>());
  /* Stop key: aborts this turn on the server side (engine abort also settles pending approvals and page tools); button spins while stopping */
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!streaming) setStopping(false);
  }, [streaming]);
  const stop = () => {
    if (!convId) return;
    setStopping(true);
    void abortTurn(convId, model);
  };
  /* Skills index: fetched only by config pages (task-page tool set lacks read_skill, so injection has no expansion entry) */
  useEffect(() => {
    if (!fields) return;
    listSkills()
      .then((skills) => setSkillsSystem(buildSkillsSystem(skills)))
      .catch(() => {
        /* Skill registry unreachable: skip injection; turns can still read_skill */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(fields)]);

  /* Model list shares the source with the home/orchestration pages: local models.json + official default models prepended when an MS token is configured (they are not in models.json; sending authenticates with the token carried per turn) */
  const msToken = settings.msToken;
  const [msModelIds, setMsModelIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    void (async () => {
      try {
        const [configs, ms] = await Promise.all([
          listModels(),
          msToken ? listMsModels({ apiKey: msToken }).catch(() => null) : Promise.resolve(null),
        ]);
        setMsModelIds(new Set((ms?.models ?? []).map((m) => m.model)));
        /* Dedup-merge manually added MS inference entries with the popularity list (overlaps shown once) */
        const merged = mergeMsModels(ms, configs);
        setModelConfigs(merged);
        setModel((prev) => prev || ms?.default || merged[0]?.id || '');
      } catch {
        /* Model list unreachable: the selector shows no available models and sending is blocked */
      }
    })();
  }, [msToken]);
  /* Global model selection memory (same settings.aiModel as the orchestration page assistant): a page-specified initialModel (creation intent prefill) wins and is not overridden by memory */
  useEffect(() => {
    if (initialModel) return;
    if (settings.aiModel && modelConfigs.some((c) => c.id === settings.aiModel)) {
      setModel(settings.aiModel);
    }
  }, [settings.aiModel, modelConfigs, initialModel]);

  /* Display-layer translation of fetched history: past conversations are shown in the current UI language while the persisted original is untouched. Translations are cached in localStorage (trainbench-msgtr, key = language + hash of original text); a cache hit makes zero model calls. No model / pure code returns the original as is. trHistoryRef lets the stale SSE closure (deps only convId) read the latest language and executor model. */
  const trHistory = (history: ChatMessage[]): Promise<ChatMessage[]> =>
    translateHistoryMessages({
      locale,
      model,
      apiKey: msModelIds.has(model) && msToken ? msToken : undefined,
      msgs: history,
    });
  const trHistoryRef = useRef(trHistory);
  trHistoryRef.current = trHistory;

  /* Display-layer translation of chat names in the chat switcher: uses the global AI model memory (useTrCtx), independent of history translation (currently selected model); the same-name cache is shared site-wide */
  const chatTrCtx = useTrCtx();
  const titleTr = useTrMap(
    useMemo(() => chats.filter((c) => c.page === module || c.id === convId).map((c) => c.title), [chats, module, convId]),
    chatTrCtx,
  );

  /* On mount or chat switch, fetch the single-stream history from the server (engine single-writer persistence, survives refresh); convId changes caused by first-send registration also land here: leave local optimistic messages alone while the bucket is still empty */
  useEffect(() => {
    if (!convId) return;
    const conv = convId;
    void fetchConvHistory(conv)
      .then(trHistoryRef.current)
      .then((history) => {
        if (!history.length) return;
        setMessages((ms) => reconcileEngineMessages(ms, history, toDisplay));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId, locale]);

  /* Opening message on first open: the override if present (AI prefill navigation), otherwise the scenario default */
  useEffect(() => {
    if (open && messages.length === 0) {
      setMessages([
        {
          id: messageId(),
          role: 'assistant',
          text:
            intro ??
            (fields
              ? t('assistant.introFields', { label, n: fields.length })
              : t('assistant.introTasks')),
        },
      ]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /* Restore/load a conversation (the server bucket is the single source of truth, engine single-writer persistence - survives refresh/switch): show the opening message when content is empty so the panel is not blank. */
  const restoreConversation = (bucket: ChatMessage[]) => {
    if (bucket.length) {
      setMessages(bucket.map((m) => toDisplay(m)));
    } else {
      setMessages([
        {
          id: messageId(),
          role: 'assistant',
          text: intro ?? (fields ? t('assistant.introFields', { label, n: fields.length }) : t('assistant.introTasks')),
        },
      ]);
    }
  };

  /* Switch chat: target loads from the server single-stream history */
  const switchConv = (id: string) => {
    if (streaming) return;
    setConvId(id);
    seenPageCalls.current.clear();
    if (!id) {
      restoreConversation([]);
      return;
    }
    void fetchConvHistory(id).then(trHistoryRef.current).then((history) => {
      restoreConversation(history);
    });
  };

  /* Switch model: the model is only the next turn's executor, history is untouched (single-stream chats are model-agnostic) */
  const switchModel = (id: string) => {
    if (streaming || !id || id === model) return;
    setModel(id);
    update('aiModel', id);
  };

  /* Page-side executor for page tools (config mode): the engine raises a suspended call (SSE page-tool event or recovery replay); this runs the page-side action and returns the result to resume the turn. set_form_fields shows cards for the user to apply one by one (apply is not fed back to the model, existing philosophy); submit_form approval is already done by the engine, the page only performs the submit. submit_form is not re-executed on recovery replay - prevents double submit after a refresh; instead the receipt asks the user to click launch on the page. */
  const runPageTool = async (
    call: { id: string; name: string; arguments: string },
    replay: boolean,
    executor?: string,
  ) => {
    if (seenPageCalls.current.has(call.id)) return;
    seenPageCalls.current.add(call.id);
    /* Remember the actual executor model: if the user switches models later, the card decision still routes by it */
    const exec = executor ?? model;
    pageToolExecutors.current.set(call.id, exec);
    let result = '';
    if (call.name === 'set_form_fields') {
      result = await proposeFormFields(call.arguments);
    } else if (call.name === 'submit_form') {
      result = replay
        ? 'The page was refreshed mid-submit; it was not re-run automatically to avoid a duplicate submission. Ask the user to click the start button on the page to finish.'
        : await triggerSubmit();
    } else if (call.name === 'create_link') {
      /* A creation intent from the home page brought into this panel (chats flow between the home page and each page, the suspension comes along with continuation/replay): no longer an 'unknown tool' error - show a navigation card (apply = go view and prefill, ignore = later) and return to resume the turn only on the user's decision, same semantics as the home page's pendingLinks. With confirmBeforeApply off there is nothing to confirm, so fall straight through to the prefilled navigation (that setting means 'just do it, don't ask'). */
      let link: CreatedLink | null = null;
      try {
        const parsed = JSON.parse(call.arguments || '{}') as CreatedLink;
        if (parsed && parsed.to && parsed.module) link = parsed;
      } catch {
        link = null;
      }
      if (!link) {
        result = 'The navigation payload is corrupted; call the create_* tool again to produce a new navigation.';
      } else if (!confirmBeforeApplyRef.current) {
        writePrefill(link.module, link.payload);
        navigate(link.to);
        result = `Confirm-free mode is on: the prefilled navigation to ${link.to} was performed automatically; the target page's assistant continues this conversation.`;
      } else {
        setMessages((ms) => [
          ...ms,
          {
            id: messageId(),
            role: 'assistant',
            text: t('assistant.linkCardText', { label: t(MODULES[link.module].label) }),
            actions: [{ key: link.to, to: link.to, link, callId: call.id }],
            states: ['pending' as ActionState],
          },
        ]);
        /* Suspend until the user decides (resolve on click/later); do not return yet */
        return;
      }
    } else {
      result = `Unknown page tool ${call.name} (this panel registers no executor for it).`;
    }
    await resolvePageTool(convId, exec, call.id, result);
  };
  
  /* Engine turn delta subscription (SSE): the viewing side of the single-writer architecture. Single-stream chat - filtered by chat only (the model is just the executor; events are not filtered by model); events patch messages directly (render cache), the engine's persisted messages are the single source of truth, and turn-done fetches the single-stream history to reconcile as a fallback (fills gaps after dropped frames/reconnect). streaming state is maintained from the same source: the sync event on first connection restores it (the turn may still be running after reopening the panel/switching chats); suspended page tools are replayed on reconnect. */
  useEffect(() => {
    if (!convId) return;
    const conv = convId;
    /* Suspension recovery: replay suspended page tool calls on reconnect (re-show cards/buttons so a dropped frame cannot leave things hung) */
    void fetchPendingPageTools(conv).then((calls) => {
      for (const c of calls) void runPageTool(c, true, c.executor);
    });
    const close = openTurnLive(conv, (ev) => {
      if (ev.conv !== conv) return;
      switch (ev.type) {
        case 'sync':
          setStreaming((ev.models ?? []).length > 0);
          return;
        case 'turn-start':
          setStreaming(true);
          return;
        case 'user': {
          /* user message of an engine turn (wake-up synthesis or submit echo): skipped if already appended locally */
          const incoming = ev.message;
          if (!incoming) return;
          setMessages((ms) => {
            const last = ms[ms.length - 1];
            if (last?.role === 'user' && last.text === incoming.content) return ms;
            return [...ms, userMessage(incoming.content)];
          });
          return;
        }
        case 'assistant-start':
          setMessages((ms) => [...ms, { id: messageId(), role: 'assistant', text: '', pending: true }]);
          return;
        case 'delta':
          setMessages((ms) => {
            const last = ms[ms.length - 1];
            if (!last || last.role !== 'assistant') return ms; /* Out-of-order guard */
            /* Reasoning and content accumulate separately: the panel's collapsible card shows the 'thinking...' progress from them */
            return [
              ...ms.slice(0, -1),
              {
                ...last,
                text: last.text + (ev.content ?? ''),
                reasoning: (last.reasoning ?? '') + (ev.reasoning ?? ''),
              },
            ];
          });
          return;
        case 'page-tool': {
          /* Suspended tool call raised by the engine: the page executes (shows card / submits) then returns to resume the turn */
          if (!ev.call) return;
          void runPageTool(ev.call, false, ev.executor);
          return;
        }
        case 'assistant':
        case 'tool':
        case 'error': {
          /* Full message persisted by the engine: tail alignment only replaces this turn's streaming placeholder (pending). role alone is not enough - page tool card messages are also assistant messages inserted at the tail (page-tool shows card), and if the persisted event before the engine's continuation treats it as the placeholder, the card is gone forever (receipt says listed, UI does not; flickers under race). */
          const incoming = ev.message;
          if (!incoming) return;
          setMessages((ms) => {
            const disp = toDisplay(incoming);
            const last = ms[ms.length - 1];
            if (last?.role === 'assistant' && last.pending && incoming.role === 'assistant') {
              return [...ms.slice(0, -1), disp];
            }
            return [...ms, disp];
          });
          return;
        }
        case 'turn-done':
          setStreaming(false);
          /* Reconciliation fallback: rebuild from the single-stream history, re-insert local pending cards (otherwise the confirmation surface is wiped) */
          void fetchConvHistory(conv)
            .then(trHistoryRef.current)
            .then((history) => {
              if (!history.length) return;
              setMessages((prev) => reconcileEngineMessages(prev, history, toDisplay));
            });
          return;
      }
    });
    return close;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);

  /* Approval surface for engine turns: task tools (stop_task / delete_task / flow_control etc.) and page tools with approval metadata are suspended server-side (approvals.json), polled and rendered - decisions go via POST, the engine resumes the turn. */
  const [engineApprovals, setEngineApprovals] = useState<
    { id: string; title: string; reason: string; command?: string }[]
  >([]);
  const [engineAlways, setEngineAlways] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!convId) {
      setEngineApprovals([]);
      return;
    }
    const conv = convId;
    const tick = async () => {
      try {
        const res = await fetch(`/api/headless/approvals?conv=${encodeURIComponent(conv)}`);
        if (!res.ok) return;
        const r = (await res.json()) as {
          approvals?: { id: string; title: string; reason: string; command?: string }[];
        };
        setEngineApprovals(r.approvals ?? []);
      } catch {
        /* Approval endpoint temporarily unreachable: retry on the next tick */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 5000);
    return () => clearInterval(timer);
  }, [convId]);
  const resolveEngineApproval = (id: string, approve: boolean, allowCommand: boolean) => {
    setEngineApprovals((prev) => prev.filter((a) => a.id !== id));
    void fetch(`/api/headless/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve, ...(allowCommand ? { alwaysAllow: true } : {}) }),
    }).catch(() => undefined);
  };

  /* Page executor for set_form_fields: turns proposals into one ActionCard message; the user holds apply rights (handleAction writes fields). The returned text is fed back as the tool result - including rejection reasons (out of domain, shape condition unmet) and the note that the user applies items one by one. */
  const proposeFormFields = async (argumentsText: string): Promise<string> => {
    let list: unknown[] = [];
    try {
      const parsed = JSON.parse(argumentsText || '{}') as { fields?: unknown };
      list = Array.isArray(parsed.fields) ? parsed.fields : [];
    } catch {
      return 'Arguments are not valid JSON; resend the complete fields array.';
    }
    const actions: ConfigAction[] = [];
    const rejected: string[] = [];
    /* Per-item states: same value (already in place, success) / ineffective (shape condition unmet, switching field not in this batch) / not writable / read-only. Collapsing several outcomes into one 'no applicable changes' leaves the model guessing (seen: form stuck on sft while reward channel fields were judged unchangeable, so the model could only ask the user to click cards manually and configure in batches). */
    const already: string[] = [];
    const inactive: string[] = [];
    const notWritable: string[] = [];
    const readOnly: string[] = [];
    /* Virtual shape = the form after this batch's proposals are applied: effectiveness is evaluated on the post-apply shape - the model can switch task_type/rl_type and configure algorithm-specific fields in the same batch and pass at once; configuring specific fields without the switch is rejected by name, preventing values that land in the form but never reach the command (dead params failing silently). */
    const form: Record<string, string> = {};
    for (const f of fieldsRef.current ?? []) {
      if (f.value !== '') form[f.key] = f.value;
    }
    for (const item of list) {
      const k = String((item as Record<string, unknown>).key ?? '');
      if (k) form[k] = String((item as Record<string, unknown>).value ?? '');
    }
    /* Shape description: current values of the four condition keys joined into one sentence (shared by rejection receipts and every receipt) */
    const formModeOf = (f: Record<string, string>) =>
      ['task_type', 'rl_type', 'tuner', 'mode'].map((k) => (f[k] ? `${k}=${f[k]}` : '')).filter(Boolean).join('、');
    for (const item of list) {
      const key = String((item as Record<string, unknown>).key ?? '');
      const to = String((item as Record<string, unknown>).value ?? '');
      const f = (fieldsRef.current ?? []).find((x) => x.key === key);
      if (!f) {
        notWritable.push(key);
        continue;
      }
      if (f.active && !f.active(form)) {
        const formDesc = formModeOf(form) || '(none)';
        inactive.push(`${key} (needs ${f.scopeNote ?? 'a specific form shape'}; after this batch applies: ${formDesc})`);
        continue;
      }
      if (f.options && !f.options.includes(to)) {
        rejected.push(`${key}: "${to}" is not a legal value (${f.options.join(' / ')})`);
        continue;
      }
      if (!f.apply) {
        readOnly.push(key);
        continue;
      }
      if (f.value === to) already.push(`${key}=${to}`);
      else actions.push({ key, to });
    }
    /* Form shape (after this batch's proposals are applied): the model cannot see page state; without it, it only discovers the form is still on another type after hitting a wall. */
    const formMode = formModeOf(form);
    const notes: string[] = [];
    if (inactive.length) {
      notes.push(
        `Fields below are inactive under the current / this-batch shape (their values will not reach the command): ${inactive.join('; ')}. Put the condition fields (task_type/rl_type/tuner/mode) into the same batch as them and they take effect at once.`,
      );
    }
    if (notWritable.length) notes.push(`Fields below are not writable (this page has no such field): ${notWritable.join(', ')}.`);
    if (readOnly.length) notes.push(`Fields below are read-only and cannot be changed with this tool: ${readOnly.join(', ')}.`);
    if (already.length) notes.push(`Fields below already hold the target value, no change needed: ${already.join(', ')}.`);
    if (formMode) notes.push(`Form shape (after this batch's proposals apply): ${formMode}.`);
    if (!actions.length && !notWritable.length && !readOnly.length && !already.length && !rejected.length && !inactive.length) {
      notes.push('The proposal list is empty, no fields at all.');
    }
    if (rejected.length) notes.push(`Proposals below were rejected (value outside the legal range): ${rejected.join('; ')}. Use the correct fields and values.`);
    if (actions.length) {
      /* Confirm-free (preference off) has the same semantics as orchestration propose: write the form immediately and mark the card applied - the panel gives no apply button in confirm-free mode, so a pending card would become a dead card 'shown applied while the form is unchanged'. apply is a synchronous setState; the following submit_form section (triggerSubmit) already waits a frame before reading the form, so the automatic write makes it into this submit. */
      const auto = confirmBeforeApplyRef.current === false;
      if (auto) {
        for (const a of actions) {
          (fieldsRef.current ?? []).find((f) => f.key === a.key)?.apply?.(a.to);
        }
      }
      setMessages((ms) => [
        ...ms,
        {
          id: messageId(),
          role: 'assistant',
          text: t('assistant.proposeChanges'),
          actions,
          states: actions.map(() => (auto ? 'applied' : 'pending') as ActionState),
        },
      ]);
      notes.push(
        auto
          ? `Confirm-free mode is on: ${actions.length} change(s) were written to the form automatically (${actions.map((a) => `${a.key}=${a.to}`).join(', ')}).`
          : `${actions.length} change cards were listed (${actions.map((a) => `${a.key}=${a.to}`).join(', ')}).` +
              'The user clicks "Apply" per card to write the form; pending cards are applied automatically when the user approves submit_form.',
      );
    }
    return notes.join(' ');
  };

  /* Page executor for submit_form: engine approval has passed (the user explicitly approved 'submit with this config', i.e. endorsed this batch of proposals), so write pending cards into the form first, then trigger submit - otherwise a user who says ok without clicking apply per card submits an empty form. Auto-applied values must actually take part in this submit: apply is consecutive synchronous setState and React does not flush the re-render until the next macrotask, so a synchronous onSubmit right after reads pre-apply state (old card count / old placement) - page validation passes on old values while the command uses the new combination (seen: 4 cards + disaggregated needing 5 cards slipped past validation and only failed on the CLI-side Ray resource assertion). Hence wait a frame after apply for React to flush, then take the latest closure via onSubmitRef (the onSubmit prop inside SSE callbacks is also a stale closure, same problem and pattern as messagesRef). */
  const triggerSubmit = async (): Promise<string> => {
    if (!onSubmit) return 'This page wires no submit action; ask the user to click the start button on the page.';
    let applied = 0;
    for (const m of messagesRef.current) {
      if (!m.actions?.length) continue;
      m.actions.forEach((a, i) => {
        if (m.states?.[i] !== 'pending') return;
        const target = (fieldsRef.current ?? []).find((f) => f.key === a.key);
        if (target?.apply) {
          target.apply(a.to);
          applied++;
        }
      });
    }
    if (applied) {
      setMessages((ms) =>
        ms.map((m) =>
          m.actions?.length
            ? {
                ...m,
                states: m.actions.map((a, i) => {
                  if ((m.states?.[i] ?? 'pending') !== 'pending') return m.states?.[i] ?? 'pending';
                  const target = (fieldsRef.current ?? []).find((f) => f.key === a.key);
                  return target?.apply ? ('applied' as const) : 'pending';
                }),
              }
            : m,
        ),
      );
      /* Wait for React to flush the re-render (microtask batching finishes before the next macrotask) so the submit closure reads new values */
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    try {
      const outcome = await Promise.resolve(onSubmitRef.current?.());
      /* Feed the real outcome back: failure reasons (page validation or creation error) go to the model so it can complete the config and resubmit (e.g. add orm itself when GRPO lacks a reward channel), instead of treating 'submit triggered' as success while no task was created. */
      if (typeof outcome === 'string' && outcome) {
        return `Submit failed: ${outcome}. Fix and retry.`;
      }
      return applied
        ? `${applied} pending change(s) were applied first; the task was created and the page switched to the task list.`
        : 'Submitted; the task was created and the page switched to the task list.';
    } catch (e) {
      return `Submit failed: ${String(e)}`;
    }
  };
  
  /* Page tool definitions submitted by config pages with the turn (carried in the schema; bodies run via page-tool events through runPageTool): set_form_fields shows cards, submit_form carries approval metadata (the engine suspends for approval first; the page section is raised only after approval). search_models is a registry tool, not listed here. */
  const pageToolSpecs = useMemo<PageToolSpec[]>(
    () => {
      const specs: PageToolSpec[] = [];
      if (fields) {
        specs.push({
          name: 'set_form_fields',
          description: `Batch-edit ${label} form fields. Each change is listed as a card and only lands in the form when the user clicks "Apply" per card. Writable fields (always the full set, never trimmed by the form's current shape): ${
            fields
              .map((f) => f.key + (f.options ? ` (${f.options.join(' / ')})` : '') + (f.scopeNote ? ` [needs ${f.scopeNote}]` : ''))
              .join(', ') || '(none)'
          }. For a field with an activation condition (marked [needs ...]), put the condition field and this field into the same batch and they take effect at once - switching task_type=rl and setting orm/num_generations etc. in one batch is the normal flow, two rounds are not needed`,
          parameters: {
            type: 'object',
            properties: {
              fields: {
                type: 'array',
                description: 'List of fields to change',
                items: {
                  type: 'object',
                  properties: {
                    key: { type: 'string', description: 'Field key (same name as the form / CLI flag)' },
                    value: { type: 'string', description: 'Target value (always a string; enum fields only accept their legal values)' },
                  },
                  required: ['key', 'value'],
                },
              },
            },
            required: ['fields'],
          },
        });
      }
      if (onSubmit) {
        specs.push({
          name: 'submit_form',
          description: `Submit the ${label} creation task with the current form content (same as the user clicking the start button). Heavy operation, needs user approval before it runs`,
          parameters: { type: 'object', properties: {} },
          approval: { title: t('assistant.approveSubmitTitle', { label }), reason: t('assistant.approveSubmitDesc') },
        });
      }
      return specs;
    },
    [label, fields, onSubmit, t],
  );

  const system = useMemo(
    () =>
      fields
        ? `You are the configuration assistant of the new-${label} page. Answer how to fill fields and suggest starting values; to change the form use set_form_fields (changes are listed as cards and confirmed by the user one by one); once the user confirms, submit with submit_form (needs approval). For field values the tools cannot reach, follow the user's words and do not guess. When the model name the user mentions is a short or colloquial form (e.g. "qwen3.5-4b"), resolve the real hub id with search_models before writing the model field; if nothing is found, confirm with the user instead of using the raw words as the id. Enum fields only accept their legal values (listed in the tool description). The writable field list is always the full set and does not change with the form's current shape: for a field with an activation condition (e.g. RL-specific parameters need task_type=rl, reward channels need the online family), put the condition field (task_type/rl_type/mode/tuner) and this field into the same batch so they take effect at once - do not make the user switch the type by hand and then fill in the rest in a second batch. Before submitting online RL (grpo/ppo/rft) the orm reward channel must be configured (at least one, e.g. orm=accuracy format), otherwise the submission is rejected. Answer simple questions directly; do not dig through docs or source just to be thorough.`
        : `You are the assistant of the ${label} module page. You can list tasks with list_tasks, stop or delete with stop_task / delete_task (needs user approval), and rename with rename_task. Check the task id before acting.`,
    [label, fields],
  );

  const handleAction = (msgId: string, index: number, next: 'applied' | 'ignored') => {
    const action = messages.find((m) => m.id === msgId)?.actions?.[index];
    /* Navigation intent card: apply = go view (prefill + navigate), ignore = later (button sinks, the intent no longer blocks the conversation); both outcomes return to the engine to resume the turn (settling the suspension), same semantics as the home page's pendingLinks. */
    if (action?.link && action.callId) {
      if (next === 'applied') {
        writePrefill(action.link.module, action.link.payload);
        navigate(action.link.to);
      }
      void resolvePageTool(
        convId,
        pageToolExecutors.current.get(action.callId) ?? model,
        action.callId,
        next === 'applied'
          ? `The user clicked through to ${action.link.to} and the form was prefilled with the parameters above; the target page's assistant continues this conversation, leave the follow-up to it.`
          : 'The user chose not to navigate for now; no navigation happened, do not claim it did or that anything was prefilled.',
      );
      setMessages((ms) =>
        ms.map((m) => (m.id === msgId ? { ...m, states: m.states?.map((s, i) => (i === index ? next : s)) } : m)),
      );
      return;
    }
    const target = action ? fields?.find((f) => f.key === action.key) : undefined;
    /* Write-back goes through the field's own setter; if the field is gone or read-only, do not fake success - treat as not applied */
    if (next === 'applied' && action && target?.apply) {
      target.apply(action.to);
    }
    const settled = next === 'applied' && !target?.apply ? 'ignored' : next;
    setMessages((ms) =>
      ms.map((m) =>
        m.id === msgId ? { ...m, states: m.states?.map((s, i) => (i === index ? settled : s)) } : m,
      ),
    );
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || streaming || !model) return;
    /* Create the record when there is no chat (first send of a new chat), title from the first sentence; continuing only refreshes the time */
    const conv = convId || `c${Date.now().toString(36)}`;
    const isNew = !convId;
    if (isNew) setConvId(conv);
    const title = text.length > 16 ? `${text.slice(0, 16)}…` : text;
    pushChat(conv, title, module);
    setDraft('');
    const images = [...attachments];
    setAttachments([]);
    /* A single message carries the image (same shape as the home page): the SSE user receipt dedups by text, so splitting them in two makes the body show up twice */
    setMessages((ms) => [...ms, { ...userMessage(text), ...(images.length ? { images } : {}) }]);
    /* Submit a turn (same entry for both forms): the executor is on the server (history compression, model stream, tool loop, persistence all in the engine); deltas reach the view via the SSE subscription below; a new chat hands the title to the engine for registration (server-side chats registry syncs with this machine). Config pages carry pageTools with the turn (executor in the page) and inject the skills index and workbench guidance; task pages reuse toolNames registry keys. The SSE user event brings the same message back; see the subscription effect for tail dedup. */
    setStreaming(true);
    const r = await submitTurn(conv, {
      text,
      models: [model],
      ...(images.length ? { images } : {}),
      system: fields
        ? [replyLanguageSystem(locale), system, CONFIG_ASSISTANT_GUIDE, ...(skillsSystem ? [skillsSystem] : [])]
        : [replyLanguageSystem(locale), system],
      /* Config pages do not mount read_swift_source: form filling needs no source arbitration, and mounting it invites long source-digging turns */
      tools: fields
        ? ['read_skill', 'search_models', 'env_info', ...(toolNames ?? [])]
        : (toolNames ?? []),
      ...(pageToolSpecs.length ? { pageTools: pageToolSpecs } : {}),
      ...(isNew ? { title } : {}),
      /* Single stream: history is model-agnostic; official MS models are not in models.json, the token authenticates per turn */
      singleStream: true,
      ...(msModelIds.has(model) && msToken ? { apiKey: msToken } : {}),
    });
    if ('error' in r) {
      setStreaming(false);
      setMessages((ms) => [...ms, { id: messageId(), role: 'assistant', text: t('chat.errSubmit') }]);
    }
  };

  const modelOptions = [
    ...modelConfigs.map((m) => ({ value: m.id, label: m.id })),
    /* A model carried over by a continued chat may not be in models.json (e.g. the demo-mode default model): add a same-name option so the selector shows it instead of an empty value - whether sending succeeds is up to server auth. */
    ...(model && !modelConfigs.some((m) => m.id === model) ? [{ value: model, label: model }] : []),
  ];
  /* The chat list only shows this page's own chats: each page's assistant keeps its own conversation stream, invisible to the others and absent from ChatPage. A continued chat brought from a home-page AI creation (no page tag) is not in the list, but add an entry if it is currently open - the user must be able to switch back after leaving. */
  const pageChats = chats.filter((c) => c.page === module);
  const convOptions = [
    { value: '', label: t('assistant.newSession') },
    ...pageChats.map((c) => ({ value: c.id, label: titleTr.get(c.title) ?? c.title })),
    ...(convId && !pageChats.some((c) => c.id === convId)
      ? chats.filter((c) => c.id === convId).map((c) => ({ value: c.id, label: titleTr.get(c.title) ?? c.title }))
      : []),
  ];

  /* Pending form proposals at approval time (key=to): approving the submit means approving this batch of values, so they must be visible next to the card; not rendered when all applied (no pending). */
  const pendingConfig = messages.flatMap((m) =>
    (m.actions ?? []).map((a, i) => ({ a, state: m.states?.[i] ?? 'pending' })),
  ).filter((x) => x.state === 'pending');

  return (
    <Sheet modal={false} open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        showOverlay={false}
        className="w-105 gap-0 sm:max-w-none"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <SheetHeader className="px-4 py-3">
          <SheetTitle className="flex items-center gap-2 text-sm">
            <Bot className="text-primary size-4" />
            {t('assistant.pageAssistantTitle', { label })}
          </SheetTitle>
        </SheetHeader>

        {/* Model and session dropdowns + multimodal attachment entry. The model only executes the next turn (history is model-agnostic); a session defaults to new, but any existing one can be resumed. The paperclip picks images (compressed to the multimodal effective resolution) submitted with the turn. File selection must be triggered by a user gesture and the input is reset after use, otherwise re-picking the same image won't fire onChange. */}
        <div className="border-border/60 flex items-center gap-2 border-t px-4 py-2.5">
          <SelectInput
            value={model}
            onChange={switchModel}
            options={modelOptions}
            placeholder={t('assistant.noModel')}
            disabled={!modelOptions.length || streaming}
            className="text-muted-foreground h-7 flex-1 gap-1.5 truncate border-0 px-2 text-xs shadow-none"
          />
          <SelectInput
            value={convId}
            onChange={switchConv}
            options={convOptions}
            disabled={streaming}
            className="text-muted-foreground h-7 flex-1 gap-1.5 truncate border-0 px-2 text-xs shadow-none"
          />
          <label
            className="border-border/60 text-muted-foreground hover:bg-secondary flex h-7 w-7 flex-none cursor-pointer items-center justify-center rounded-md border"
            title={t('assistant.attachImage')}
          >
            <Paperclip className="size-3.5" />
            <input
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void Promise.all(files.map((f) => normalizeImage(f, t).catch(() => null))).then((urls) => {
                  setAttachments((prev) => [...prev, ...urls.filter((u): u is string => u !== null)]);
                });
              }}
            />
          </label>
        </div>
        
        {/* Selected attachment thumbnails, each removable; bad images are dropped silently (the upload entry already catches) */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-4 py-2">
            {attachments.map((src, i) => (
              <span key={i} className="relative">
                <img src={src} alt="" className="border-border size-14 rounded-lg border object-cover" />
                <button
                  type="button"
                  className="bg-destructive absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full text-white"
                  onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                >
                  <X className="size-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* The approval card uses AiChatPanel's trailing slot: after the latest message, above the input, scrolling with the conversation (overlaying the top of the message area would cover it). It lists the config to be applied; without values users cannot judge whether to approve. */}
        <AiChatPanel
          messages={messages}
          describe={(a) => describeConfigAction(a, fields ?? [], t)}
          draft={draft}
          onDraftChange={setDraft}
          onSend={() => void send()}
          onStop={streaming ? stop : undefined}
          stopping={stopping}
          onAction={handleAction}
          confirmBeforeApply={confirmBeforeApply}
          suggestions={(SUGGESTIONS[module] ?? []).map((k) => t(k))}
          placeholder={model ? t('assistant.askPlaceholder', { module: label }) : t('assistant.noModelHint')}
          footerNote={t('assistant.modelHint')}
          trailing={
            engineApprovals.length ? (
              <div className="flex flex-col gap-2">
                {engineApprovals.map((a) => (
                  <EngineApprovalCard
                    key={a.id}
                    approval={a}
                    checked={engineAlways[a.id] === true}
                    onCheck={(v) => setEngineAlways((prev) => ({ ...prev, [a.id]: v }))}
                    onResolve={resolveEngineApproval}
                  />
                ))}
                {pendingConfig.length > 0 && (
                  <div className="border-border/60 bg-muted/40 mx-3 mb-3 rounded-xl border p-3">
                    <div className="text-muted-foreground text-xs font-medium">
                      {t('assistant.applyListTitle')}
                    </div>
                    <div className="mt-1.5 flex flex-col gap-0.5 font-mono text-xs">
                      {pendingConfig.map(({ a }, i) => (
                        <div key={`${a.key}-${i}`} className="whitespace-pre-wrap break-all">
                          <span className="text-muted-foreground">{a.key}</span>
                          <span className="text-foreground"> = {a.to}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : undefined
          }
        />
      </SheetContent>
    </Sheet>
  );
}
