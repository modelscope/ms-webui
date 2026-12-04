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
        ? '页面刷新中断了提交动作；为避免重复提交未自动重执行，请用户在页面上直接点启动按钮完成。'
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
        result = '跳转意图载荷损坏；请重新调 create_* 生成新的跳转。';
      } else if (!confirmBeforeApplyRef.current) {
        writePrefill(link.module, link.payload);
        navigate(link.to);
        result = `用户开启了免确认：已自动落预填并跳转到 ${link.to}，目标页的助手会带着这段对话续聊。`;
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
      result = `未知页面工具 ${call.name}（本面板未注册它的执行体）。`;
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
      return '参数不是合法 JSON；请重发完整的 fields 数组。';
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
        const formDesc = formModeOf(form) || '（空）';
        inactive.push(`${key}（需${f.scopeNote ?? '特定表单形态'}；本批应用后：${formDesc}）`);
        continue;
      }
      if (f.options && !f.options.includes(to)) {
        rejected.push(`${key}: "${to}" 不在合法值（${f.options.join(' / ')}）`);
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
        `以下字段在当前/本批形态下不生效（值不会进命令）：${inactive.join('；')}。把条件字段（task_type/rl_type/tuner/mode）与它们放进同一批提议即可一次生效。`,
      );
    }
    if (notWritable.length) notes.push(`以下字段不在可写面（本页没有这个字段）：${notWritable.join('、')}。`);
    if (readOnly.length) notes.push(`以下字段只读，不能通过本工具修改：${readOnly.join('、')}。`);
    if (already.length) notes.push(`以下字段已是目标值，无需修改：${already.join('、')}。`);
    if (formMode) notes.push(`表单形态（本批提议应用后）：${formMode}。`);
    if (!actions.length && !notWritable.length && !readOnly.length && !already.length && !rejected.length && !inactive.length) {
      notes.push('提议清单为空，没有任何字段。');
    }
    if (rejected.length) notes.push(`以下提议被拒绝（不在字段合法值域）：${rejected.join('；')}。请改用正确的字段与值。`);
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
          ? `免确认已开启：${actions.length} 条修改已自动写入表单（${actions.map((a) => `${a.key}=${a.to}`).join('、')}）。`
          : `已列出 ${actions.length} 条修改卡片（${actions.map((a) => `${a.key}=${a.to}`).join('、')}）。` +
              '用户可逐条点"应用"写入表单；用户批准 submit_form 提交时未决卡片会自动应用。',
      );
    }
    return notes.join(' ');
  };

  /* Page executor for submit_form: engine approval has passed (the user explicitly approved 'submit with this config', i.e. endorsed this batch of proposals), so write pending cards into the form first, then trigger submit - otherwise a user who says ok without clicking apply per card submits an empty form. Auto-applied values must actually take part in this submit: apply is consecutive synchronous setState and React does not flush the re-render until the next macrotask, so a synchronous onSubmit right after reads pre-apply state (old card count / old placement) - page validation passes on old values while the command uses the new combination (seen: 4 cards + disaggregated needing 5 cards slipped past validation and only failed on the CLI-side Ray resource assertion). Hence wait a frame after apply for React to flush, then take the latest closure via onSubmitRef (the onSubmit prop inside SSE callbacks is also a stale closure, same problem and pattern as messagesRef). */
  const triggerSubmit = async (): Promise<string> => {
    if (!onSubmit) return '本页没有接提交动作，请用户在页面上点启动。';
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
        return `提交失败：${outcome}。请修正后重试。`;
      }
      return applied
        ? `已先自动应用 ${applied} 条待确认的修改；任务已创建并跳转任务列表。`
        : '已提交；任务已创建并跳转任务列表。';
    } catch (e) {
      return `提交失败: ${String(e)}`;
    }
  };
  
  /* Page tool definitions submitted by config pages with the turn (carried in the schema; bodies run via page-tool events through runPageTool): set_form_fields shows cards, submit_form carries approval metadata (the engine suspends for approval first; the page section is raised only after approval). search_models is a registry tool, not listed here. */
  const pageToolSpecs = useMemo<PageToolSpec[]>(
    () => {
      const specs: PageToolSpec[] = [];
      if (fields) {
        specs.push({
          name: 'set_form_fields',
          description: `批量修改${label}表单字段。每条修改会以卡片列出，用户逐条点"应用"才落表单。可写字段（恒全集，不随表单当前形态裁剪）：${
            fields
              .map((f) => f.key + (f.options ? `（${f.options.join(' / ')}）` : '') + (f.scopeNote ? `［需${f.scopeNote}］` : ''))
              .join(', ') || '（无）'
          }。带生效条件的字段（［…］标注者）把条件字段与本字段放进同一批提议即可一次生效——同批切 task_type=rl 并配 orm/num_generations 等专有字段是常规操作，不需要分两轮`,
          parameters: {
            type: 'object',
            properties: {
              fields: {
                type: 'array',
                description: '要改的字段清单',
                items: {
                  type: 'object',
                  properties: {
                    key: { type: 'string', description: '字段 key（与表单/CLI flag 同名）' },
                    value: { type: 'string', description: '目标值（一律字符串；枚举字段只接受其合法值）' },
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
          description: `按当前表单内容提交创建${label}任务（等价于用户点启动按钮）。属于重操作，执行前需用户审批`,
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
        ? `你是新建${label}页面的配置助手。回答字段怎么填、给起手值；要改表单用 set_form_fields（修改以卡片列出、用户逐条确认）；用户确认后可用 submit_form 提交（需审批）。工具拿不到的字段值就以用户的话为准，别猜。用户提到的模型名是简称或口语（如 "qwen3.5-4b"）时，先用 search_models 解析出真实 hub id 再写 model 字段；查不到就向用户确认，不要把原话直接当 id。改枚举字段只能用其合法值（工具描述里列了）。可写字段清单是恒全集、不随表单当前形态变化：带生效条件的字段（如 RL 专有参数需 task_type=rl、奖励通道需在线族）在提议时把条件字段（task_type/rl_type/mode/tuner）与本字段放进同一批，一次生效——不要让用户先手动切类型再分批补配。在线 RL（grpo/ppo/rft）提交前必须先配 orm 奖励通道（至少一条，如 orm=accuracy format），否则提交会被拒绝。简单问题直接答，不要为了严谨去翻文档或源码。`
        : `你是${label}模块页面的助手。可以 list_tasks 查看任务、stop_task / delete_task 停止或删除（需用户审批）、rename_task 重命名。操作前先核对任务 id。`,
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
          ? `用户已点击跳转到 ${action.link.to}，表单已按上述参数预填；目标页的 AI 助手会带着这段对话续聊，后续引导交给它。`
          : '用户暂不跳转（稍后再说）；跳转未发生，不要声称已跳转或已预填。',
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
