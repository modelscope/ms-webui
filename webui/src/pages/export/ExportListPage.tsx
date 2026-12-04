// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { listExports, renameExport, stopExport, type ExportTaskInfo } from '@/api/export';
import { useT, type MessageKey } from '@/i18n';

type TFn = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** Operation summary: enabled merge / quantize / push items joined in one line; t is supplied by the caller */
function opSummary(task: ExportTaskInfo, t: TFn): string {
  const ops = [
    ...(task.mergeLora ? [t('exp.mergeLora')] : []),
    ...(task.quantMethod ? [t('exp.opQuant', { method: task.quantMethod })] : []),
    ...(task.pushToHub ? [t('exp.pushHub')] : []),
  ];
  return ops.join(' + ');
}

/** Backend export status -> list page task status */
function toTaskItem(task: ExportTaskInfo, t: TFn): TaskItem {
  const status = mapTaskStatus(task.status);
  return {
    id: task.id,
    type: 'export',
    label: task.name ?? `${task.adapters ?? task.model} · ${opSummary(task, t)}`,
    status,
    createdAt: task.startedAt,
    runner: 'local',
    model: task.model,
  };
}

/** Export list: real tasks (swift export child processes held by the vite task runner), polled every 2s. */
export function ExportListPage() {
  const { t } = useT();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the Bot button in the page header */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();

  const refresh = useCallback(async () => {
    try {
      setTasks((await listExports()).map((x) => toTaskItem(x, t)));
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
        module={MODULES.export}
        tasks={tasks}
        onAssistant={() => setAssistantOpen(true)}
        options={{
          createText: t('exp.newExport'),
          sourceLabel: t('exp.sourceLabel'),
          onRefresh: refresh,
          onRename: async (id, name) => {
            await renameExport(id, name);
            await refresh();
          },
          onStop: async (id) => {
            await stopExport(id);
            await refresh();
          },
        }}
      />
      <PageAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        module={MODULES.export.key}
        toolNames={['task:export']}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
      />
    </>
  );
}
