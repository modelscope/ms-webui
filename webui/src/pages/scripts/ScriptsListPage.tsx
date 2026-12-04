// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { listScripts, renameScript, setScriptSaved, stopScript, type ScriptTaskInfo } from '@/api/scripts';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { renameRecent } from '@/store/recent';
import { useT } from '@/i18n';

/** Backend script status -> list page task status; stopped is also terminal */
function toTaskItem(t: ScriptTaskInfo): TaskItem {
  const status = mapTaskStatus(t.status);
  /* Main row naming (user semantics): research-produced = research name . script name; user imported + named = user name . script name; unnamed = bare script name. The secondary row (model slot) is always the full workspace path for an at-a-glance directory structure; search covers both sources. */
  const fileName = t.script.split('/').pop() || t.script;
  const named = t.name ?? t.researchName;
  return {
    id: t.id,
    type: 'scripts',
    label: named ? `${named} · ${fileName}` : fileName,
    /* User-given name (returned by the server; prefill for the rename dialog, without the derived ' . filename' suffix) */
    name: t.name,
    /* Title translation exemption: named as an explicit user name (t.name) is never translated; named as a research name depends on its source (researchNameBy) - AI-chosen is translated, user-edited is not */
    nameTr: t.name ? false : t.researchNameBy !== 'user',
    status,
    createdAt: t.startedAt,
    runner: 'local',
    model: t.script,
  };
}

/** Script task list: background scripts (preprocessing/data analysis) started by the home-page agent's run_script, polled every 2s. The new page handles rerunning an existing script with different args (writing new scripts is done with the agent in chat). */
export function ScriptsListPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the Bot button in the page header */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();
  /* Raw task table: rerun needs script/args from here (TaskListPage callbacks only pass the id) */
  const [raw, setRaw] = useState<ScriptTaskInfo[]>([]);
  const trCtx = useTrCtx();
  /* Display-layer translation of main row names (research name/user name . script name): the whole label is translated keyed by the original (the protocol preserves file names/arguments), so search/prefill/confirm dialogs follow the UI language */
  const nameTr = useTrMap(tasks.filter((x) => x.nameTr !== false).map((x) => x.label), trCtx);

  const refresh = useCallback(async () => {
    try {
      const list = await listScripts();
      /* Sidebar script list = saves checked by the user (running tasks can be checked too and stay after finishing); unsaved tasks are only visible in the research detail script panel (where the save checkbox lives). */
      const visible = list.filter((x) => x.saved === true);
      setRaw(visible);
      setTasks(visible.map(toTaskItem));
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
        module={MODULES.scripts}
        tasks={tasks.map((x) => ({ ...x, labelTr: nameTr.get(x.label) }))}
        onAssistant={() => setAssistantOpen(true)}
        options={{
          sourceLabel: t('sc.script'),
          createText: t('sc.newScript'),
          emptyText: t('sc.emptySaved'),
          rerunLabel: t('sc.run'),
          onRefresh: refresh,
          /* Rerun now opens the new page prefilled with the original task args (?from= chain): args can be edited before starting instead of launching directly */
          onRerun: async (id) => {
            navigate(`/scripts/new?from=${encodeURIComponent(id)}`);
          },
          onRename: async (id, name) => {
            await renameScript(id, name);
            /* The sidebar 'Recent' list stores the label snapshot taken at start; keep it in sync after renames */
            renameRecent(`scripts:${id}`, name);
            await refresh();
          },
          onStop: async (id) => {
            await stopScript(id);
            await new Promise((r) => setTimeout(r, 1000));
            await refresh();
          },
          /* Delete = unsave: the task disappears from the list, records and logs stay on disk (research-linked ones can be re-checked in the research panel); the server syncs all three places (memory/history/meta) so it does not revive after a restart */
          onDelete: async (id) => {
            await setScriptSaved(id, false);
            await refresh();
          },
          deleteDesc: t('sc.removeSavedDesc'),
        }}
      />
      <PageAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        module={MODULES.scripts.key}
        toolNames={['task:script']}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
      />
    </>
  );
}
