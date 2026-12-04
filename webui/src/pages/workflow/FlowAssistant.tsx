// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import { SelectInput } from '@/components/FormField';
import { EngineApprovalCard } from '@/components/EngineApprovalCard';
import { AiChatPanel } from '@/components/AiChatPanel';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useChats } from '@/store/chats';
import { useTrMap } from '@/hooks/useTrCtx';
import type { GraphEdge, GraphFrame, GraphNode } from './nodeTypes';
import type { AiAction, FlowMessage } from './aiAssist';
import { describeAction, flowIntro, useFlowAiChat } from './aiAssist';
import { useT } from '@/i18n';

export type RunState = 'idle' | 'running' | 'paused';

/** Whole-flow AI assistant drawer (feature 3). Differs from the node panel in context, not UI: AiContext here carries no node, so the AI answers about 'this flow': start, pause, why it's slow overall. Turns run on the server engine (useFlowAiChat); action proposals (change params / add node / start-stop) are surfaced as cards on this page via the page-tool suspension protocol and land on the flow only when the user clicks Apply. Manual start-stop and run state aren't duplicated here: the sole control-plane entry is the canvas toolbar (run/pause/resume/stop), progress shows as canvas nodes lighting up; applied AI start-stop cards go through the same control(). */
export function FlowAssistant({
  open,
  onClose,
  nodes,
  edges,
  frames,
  presetLabel,
  runState,
  confirmBeforeApply,
  onControl,
  onAction,
  baseConv,
  model,
  apiKey,
  modelOptions,
  onModelChange,
}: {
  open: boolean;
  onClose: () => void;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Loop frames: enter the AI context so the assistant can propose new stages into the loop (add_node's frameId) */
  frames?: GraphFrame[];
  presetLabel: string;
  runState: RunState;
  confirmBeforeApply: boolean;
  onControl: (op: 'start' | 'pause' | 'resume' | 'stop') => void;
  /** Non-control proposals (change params, add node) are handed to the page */
  onAction: (a: AiAction) => void;
  /** Session anchor (wf-<flowId>): single-flow history is model-independent, reopening the canvas resumes the history */
  baseConv: string;
  /** Current model id ('' = no available model, send falls back to the offline script); executor only, switching models leaves history untouched */
  model: string;
  /** Session token for MS default models (sent with each turn for auth); models.json entries don't pass it */
  apiKey?: string;
  modelOptions: { value: string; label: string }[];
  onModelChange: (id: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const running = runState === 'running';
  const { t, locale } = useT();
  const chats = useChats();
  const {
    messages, setMessages, streaming, send, stop, convId, switchConv,
    approvals, engineAlways, setEngineAlways, resolveEngineApproval,
  } =
    useFlowAiChat({
      baseConv,
      model,
      apiKey,
      ctx: () => ({ nodes, edges, frames, presetLabel, running }),
      t,
      onControl,
      confirmBeforeApply,
      onAction,
    });

  // On open (or after switching to a new session), show a greeting when there are no messages; later opens keep the last conversation
  useEffect(() => {
    if (open && messages.length === 0) {
      setMessages([flowIntro({ nodes, edges, presetLabel, running }, t)]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, messages.length]);

  /* Translation layer for session names in the session-switcher dropdown: same source as the executor model for turns on this surface (no translation when model is empty, text kept as-is) */
  const titleTr = useTrMap(
    chats.filter((c) => c.page === 'workflow' || c.id === convId).map((c) => c.title),
    model ? { locale, model, apiKey } : null,
  );

  const sendNow = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void send(text);
  };

  const handleAction = (msgId: string, index: number, next: 'applied' | 'ignored') => {
    const action = messages.find((m) => m.id === msgId)?.actions?.[index];
    if (next === 'applied' && action) {
      if (action.kind === 'control') onControl(action.op);
      else onAction(action);
    }
    setMessages((ms) =>
      ms.map((m) =>
        m.id === msgId ? { ...m, states: m.states?.map((s, i) => (i === index ? next : s)) } : m,
      ),
    );
  };

  return (
    /* No overlay, no focus steal: with the assistant open, nodes on the canvas must stay visible lighting up one by one. onInteractOutside is also intercepted, otherwise a canvas click closes the drawer. */
    <Sheet modal={false} open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        showOverlay={false}
        className="w-105 gap-0 sm:max-w-none"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <SheetHeader className="px-4 py-3">
          <SheetTitle className="flex items-center gap-2 text-sm">
            <Bot className="text-primary size-4" />
            {t('wf.assistant')}
          </SheetTitle>
        </SheetHeader>

        {/* Model and session dropdowns (same layout as the page assistant): the model only executes the next turn (history is model-agnostic); the session defaults to this experiment, any history session can be resumed */}
        <div className="border-border/60 flex items-center gap-2 border-y px-4 py-2.5">
          <SelectInput
            value={model}
            onChange={onModelChange}
            options={modelOptions}
            placeholder={t('assistant.noModel')}
            disabled={!modelOptions.length || streaming}
            className="text-muted-foreground h-7 flex-1 gap-1.5 truncate border-0 px-2 text-xs shadow-none"
          />
          <SelectInput
            value={convId}
            onChange={switchConv}
            options={[
              { value: '', label: t('assistant.newSession') },
              /* Only sessions owned by the flow page are listed (no cross-talk, none from the chat page); the current one not in the list (a resumed chat from the home-page AI) is added as an item so it can be switched back to */
              ...chats
                .filter((c) => c.page === 'workflow' || c.id === convId)
                .map((c) => ({ value: c.id, label: titleTr.get(c.title) ?? c.title })),
            ]}
            disabled={streaming}
            className="text-muted-foreground h-7 flex-1 gap-1.5 truncate border-0 px-2 text-xs shadow-none"
          />
        </div>

        <AiChatPanel
          messages={messages}
          describe={(a) => describeAction(a, nodes, t)}
          draft={draft}
          onDraftChange={setDraft}
          onSend={sendNow}
          onStop={streaming ? stop : undefined}
          onAction={handleAction}
          confirmBeforeApply={confirmBeforeApply}
          suggestions={
            running
              ? [t('wf.sugPause'), t('wf.sugSlow'), t('wf.sugOom')]
              : [t('wf.sugRun'), t('wf.sugWhatGraph'), t('wf.sugAdvZero')]
          }
          placeholder={t('wf.flowPlaceholder')}
        />

        {/* Approval a pending engine turn waits on (flow_control etc.): the engine resumes the turn once decided */}
        {approvals.map((a) => (
          <EngineApprovalCard
            key={a.id}
            approval={a}
            checked={engineAlways[a.id] === true}
            onCheck={(v) => setEngineAlways((prev) => ({ ...prev, [a.id]: v }))}
            onResolve={resolveEngineApproval}
          />
        ))}
      </SheetContent>
    </Sheet>
  );
}
