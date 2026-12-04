// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { listTrains, renameTrain, stopTrain, trainTaskLabel, type TrainTaskInfo } from '@/api/train';
import { useT } from '@/i18n';

/** Backend train status -> list page task status */
function toTaskItem(t: TrainTaskInfo): TaskItem {
  const status = mapTaskStatus(t.status);
  /* Remote shape (mode=remote) shows the server address: where this training run actually executes */
  const serverUrl =
    t.params.mode === 'remote' && t.params.server_base_url ? String(t.params.server_base_url) : undefined;
  return {
    id: t.id,
    type: 'train',
    label: trainTaskLabel(t),
    status,
    createdAt: t.startedAt,
    runner: 'local',
    model: t.model,
    ...(serverUrl ? { serverUrl } : {}),
    /* Progress comes from tqdm frames parsed out of the log; without them totalSteps is empty and the list only shows status */
    ...(t.step !== undefined && t.totalSteps ? { step: t.step, totalSteps: t.totalSteps } : {}),
  };
}

/** Train list: real tasks (swift sft child processes held by the vite task runner), polled every 2s. */
export function TrainListPage() {
  const { t } = useT();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the Bot button in the page header */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();

  const refresh = useCallback(async () => {
    try {
      setTasks((await listTrains()).map(toTaskItem));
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
    <>
      <TaskListPage
        module={MODULES.train}
        tasks={tasks}
        onAssistant={() => setAssistantOpen(true)}
        options={{
          createText: t('tn.newTrain'),
          sourceLabel: t('tdl.sourceModel'),
          showProgress: true,
          showCompare: true,
          showMetrics: true,
          onRefresh: refresh,
          onRename: async (id, name) => {
            await renameTrain(id, name);
            await refresh();
          },
          onStop: async (id) => {
            await stopTrain(id);
            await refresh();
          },
        }}
      />
      <PageAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        module={MODULES.train.key}
        toolNames={['task:train']}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
      />
    </>
  );
}
