// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { listEvals, renameEval, stopEval, type EvalTaskInfo } from '@/api/eval';
import { useT, type MessageKey } from '@/i18n';

/** Backend evaluation status -> list page task status; starting also counts as running (launch chain in progress); t is passed by the caller */
function toTaskItem(task: EvalTaskInfo, t: (key: MessageKey, vars?: Record<string, string | number>) => string): TaskItem {
  const status = mapTaskStatus(task.status);
  return {
    id: task.id,
    type: 'eval',
    label: task.name ?? `${task.modelId} · ${task.items.map((it) => (it.limit ? `${it.dataset}(${it.limit})` : it.dataset)).join(' + ')}`,
    status,
    createdAt: task.startedAt,
    runner: 'local',
    model: task.modelId,
  };
}

/** Evaluation list: real tasks (run serially per dataset by the vite task runner), polled every 2s */
export function EvalListPage() {
  const { t } = useT();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the header Bot button */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();

  const refresh = useCallback(async () => {
    try {
      setTasks((await listEvals()).map((x) => toTaskItem(x, t)));
    } catch {
      /* Keep the previous list while the backend is unreachable */
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <>
      <TaskListPage
        module={MODULES.eval}
        tasks={tasks}
        onAssistant={() => setAssistantOpen(true)}
        options={{
          createText: t('ev.newEval'),
          sourceLabel: t('ev.modelUnderTest'),
          showProgress: true,
          onRefresh: refresh,
          onRename: async (id, name) => {
            await renameEval(id, name);
            await refresh();
          },
          onStop: async (id) => {
            await stopEval(id);
            await new Promise((r) => setTimeout(r, 1500));
            await refresh();
          },
        }}
      />
      <PageAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        module={MODULES.eval.key}
        toolNames={['task:eval']}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
      />
    </>
  );
}
