// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { listDeploys, renameDeploy, stopDeploy, type DeployTaskInfo } from '@/api/deploy';
import { useT } from '@/i18n';

/** Backend deployment status -> list page task status; starting also counts as running */
function toTaskItem(t: DeployTaskInfo): TaskItem {
  const status = mapTaskStatus(t.status);
  return {
    id: t.id,
    type: 'deploy',
    label: t.name ?? t.servedName,
    status,
    createdAt: t.startedAt,
    runner: 'local',
    model: t.model,
    endpoint: `http://127.0.0.1:${t.port}/v1`,
  };
}

/** Deployment list: real tasks (attached child processes held by the vite task runner), polled every 2s */
export function DeployListPage() {
  const { t } = useT();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the header Bot button */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();

  const refresh = useCallback(async () => {
    try {
      setTasks((await listDeploys()).map(toTaskItem));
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
        module={MODULES.deploy}
        tasks={tasks}
        onAssistant={() => setAssistantOpen(true)}
        options={{
          createText: t('dp.newDeploy'),
          sourceLabel: t('tn.modelLabel'),
          showEndpoint: true,
          onRefresh: refresh,
          onRename: async (id, name) => {
            await renameDeploy(id, name);
            await refresh();
          },
          onStop: async (id) => {
            await stopDeploy(id);
            await new Promise((r) => setTimeout(r, 1500));
            await refresh();
          },
        }}
      />
      <PageAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        module={MODULES.deploy.key}
        toolNames={['task:deploy']}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
      />
    </>
  );
}
