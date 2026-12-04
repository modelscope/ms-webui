// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MetaCell, TaskDetailShell } from '@/components/TaskDetailShell';
import { MODULES } from '@/theme/modules';
import type { TaskItem } from '@/mock/types';
import { getResearch, listResearch, updateResearch, stopResearch, type ResearchSession } from '@/api/research';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { EVAL_MODE_LABELS, EventLogPanel, IterationsPanel, ScorePanel, ScriptsPanel } from './panels';
import { useT } from '@/i18n';
import { researchTaskItem } from './ResearchListPage';

/** Research session detail: four tabs - research records, event stream, metrics, script list; eval plan and budget go in the meta bar. Session progress is driven by the conversation side (main model) and the server watcher; this page is the visible record - users read lineage and conclusions here, and stop only unlinks. */
export function ResearchDetailPage({ tab }: { tab: 'iterations' | 'events' | 'scores' | 'scripts' }) {
  const { t } = useT();
  const { id } = useParams();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [session, setSession] = useState<ResearchSession | null>(null);
  /* Data-plane translation context (panel data/title/goal): research pages have no model selector, so the shared hook supplies the global AI model memory; stays empty (original text shown) when the list is unreachable. All hooks stay above the early return below. */
  const trCtx = useTrCtx();
  /* Display-layer translation of the full research goal: same batch protocol and site-wide cache as panel data; original kept when trCtx is empty */
  const goalTr = useTrMap(session?.goal ? [session.goal] : [], trCtx);
  /* Display-layer translation of list/page-header titles (AI-chosen short name, or goal for legacy sessions): fill labelTr keyed by the original, so search/prefill/confirm dialogs follow the UI language */
  const nameTr = useTrMap(tasks.filter((x) => x.nameTr !== false).map((x) => x.label), trCtx);

  const refresh = useCallback(async () => {
    try {
      setTasks((await listResearch()).map(researchTaskItem));
    } catch {
      /* keep last frame */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const pull = async () => {
      try {
        const s = await getResearch(id);
        if (alive) setSession(s);
      } catch {
        /* Session missing or backend unreachable: keep the previous frame (the list side provides the 'not found' fallback) */
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id]);

  /* Title translation injection (labelTr): consumed by the Shell's title rendering; falls back to the raw label when untranslated */
  const viewTasks = tasks.map((x) => ({ ...x, labelTr: nameTr.get(x.label) }));

  if (!id) return null;
  if (!session) {
    return (
      <TaskDetailShell module={MODULES.research} tasks={viewTasks} tabs={[]} activeTab={tab} onRefresh={refresh} />
    );
  }

  const tabs = [
    { key: 'iterations', label: t('rs.iterationsTab'), content: <IterationsPanel s={session} trCtx={trCtx} /> },
    { key: 'events', label: t('rs.eventsTab'), content: <EventLogPanel s={session} trCtx={trCtx} /> },
    { key: 'scores', label: t('rs.scoresTab'), content: <ScorePanel s={session} /> },
    { key: 'scripts', label: t('rs.scriptsTab'), content: <ScriptsPanel s={session} trCtx={trCtx} /> },
  ];

  return (
    <TaskDetailShell
      module={MODULES.research}
      tasks={viewTasks}
      tabs={tabs}
      activeTab={tab}
      onRefresh={refresh}
      onStop={
        /* Stop only appears in the active state (Shell button logic): unlinks the watcher, training continues */
        async () => {
          await stopResearch(id);
          await new Promise((r) => setTimeout(r, 1000));
          await refresh();
        }
      }
      stopTooltip={t('rs.stopTooltip')}
      onRename={
        /* The short name can also be changed on the detail page; the linked script list follows via live GET /api/scripts lookups */
        async (_id, name) => {
          await updateResearch(id, { name });
          await new Promise((r) => setTimeout(r, 1000));
          await refresh();
        }
      }
      extraMeta={
        <>
          {/* Full research goal (wrapping block of its own; the list only shows a short name, expanded here) */}
          <div className="min-w-0 basis-full">
            <div className="text-muted-foreground mb-1 text-xs">{t('rs.goal')}</div>
            <div className="text-foreground text-[13.5px] leading-5 whitespace-pre-wrap break-words">
              {goalTr.get(session.goal) ?? session.goal}
            </div>
          </div>
          <MetaCell
            label={t('rs.evalPlan')}
            value={`${t(EVAL_MODE_LABELS[session.evalPlan.mode])} · ${session.evalPlan.metric.dataset} → ${
              session.evalPlan.metric.metricName
            }${session.evalPlan.metric.limit ? t('chat.evalLimit', { n: session.evalPlan.metric.limit }) : ''}`}
          />
          <MetaCell
            label={t('rs.threshold')}
            value={`${session.evalPlan.threshold}（${session.evalPlan.direction === 'higher' ? t('chat.higherBetter') : t('chat.lowerBetter')}）`}
          />
          <MetaCell label={t('rs.mainModel')} value={session.modelId} />
          <MetaCell label={t('rs.boundConv')} value={<span className="font-mono text-[12.5px]">{session.convId}</span>} />
        </>
      }
    />
  );
}
