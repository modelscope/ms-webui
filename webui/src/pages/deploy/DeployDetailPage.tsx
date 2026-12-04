// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { TaskDetailShell, ArtifactRow, MetaCell, Panel, ActionButton, StatCell } from '@/components/TaskDetailShell';
import { CodeBlock } from '@/components/CodeBlock';
import { LogViewer } from '@/components/LogViewer';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { getDeployLog, listDeploys, renameDeploy, stopDeploy, type DeployTaskInfo } from '@/api/deploy';
import { useT } from '@/i18n';

/** Backend deployment status -> detail page task status */
function toTaskItem(t: DeployTaskInfo): TaskItem {
  const status = mapTaskStatus(t.status);
  /* GPU count: number of selected cards in local mode, declared count in cluster mode; feeds --nproc_per_node */
  const nproc = t.gpus?.length ?? t.gpuCount ?? 0;
  return {
    id: t.id,
    type: 'deploy',
    label: t.name ?? t.servedName,
    status,
    createdAt: t.startedAt,
    runner: 'local',
    model: t.model,
    endpoint: `http://127.0.0.1:${t.port}/v1`,
    /* Creation command: matches the arguments actually spawned by the vite task runner (which runs python -m swift.dev.cli.deploy, equivalent to swift deploy, with env vars pinning the v5 route), so the user can paste it into a terminal to reproduce the same service. Local mode is prefixed with CUDA_VISIBLE_DEVICES; cluster mode only passes the card count (remote cards are assigned by the cluster scheduler). The card count feeds --nproc_per_node (Ray gives the sampler N cards; tensor parallelism is derived by the engine from the visible cards) */
    createCommand: [
      ...(t.gpus?.length ? [`CUDA_VISIBLE_DEVICES=${t.gpus.join(',')}`] : []),
      'USE_SWIFT_V5=1 swift deploy',
      ...[
        `--model ${t.model}`,
        `--infer_backend ${t.engine}`,
        `--served_model_name ${t.servedName}`,
        ...(t.adapters?.length ? [`--adapters ${t.adapters.join(' ')}`] : []),
        `--port ${t.port}`,
        ...(nproc > 1 ? [`--nproc_per_node ${nproc}`] : []),
        ...(t.plugins?.length ? [`--external_plugins ${t.plugins.join(' ')}`] : []),
        ...(t.extraArgs ? [t.extraArgs] : []),
      ].map((arg) => `    ${arg}`),
    ].join(' \\\n'),
  };
}

/** Deployment detail. The overview tab gives the service address and ready-to-use call examples (the most wanted output right after deployment); the log tab polls the task runner's log buffer */
export function DeployDetailPage({ tab }: { tab: 'overview' | 'log' }) {
  const { t } = useT();
  const { id } = useParams();
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the header Bot button */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [infos, setInfos] = useState<DeployTaskInfo[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const infos = await listDeploys();
      setTasks(infos.map(toTaskItem));
      setInfos(infos);
      setRunning(infos.some((x) => x.id === id && x.status === 'running'));
      const current = infos.find((x) => x.id === id);
      if (current?.status === 'failed' || current?.status === 'stopped') setRunning(false);
    } catch {
      /* keep last frame */
    }
  }, [id]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (tab !== 'log' || !id) return;
    let alive = true;
    const pull = async () => {
      try {
        const lines = await getDeployLog(id);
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
  }, [tab, id]);

  const task = tasks.find((x) => x.id === id);
  const info = infos.find((x) => x.id === id);
  const base = task?.endpoint ?? 'http://127.0.0.1:9000/v1';
  const modelName = task?.label ?? 'model';

  const curl = `curl ${base}/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${modelName}",
    "messages": [{"role": "user", "content": "${t('dp.hello')}"}]
  }'`;

  const python = `from openai import OpenAI

client = OpenAI(base_url="${base}", api_key="EMPTY")
resp = client.chat.completions.create(
    model="${modelName}",
    messages=[{"role": "user", "content": "${t('dp.hello')}"}],
)
print(resp.choices[0].message.content)`;

  const overviewTab = (
    <>
      <div className="mb-4 flex flex-wrap gap-3">
        <StatCell label={t('dp.serviceStatus')} value={running ? t('dp.online') : task?.status === 'FAILED' ? t('task.failed') : t('task.stopped')} />
        <StatCell label={t('dp.engineLabel')} value={info?.engine ?? '—'} />
        <StatCell
          label="GPU"
          value={info?.gpus?.join(', ') ?? (info?.gpuCount ? t('dp.clusterCards', { n: info.gpuCount }) : t('dp.allVisible'))}
        />
        <StatCell label={t('dp.port')} value={task ? String(base.split(':').pop()) : '—'} />
      </div>

      {/* auto-fit + minmax: the two example blocks sit side by side on wide screens and stack on narrow ones without breakpoints */}
      <div className="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(380px,1fr))]">
        <Panel title="curl">
          <CodeBlock code={curl} />
        </Panel>
        <Panel title={t('dp.pythonPanel')}>
          <CodeBlock code={python} />
        </Panel>
      </div>

      <div className="mt-3.5">
        <Panel title={t('dp.serverParams')}>
          <ArtifactRow
            done={running}
            title={t('dp.openapiRow')}
            desc={running ? `${base} · model = ${modelName}` : `${base}${t('dp.offlineSuffix')}`}
          />
          <ArtifactRow
            done={running}
            title={t('dp.registryRow')}
            desc={running ? t('dp.registered') : t('dp.unregistered')}
          />
        </Panel>
      </div>
    </>
  );

  const tabs = [
    { key: 'overview', label: t('dp.overviewTab'), content: overviewTab },
    { key: 'log', label: t('task.logs'), content: <LogViewer lines={log} /> },
  ];

  return (
    <>
      <TaskDetailShell
        module={MODULES.deploy}
        tasks={tasks}
        onAssistant={() => setAssistantOpen(true)}
        tabs={tabs}
        activeTab={tab}
        extraMeta={<MetaCell label={t('dp.protocol')} value={t('dp.protocolVal')} />}
        onRefresh={refresh}
        onRename={
          id
            ? async (_id, name) => {
                await renameDeploy(_id, name);
                await refresh();
              }
            : undefined
        }
        onStop={
          id
            ? async () => {
                await stopDeploy(id);
                toast.success(t('task.stopToast', { label: task?.label ?? id }));
                await new Promise((r) => setTimeout(r, 1500));
                await refresh();
              }
            : undefined
        }
        actions={
          running ? (
            <ActionButton
              icon={<MessageSquare />}
              tone="primary"
              tooltip={t('dp.tryTip')}
              onClick={() => {
                toast.info(t('dp.tryToast'));
                navigate('/chat');
              }}
            >
              {t('dp.tryBtn')}
            </ActionButton>
          ) : null
        }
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
