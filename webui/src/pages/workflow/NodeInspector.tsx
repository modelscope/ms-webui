// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useState } from 'react';
import { Loader2, Play, RotateCw, X } from 'lucide-react';
import { cn } from 'cn';
import { Hint } from '@/components/Hint';
import { AiChatPanel } from '@/components/AiChatPanel';
import { EngineApprovalCard } from '@/components/EngineApprovalCard';
import { SegmentedControl } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { GraphEdge, GraphFrame, GraphNode } from './nodeTypes';
import { NODE_TYPES, nodeDefOf, nodeDisplayName, nodeLabel } from './nodeTypes';
import { OutputPreview, OutputPreviewDialog } from './OutputPreview';
import { ModelStructurePanel } from './ModelStructurePanel';

import type { AiAction, FlowMessage } from './aiAssist';
import { describeAction, nodeIntro, paramsOf, useFlowAiChat } from './aiAssist';
import { useT } from '@/i18n';
import type { MessageKey } from '@/i18n';

export type InspectorTab = 'params' | 'structure' | 'output' | 'ai';
type Tab = InspectorTab;

/** Run-state labels and colors. Uses the Tailwind amber/emerald/red palette rather than theme colors: these are generic 'how did it run' signals, independent of branding. */
const STATUS: Record<GraphNode['status'], { text: MessageKey; tone: string }> = {
  idle: { text: 'wf.stIdle', tone: 'text-muted-foreground' },
  running: { text: 'task.running', tone: 'text-amber-500' },
  done: { text: 'task.done', tone: 'text-emerald-500' },
  failed: { text: 'task.failed', tone: 'text-red-500' },
};

/** Node inspector panel, hosting both viewing outputs and asking AI. Tab order is intentional: params -> outputs -> AI, matching 'what I set -> what it produced -> help me look'. The AI session is owned by this panel and resets when switching nodes, since the previous node's context would only mislead. */
export function NodeInspector({
  node,
  nodes,
  edges,
  frames,
  presetLabel,
  running,
  submitting = false,
  confirmBeforeApply,
  tab,
  sessionId,
  onClose,
  onRun,
  onParamChange,
  onAction,
  onTabChange,
  onRename,
  baseConv,
  model,
  apiKey,
  remote = false,
  remoteModels = [],
}: {
  node: GraphNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Loop frame: enters AI context (same session as the graph assistant, so node-level prompts can also propose loop entry) */
  frames?: GraphFrame[];
  presetLabel: string;
  running: boolean;
  /** This node's submit is still waiting for a session receipt (cold start / graph update): button spins and is disabled, same feedback as the run entry on the canvas node */
  submitting?: boolean;
  confirmBeforeApply: boolean;
  /** Which tab is open. Held by the parent rather than stored here and synced from a prop — two copies would make 'click ask-AI on the node but the panel stays on params' possible. */
  tab: Tab;
  /** Resident session id: the output page's preview (lane paging + copy) targets this session; empty = no session yet */
  sessionId?: string;
  onClose: () => void;
  onRun: (nodeId: string) => void;
  /** Update a param by index rather than name — traj_filter has two drop_if params with the same name, and a name-based update would change both. */
  onParamChange: (nodeId: string, index: number, value: string) => void;
  /** Reports an applied AI proposal. The panel does not modify the graph itself */
  onAction: (a: AiAction) => void;
  onTabChange: (t: Tab) => void;
  /** Rename the custom component. Empty string = clear, falling back to the default type name */
  onRename: (nodeId: string, name: string) => void;
  /** Session anchor (wf-<flowId>): same session and column as the graph assistant, so node-level and graph-level context interoperate */
  baseConv: string;
  /** Current model id ('' = no model available, send falls back to the offline script); shared column with the graph assistant */
  model: string;
  /** Session token for the MS default model (submitted per turn for auth); not passed for models.json entries */
  apiKey?: string;
  /** The graph runs on a remote resource: model nodes train LoRA only (train_type=full is rejected at run) */
  remote?: boolean;
  /** Models the remote server can train: suggestions of the model node's id field */
  remoteModels?: string[];
}) {
  const def = nodeDefOf(node) ?? NODE_TYPES[node.type];
  const { t } = useT();

  const active: Tab = tab === 'structure' && node.type !== 'model' ? 'params' : tab;

  const [draft, setDraft] = useState('');
  /* Large output preview window: same component as the inline version, just a bigger stage */
  const [previewOpen, setPreviewOpen] = useState(false);

  /* Engine-backed session (same hook and column as the graph drawer): turns are executed by the server engine, node context is named via ctx().node. The panel owns the message state and resets it on node switch. */
  const { messages, setMessages, streaming, send, stop, approvals, engineAlways, setEngineAlways, resolveEngineApproval } =
    useFlowAiChat({
      baseConv,
      model,
      apiKey,
      ctx: () => ({ node, nodes, edges, frames, presetLabel, running }),
      t,
      onControl: () => undefined,
      confirmBeforeApply,
      onAction,
    });

  // Only reopen the session when node.id changes: dragging or switching tabs should not clear the conversation
  useEffect(() => {
    setMessages([nodeIntro(node, { node, nodes, edges, presetLabel, running }, t)]);
    setDraft('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const params = paramsOf(node);
  /* Grouped rendering: consecutive params with a group form a section with one heading. Groups are defined on the node type (main chain / knobs / observation); this only renders them. */
  const sections: { name: MessageKey | ''; items: { p: (typeof params)[number]; i: number }[] }[] = [];
  params.forEach((p, i) => {
    const name = p.group ?? '';
    if (sections.length === 0 || sections[sections.length - 1].name !== name) {
      sections.push({ name, items: [] });
    }
    sections[sections.length - 1].items.push({ p, i });
  });

  const sendNow = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void send(text);
  };

  const handleAction = (msgId: string, index: number, next: 'applied' | 'ignored') => {
    const msg = messages.find((m) => m.id === msgId);
    const action = msg?.actions?.[index];
    if (next === 'applied' && action) onAction(action);
    setMessages((ms) =>
      ms.map((m) =>
        m.id === msgId
          ? { ...m, states: m.states?.map((s, i) => (i === index ? next : s)) }
          : m,
      ),
    );
  };

  const tabs = [
    { label: t('wf.tabParams'), value: 'params' },
    ...(node.type === 'model' ? [{ label: t('wf.tabStructure'), value: 'structure' }] : []),
    { label: t('wf.tabOutput'), value: 'output' },
    { label: t('wf.tabAi'), value: 'ai' },
  ];

  const status = STATUS[node.status];

  return (
    <div className={cn(
      'bg-background border-border flex h-full flex-none flex-col border-s',
      active === 'structure' ? 'w-[560px] max-w-[65vw]' : 'w-87',
    )}>
      {/* Header: who the node is + its current status */}
      <div className="border-border/60 border-b px-3 pt-3 pb-2.5">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex size-5.5 flex-none items-center justify-center rounded-[7px] text-white [&>svg]:size-3.5"
            style={{ background: def.color }}
          >
            {def.icon}
          </span>
          <span className="text-foreground min-w-0 flex-1 truncate text-sm font-semibold">
            {nodeDisplayName(node, def, t)}
          </span>
          <Button variant="ghost" size="icon" className="size-7" onClick={onClose}>
            <X />
          </Button>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <span className={cn('inline-flex items-center gap-1.5 text-xs', status.tone)}>
            {/* bg-current: the dot takes the text color, so the status color is defined in one place */}
            <span className="size-1.5 rounded-full bg-current" />
            {t(status.text)}
          </span>
          {/* Every node can run on its own. Running a declarative node (model, optimizer) means 'prepare it': load weights and settle the effective config, which also has output to show. */}
          <Hint
            title={
              def.runnable
                ? undefined
                : t('wf.declaredRunHint')
            }
          >
            <Button
              size="sm"
              variant={node.status === 'done' ? 'outline' : 'default'}
              className="ms-auto h-7 text-xs"
              disabled={node.status === 'running' || submitting}
              onClick={() => onRun(node.id)}
            >
              {node.status === 'running' || submitting ? (
                <Loader2 className="animate-spin" />
              ) : node.status === 'idle' ? (
                <Play />
              ) : (
                <RotateCw />
              )}
              {node.status === 'running' || submitting ? t('task.running') : node.status === 'idle' ? t('wf.runBtn') : t('wf.rerunBtn')}
            </Button>
          </Hint>
        </div>
      </div>

      <div className="px-3 pt-2.5">
        <SegmentedControl block value={active} onChange={(v) => onTabChange(v as Tab)} options={tabs} />
      </div>

      {active === 'params' && (
        <div className="min-h-0 flex-1 overflow-auto px-3 pt-3 pb-4">
          {/* Custom component name: must be editable even for parameterless declarative nodes, hence before the two branches */}
          <label className="mb-3.5 block">
            <span className="text-muted-foreground mb-1 block text-xs">{t('wf.nodeName')}</span>
            <Input
              className="h-8"
              value={node.name ?? ''}
              placeholder={nodeLabel(def, t)}
              onChange={(e) => onRename(node.id, e.target.value)}
            />
            <span className="text-muted-foreground/70 mt-1 block text-[11px]">{t('wf.nodeNameHint')}</span>
          </label>
          {params.length === 0 ? (
            <EmptyHint>{t('wf.noParams')}</EmptyHint>
          ) : (
            <div className="flex flex-col gap-3.5">
              {sections.map((s, si) => (
                <div key={si} className="flex flex-col gap-2.5">
                  {s.name && (
                    <div className="text-muted-foreground/80 border-b border-b-border/60 pb-1 text-[11px] font-medium tracking-wide">
                      {t(s.name)}
                    </div>
                  )}
                  {s.items.map(({ p, i }) => (
                    <label key={`${p.label}-${i}`} className="block">
                      <span className="text-muted-foreground mb-1 block text-xs">{p.label}</span>
                      {p.ptype === 'dict' || p.ptype === 'list' ? (
                        /* JSON params (encoding config, generation config, etc.) get a multi-line editor: editing JSON in a single-line input is hostile, and system customization goes here too */
                        <Textarea
                          className="min-h-[64px] resize-y font-mono text-[11.5px]"
                          value={p.value}
                          onChange={(e) => onParamChange(node.id, i, e.target.value)}
                        />
                      ) : p.options?.length ? (
                        /* Params with a registry enum (data format, loss kind, estimator, ...) get a dropdown: typing literals is error-prone and hides the valid values */
                        <Select
                          value={p.value}
                          onValueChange={(v) => onParamChange(node.id, i, v)}
                        >
                          <SelectTrigger className="h-8 w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(remote && node.type === 'model' && p.label === 'train_type'
                              ? p.options.filter((o) => o !== 'full')
                              : p.options).map((o) => (
                              <SelectItem key={o} value={o}>
                                {o}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          className="h-8"
                          /* Remote model node: the server's trainable models as native suggestions; free input stays */
                          {...(remote && node.type === 'model' && p.label === 'model' && remoteModels.length
                            ? { list: 'wf-remote-models' }
                            : {})}
                          value={p.value}
                          onChange={(e) => onParamChange(node.id, i, e.target.value)}
                        />
                      )}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
          {def.hint && (
            <div className="bg-secondary text-muted-foreground mt-3.5 rounded-[10px] px-3 py-2.5 text-xs leading-[19px]">
              {t(def.hint)}
            </div>
          )}
          {/* Suggestion list for the remote model node's id field (referenced by the Input's list attr) */}
          {remote && node.type === 'model' && remoteModels.length > 0 && (
            <datalist id="wf-remote-models">
              {remoteModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          )}
        </div>
      )}

      {active === 'structure' && <ModelStructurePanel node={node} />}

      {active === 'output' && (
        <div className="flex min-h-0 flex-1 flex-col px-3 pt-3 pb-4">
          {node.status === 'running' && (
            <div className="text-muted-foreground flex items-center justify-center gap-1.5 py-5 text-xs">
              <Loader2 className="size-3.5 animate-spin" /> {t('wf.runningOutput')}
            </div>
          )}
          {/* The source of truth for output is the session preview channel, not the node light: after a session is restored (refresh/re-enter), nodesDone only contains the latest run's nodes and the other lights go back to idle, so gating on the light would block perfectly materializable outputs in a restored session as 'never run'. Let idle (including failed) through and let preview answer: nodes that never ran or produced nothing make preview error, and the panel shows the error as is. */}
          {node.status !== 'running' && !sessionId && (
            <EmptyHint>{t('wf.noOutputHint')}</EmptyHint>
          )}
          {node.status !== 'running' && sessionId && (
            <OutputPreview
              sessionId={sessionId}
              nodeId={node.id}
              node={node}
              onPopup={() => setPreviewOpen(true)}
            />
          )}
        </div>
      )}

      {active === 'ai' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <AiChatPanel
            messages={messages}
            describe={(a) => describeAction(a, nodes, t)}
            draft={draft}
            onDraftChange={setDraft}
            onSend={sendNow}
            onStop={streaming ? stop : undefined}
            onAction={handleAction}
            confirmBeforeApply={confirmBeforeApply}
            accent={def.color}
            suggestions={suggestionsFor(node.type).map((s) => t(s))}
            placeholder={t('wf.aiPlaceholder', { label: nodeDisplayName(node, def, t) })}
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
        </div>
      )}
      {sessionId && (
        <OutputPreviewDialog
          sessionId={sessionId}
          nodeId={node.id}
          node={node}
          nodeLabel={nodeDisplayName(node, def, t)}
          open={previewOpen}
          onOpenChange={setPreviewOpen}
        />
      )}
    </div>
  );
}

/** Empty state is one line of text: 'not yet' does not deserve an illustration */
function EmptyHint({ children }: { children: React.ReactNode }) {
  return <div className="text-muted-foreground py-6 text-center text-xs">{children}</div>;
}

/** A few decent follow-up prompts per node type; when the user has no question, these buttons are the entry point */
function suggestionsFor(type: string): MessageKey[] {
  if (type === 'train_step') return ['wf.sugOom', 'wf.sugSlow', 'wf.sugLr'];
  if (type === 'streaming_driver') return ['wf.sugStaleness', 'wf.sugRewardWire', 'wf.sugBatchFill'];
  if (type === 'advantage') return ['wf.sugGae', 'wf.sugQuad', 'wf.sugTeacherWire'];
  if (type === 'select') return ['wf.sugSelect', 'wf.sugSurvivors'];
  if (type === 'rollout' || type === 'generate') return ['wf.sugSlow', 'wf.sugTurns'];
  return ['wf.sugWhatIs', 'wf.sugHowToTune'];
}
