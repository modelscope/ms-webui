// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { TaskDetailShell, MetaCell, Panel, StatCell } from '@/components/TaskDetailShell';
import { LogViewer } from '@/components/LogViewer';
import { LineChart } from '@/components/charts/LineChart';
import { contentHeight } from '@/layout/metrics';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { logo } from '@/theme/theme';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import {
  getTrainLog, listTrainCheckpoints, listTrains, renameTrain, startTrain, stopTrain,
  trainCreateCommand, trainTaskLabel,
  type TrainTaskInfo,
} from '@/api/train';
import { useT } from '@/i18n';

/** Backend train status -> detail page task status */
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
    /* Creation command: args are the complete spawn arguments assembled by the backend at creation (spawn and display share the source); CLI shape replaces the leading -m swift.dev.cli.<taskType> with a user-readable command; code shape is `python <file>`. See trainCreateCommand for assembly. */
    createCommand: trainCreateCommand(t),
    ...(t.step !== undefined && t.totalSteps ? { step: t.step, totalSteps: t.totalSteps } : {}),
  };
}

/** Train detail. Two tabs: metrics / logs. Curves and progress come from the task runner's live parsing of the training log (tqdm frames -> step/totalSteps, logging lines -> loss/lr/gradNorm); the Logs tab polls the task runner's log buffer. */
export function TrainDetailPage({ tab }: { tab: 'metrics' | 'log' }) {
  const { t } = useT();
  const { id } = useParams();
  const navigate = useNavigate();
  /* Page AI assistant: task management tools (list/stop/delete/rename), opened from the Bot button in the page header */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();
  const [infos, setInfos] = useState<TrainTaskInfo[]>([]);
  const [log, setLog] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    try {
      setInfos(await listTrains());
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
    if (tab !== 'log' || !id) return;
    let alive = true;
    const pull = async () => {
      try {
        const lines = await getTrainLog(id);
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

  const info = infos.find((x) => x.id === id);
  const task = info ? toTaskItem(info) : undefined;
  const metrics = info?.metrics ?? [];
  const last = metrics.at(-1);

  /* One-click resume: takes the latest checkpoint and starts a new task with the original args + resume_from_checkpoint (parentTaskId links lineage back to the original). Not offered for code-mode tasks, which have no structured args to reuse. */
  const resumeFromCheckpoint = useCallback(
    async (taskId: string) => {
      const { resumeFrom } = await listTrainCheckpoints(taskId);
      if (!resumeFrom) {
        toast.error(t('tdl.resumeNoCheckpoint'));
        return;
      }
      const source = infos.find((x) => x.id === taskId);
      if (!source || source.taskType === 'code') {
        toast.error(t('tdl.resumeCodeUnsupported'));
        return;
      }
      const newId = await startTrain({
        model: source.model,
        datasets: source.datasets,
        taskType: source.taskType,
        ...(source.valDatasets?.length ? { valDatasets: source.valDatasets } : {}),
        tuner: source.tuner,
        ...(source.plugins.length ? { plugins: source.plugins } : {}),
        ...(source.gpus?.length ? { gpus: source.gpus } : {}),
        ...(source.gpuCount ? { gpuCount: source.gpuCount } : {}),
        params: { ...source.params, resume_from_checkpoint: resumeFrom },
        ...(source.watchMetrics?.length ? { watchMetrics: source.watchMetrics } : {}),
        ...(source.extraArgs ? { extraArgs: source.extraArgs } : {}),
        parentTaskId: taskId,
      });
      toast.success(t('tdl.resumeStarted'));
      navigate(`/train/${newId}/metrics`);
    },
    [infos, navigate, t],
  );

  const pct = info?.totalSteps ? Math.round(((info.step ?? 0) / info.totalSteps) * 100) : 0;

  /* Metric series extraction: fixed keys (loss/gradNorm/lr) and extra KVs are collected into a 'metric name -> point list' Map - any key=value in a log line is a candidate curve; no algorithm list is maintained. */
  const seriesOf = useMemo(() => {
    const out = new Map<string, Array<{ x: number; y: number }>>();
    for (const m of metrics) {
      for (const [key, v] of [
        ...(m.loss !== undefined ? [['loss', m.loss] as const] : []),
        ...(m.gradNorm !== undefined ? [['grad_norm', m.gradNorm] as const] : []),
        ...(m.lr !== undefined ? [['lr', m.lr] as const] : []),
        ...Object.entries(m.extra ?? {}).map(([k, v]) => [k, v] as const),
      ]) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const pts = out.get(key) ?? [];
        pts.push({ x: m.step, y: v });
        out.set(key, pts);
      }
    }
    return out;
  }, [metrics]);
  /* watchMetrics intersected with keys actually seen; without watchMetrics = all seen keys. Order: loss first, the rest in order of appearance */
  const chartKeys = useMemo(() => {
    const keys = [...seriesOf.keys()];
    const watch = info?.watchMetrics;
    const filtered = watch?.length ? keys.filter((k) => watch.includes(k)) : keys;
    return filtered.sort((a, b) => (a === 'loss' ? -1 : b === 'loss' ? 1 : 0));
  }, [seriesOf, info?.watchMetrics]);

  const metricsTab = (
    <>
      {/* Four metric tiles: soft-background squares, not Card-wrapped (lr now prints in the v5 console lines; honestly show - when absent). The landing for the list's 'metric curves' entry #metrics anchor is at the TaskDetailShell panel container level (id={tab.key}, shared by all modules), so no id is set here. */}
      <div className="mb-3.5 flex flex-wrap gap-3">
        <StatCell label={t('tdl.step')} value={info?.step ?? 0} suffix={`/ ${info?.totalSteps ?? 0}`} />
        <StatCell label={t('tdl.lastLoss')} value={last?.loss !== undefined ? last.loss.toFixed(4) : '—'} />
        <StatCell label={t('tf.lr')} value={last?.lr !== undefined ? last.lr.toExponential(2) : '—'} />
        <StatCell
          label="grad norm"
          value={last?.gradNorm !== undefined ? last.gradNorm.toFixed(3) : '—'}
        />
      </div>

      {/* Progress bar: a thin line, not the stock progress component; it only needs to be a line */}
      {info?.totalSteps ? (
        <div className="mb-5">
          <div className="text-muted-foreground mb-1.5 flex justify-between text-[12.5px]">
            <span>{t('tdl.progress')}</span>
            <span>{pct}%</span>
          </div>
          <div className="bg-border/60 h-1 overflow-hidden rounded-full">
            {/* Uses the logo's indigo rather than --primary: it is the same thing as the loss curve below */}
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{ width: `${pct}%`, background: logo.indigo }}
            />
          </div>
        </div>
      ) : null}

      {metrics.length > 1 ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(360px,1fr))] gap-3.5">
          {chartKeys.map((key) => (
            <Panel key={key} title={key}>
              <LineChart
                points={seriesOf.get(key) ?? []}
                color={key === 'loss' ? logo.indigo : logo.blue}
                yLabel={key}
              />
            </Panel>
          ))}
        </div>
      ) : (
        <Panel title={t('task.metrics')}>
          <div className="text-muted-foreground py-6 text-center text-[13px]">
            {info?.status === 'running'
              ? t('tdl.waitFirst')
              : t('tdl.noMetrics')}
          </div>
        </Panel>
      )}

      <div className="text-muted-foreground mt-3.5 text-[12.5px]">
        {t('tdl.chartNote')}
        {info?.watchMetrics?.length ? t('tdl.watchNote', { n: info.watchMetrics.length }) : t('tdl.showAll')}
      </div>
    </>
  );

  const tabs = [
    { key: 'metrics', label: t('tdl.metricsTab'), content: metricsTab },
    /* height is relaxed to the full screen (the default contentHeight(192) makes 'header + log' exactly fill one screen with no room to scroll, so the #log anchor cannot scroll into view); with the limit lifted the page header can scroll out of the viewport and scroll-mt keeps the tab bar in view. */
    { key: 'log', label: t('task.logs'), content: <LogViewer lines={log} height={contentHeight(0)} /> },
  ];

  return (
    <>
      <TaskDetailShell
        module={MODULES.train}
        tasks={task ? [task] : []}
        onAssistant={() => setAssistantOpen(true)}
        tabs={tabs}
        activeTab={tab}
        extraMeta={
          <>
            <MetaCell label={t('tdl.outputDir')} value={info?.outputDir ?? ''} />
            {info?.totalSteps ? (
              <MetaCell label={t('tdl.progressMeta')} value={`${info.step ?? 0} / ${info.totalSteps} step · ${pct}%`} />
            ) : null}
          </>
        }
        onRefresh={refresh}
        onRename={
          id
            ? async (_id, name) => {
                await renameTrain(_id, name);
                await refresh();
              }
            : undefined
        }
        onStop={
          id
            ? async () => {
                await stopTrain(id);
                await refresh();
              }
            : undefined
        }
        /* Resume: only passed for CLI-mode tasks that failed or were stopped (the shell shows the button when not RUNNING) */
        onResume={
          id && info && (info.status === 'failed' || info.status === 'stopped') && info.taskType !== 'code'
            ? resumeFromCheckpoint
            : undefined
        }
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
