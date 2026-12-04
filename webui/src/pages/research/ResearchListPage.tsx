// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import type { TaskItem } from '@/mock/types';
import { listResearch, updateResearch, stopResearch, deleteResearch, type ResearchSummary } from '@/api/research';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { useT } from '@/i18n';

/** Research session -> list page task shape. The research state machine has no FAILED state: train/eval failures are reported as events for the main model to decide (resume or stop), and the session stays active awaiting that decision; escalated / stopped / done are all concluded terminal states mapped to DONE. */
export function researchTaskItem(s: ResearchSummary): TaskItem {
  const active =
    s.status === 'preparing' || s.status === 'training' || s.status === 'evaluating' || s.status === 'deciding';
  /* The pending-wakeup check shares its stall threshold with watchResearchStall (30 minutes): non-terminal with no in-flight task (stallSince present) for over 30 minutes = a quiet period where only the sentinel wakes it periodically, shown separately from actually running - sessions stalled for days no longer masquerade as running. */
  const stalled = active && !!s.stallSince && Date.now() - s.stallSince >= 30 * 60_000;
  return {
    id: s.id,
    type: 'research',
    /* List title uses the short name (chosen by AI in create_research); legacy sessions fall back to goal */
    label: s.name || s.goal,
    /* User-given name: prefill for the rename dialog (legacy sessions without name prefill the label and keep the chosen short name) */
    name: s.name,
    /* Title translation exemption: AI-chosen short names (including unmarked legacy data) are translated; user-renamed ones are not */
    nameTr: s.nameBy !== 'user',
    status: stalled ? 'IDLE' : active ? 'RUNNING' : 'DONE',
    createdAt: s.createdAt,
    runner: 'local',
    model: s.baseModel,
  };
}

/** Research session list. No create button - sessions are created by the conversation agent via create_research after an interview; the page's job is visibility (status and iteration progress), stop and delete. */
export function ResearchListPage() {
  const { t } = useT();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const trCtx = useTrCtx();
  /* Display-layer translation of list titles (AI-chosen short name, or goal for legacy sessions): fill labelTr keyed by the original, so search/rename prefill/confirm dialogs follow the UI language */
  const nameTr = useTrMap(tasks.filter((x) => x.nameTr !== false).map((x) => x.label), trCtx);

  const refresh = useCallback(async () => {
    try {
      setTasks((await listResearch()).map(researchTaskItem));
    } catch {
      /* Keep the previous list while the backend is unreachable */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <TaskListPage
      module={MODULES.research}
      tasks={tasks.map((x) => ({ ...x, labelTr: nameTr.get(x.label) }))}
      options={{
        sourceLabel: t('rs.sourceModel'),
        onRefresh: refresh,
        onRename: async (id, name) => {
          /* The research short name is persisted; the script list's 'research name . script name' follows automatically via live GET lookups */
          await updateResearch(id, { name });
          await refresh();
        },
        onStop: stopResearch,
        stopDesc: t('rs.stopDesc'),
        onDelete: deleteResearch,
        deleteDesc: t('rs.deleteDesc'),
      }}
    />
  );
}
