// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { RotateCw } from 'lucide-react';
import { ActionButton, TaskDetailShell, MetaCell } from '@/components/TaskDetailShell';
import { LogViewer } from '@/components/LogViewer';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { getScriptLog, listScripts, renameScript, stopScript, type ScriptTaskInfo } from '@/api/scripts';
import { renameRecent } from '@/store/recent';
import { useT } from '@/i18n';
import { toast } from 'sonner';

/** Backend script status -> detail page task status */
function toTaskItem(t: ScriptTaskInfo): TaskItem {
  const status = mapTaskStatus(t.status);
  return {
    id: t.id,
    type: 'scripts',
    label: t.name ?? t.script,
    status,
    createdAt: t.startedAt,
    runner: 'local',
    model: t.script,
    /* Creation command: same shape the runner spawns (workspace root + interpreter read live + -u unbuffered), so pasting into a terminal runs the same script. args containing spaces are quoted individually. */
    createCommand: [
      `$ python -u ${t.script}`,
      ...t.args.map((a) => (/\s/.test(a) ? `    "${a}"` : `    ${a}`)),
    ].join(' \\\n'),
  };
}

/** Script task detail: only a Logs tab (script artifacts land in the workspace and are handled further by the conversation agent). */
export function ScriptsDetailPage() {
  const { t } = useT();
  const { id } = useParams();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* Raw task table: rerun needs script/args */
  const [raw, setRaw] = useState<ScriptTaskInfo[]>([]);
  const [log, setLog] = useState<string[]>([]);
  /* Page AI assistant: task management tools (list/stop/rename), opened from the Bot button in the page header */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();

  const refresh = useCallback(async () => {
    try {
      const list = await listScripts();
      setRaw(list);
      setTasks(list.map(toTaskItem));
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
        const lines = await getScriptLog(id);
        if (alive) setLog(lines);
      } catch {
        /* keep last frame */
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id]);

  const tabs = [{ key: 'log', label: t('task.logs'), content: <LogViewer lines={log} /> }];
  const current = raw.find((x) => x.id === id);

  return (
    <>
      <TaskDetailShell
        module={MODULES.scripts}
        tasks={tasks}
        tabs={tabs}
        activeTab="log"
        onAssistant={() => setAssistantOpen(true)}
        /* Rerun: open the new page prefilled with this task's script/args, edit the args and start again */
        actions={
          current ? (
            <ActionButton
              icon={<RotateCw />}
              tooltip={t('sc.rerunTip')}
              onClick={() => navigate(`/scripts/new?from=${encodeURIComponent(current.id)}`)}
            >
              {t('sc.rerun')}
            </ActionButton>
          ) : undefined
        }
        extraMeta={<MetaCell label={t('sc.workspace')} value="~/.trainbench/workspace" />}
        onRefresh={refresh}
        onRename={
          id
            ? async (_id, name) => {
                await renameScript(_id, name);
                /* The sidebar 'Recent' list stores the label snapshot taken at start; keep it in sync after renames */
                renameRecent(`scripts:${_id}`, name);
                await refresh();
              }
            : undefined
        }
        onStop={
          id
            ? async () => {
                await stopScript(id);
                await new Promise((r) => setTimeout(r, 1000));
                await refresh();
              }
            : undefined
        }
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
