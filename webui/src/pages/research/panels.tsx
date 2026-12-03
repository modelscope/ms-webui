import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Panel } from '@/components/TaskDetailShell';
import { StatusTag } from '@/components/StatusTag';
import { mapTaskStatus } from '@/mock/types';
import { Checkbox } from '@/components/ui/checkbox';
import { listScripts, setScriptSaved, type ScriptTaskInfo } from '@/api/scripts';
import { LineChart } from '@/components/charts/LineChart';
import { logo } from '@/theme/theme';
import { useT, type MessageKey } from '@/i18n';
import type { ResearchIteration, ResearchSession } from '@/api/research';

/** 评测时机的展示文案（研究页元信息与对话页研究面板共用）：i18n key，渲染处 t() */
export const EVAL_MODE_LABELS: Record<ResearchSession['evalPlan']['mode'], MessageKey> = {
  during: 'evm.during',
  checkpoint: 'evm.checkpoint',
  parallel: 'evm.parallel',
};

/** 研究记录：轮次 / 数据版本 / 训练任务 / 评分 / Δ / 注记。Δ 相对上一个有分数的迭代 */
export function IterationsPanel({ s }: { s: ResearchSession }) {
  const { t } = useT();
  if (!s.iterations.length) {
    return (
      <div className="text-muted-foreground border-border border border-dashed py-12 text-center text-sm">
        {t('rs.noIters')}
      </div>
    );
  }
  const scored = s.iterations.filter((it) => typeof it.score === 'number');
  const rows = [...s.iterations].sort((a, b) => a.index - b.index);
  return (
    <Panel title={t('rs.iterLedger', { done: s.iterations.length, max: s.budget.maxIterations })} padded={false}>
      <div className="overflow-auto">
        <table className="border-border w-full border-collapse text-[13px] [&_td]:border-border [&_td]:border-t [&_td]:px-3 [&_td]:py-2 [&_th]:border-b [&_th]:bg-muted/50 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium">
          <thead>
            <tr>
              <th className="w-12">{t('rs.colRound')}</th>
              <th>{t('rs.colDataVer')}</th>
              <th className="w-40">{t('rs.colTrainTask')}</th>
              <th className="w-24">{t('rs.colScore')}</th>
              <th className="w-20">Δ</th>
              <th>{t('rs.colNote')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((it: ResearchIteration) => {
              const prev = [...scored].filter((x) => x.index < it.index).pop();
              const delta =
                typeof it.score === 'number' && prev && typeof prev.score === 'number'
                  ? it.score - prev.score
                  : undefined;
              return (
                <tr key={it.index} className="align-top">
                  <td className="tabular">{it.index}</td>
                  <td className="font-mono text-[12.5px] break-all">{it.dataVersion ?? '—'}</td>
                  <td className="font-mono text-[12.5px]">{it.trainTaskId ?? '—'}</td>
                  <td className="tabular">{typeof it.score === 'number' ? it.score.toFixed(4) : '—'}</td>
                  <td
                    className={
                      delta === undefined
                        ? 'tabular'
                        : delta >= 0
                          ? 'text-state-done tabular'
                          : 'text-state-failed tabular'
                    }
                  >
                    {delta === undefined ? '—' : `${delta >= 0 ? '+' : ''}${delta.toFixed(4)}`}
                  </td>
                  <td className="text-muted-foreground">{it.note ?? '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/** 指标：带分数的迭代画收敛趋势线（x=轮次，阈值虚线入图）。纯派生无轮询——session 由详情页 2s 轮询供给 */
export function ScorePanel({ s }: { s: ResearchSession }) {
  const { t } = useT();
  const scored = s.iterations
    .filter((it): it is ResearchIteration & { score: number } => typeof it.score === 'number')
    .sort((a, b) => a.index - b.index);
  if (!scored.length) {
    return (
      <div className="text-muted-foreground border-border border border-dashed py-12 text-center text-sm">
        {t('rs.noScores')}
      </div>
    );
  }
  const best = scored.reduce((a, b) =>
    s.evalPlan.direction === 'lower' ? (b.score < a.score ? b : a) : b.score > a.score ? b : a,
  );
  return (
    <Panel title={t('rs.scoreTrend')}>
      <LineChart
        points={scored.map((it) => ({ x: it.index, y: it.score }))}
        color={logo.indigo}
        yLabel={s.evalPlan.metric.metricName}
        xLabel={t('rs.axisRound')}
        thresholdY={s.evalPlan.threshold}
        thresholdLabel={`${t('rs.threshold')} ${s.evalPlan.threshold}`}
        xInteger
      />
      <div className="text-muted-foreground px-1 pb-1.5 text-[12.5px]">
        {t('rs.bestScore', { index: best.index, score: best.score.toFixed(4) })}
      </div>
    </Panel>
  );
}

/*
 * 脚本清单：研究绑定的会话里 run_script 启动的后台脚本（server 按 conv 反查
 * researchId 关联），按发起时间倒序罗列——这个研究产生/使用了什么脚本一眼
 * 可见。行内唯一操作是保存开关：勾选 = 进侧栏脚本列表并持久化，概括列是
 * 勾不勾的参考；停止与日志在脚本详情页，脚本名/名字即入口链接。2s 轮询与
 * 列表页同节奏，只在 Tab 激活时挂载（Shell 只渲染当前 Tab 内容）。
 */
export function ScriptsPanel({ s }: { s: ResearchSession }) {
  const { t } = useT();
  const [scripts, setScripts] = useState<ScriptTaskInfo[]>([]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const all = await listScripts();
        if (alive) setScripts(all.filter((x) => x.researchId === s.id));
      } catch {
        /* 后端暂不可达：保留上一帧 */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [s.id]);

  /* 保存开关：乐观落勾（轮询下一帧带 server 真值），写盘失败回滚并报错 */
  const toggleSave = (x: ScriptTaskInfo, saved: boolean) => {
    setScripts((prev) => prev.map((s) => (s.id === x.id ? { ...s, saved } : s)));
    setScriptSaved(x.id, saved).catch((e) => {
      setScripts((prev) => prev.map((s) => (s.id === x.id ? { ...s, saved: !saved } : s)));
      toast.error(String(e));
    });
  };

  if (!scripts.length) {
    return (
      <div className="text-muted-foreground border-border border border-dashed py-12 text-center text-sm">
        {t('rs.noScripts')}
      </div>
    );
  }
  const rows = [...scripts].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return (
    <Panel title={t('rs.scriptsLedger', { n: scripts.length })} padded={false}>
      <div className="overflow-auto">
        <table className="border-border w-full border-collapse text-[13px] [&_td]:border-border [&_td]:border-t [&_td]:px-3 [&_td]:py-2 [&_th]:border-b [&_th]:bg-muted/50 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium">
          <thead>
            <tr>
              <th className="w-24">{t('rs.colStatus')}</th>
              <th className="w-56">{t('rs.colScript')}</th>
              <th>{t('rs.colSummary')}</th>
              <th className="w-44">{t('rs.colPath')}</th>
              <th className="w-40">{t('rs.colArgs')}</th>
              <th className="w-40">{t('rs.colStarted')}</th>
              <th className="w-16" title={t('rs.saveHint')}>{t('rs.colSave')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => {
              const fileName = x.script.split('/').pop() || x.script;
              return (
                <tr key={x.id} className="align-top">
                  <td><StatusTag status={mapTaskStatus(x.status)} /></td>
                  <td>
                    {/* 用户显式名优先（研究关联任务的语义名），缺省裸文件名；即入口链接 */}
                    <Link
                      to={`/scripts/${x.id}/log`}
                      className="text-primary underline-offset-2 hover:underline"
                    >
                      {x.name ?? fileName}
                    </Link>
                  </td>
                  {/* 概括 = 脚本头注释（后端提取），保存与否的参考；无注释回落参数清单 */}
                  <td className="text-muted-foreground">{x.summary ?? '—'}</td>
                  <td className="font-mono text-[12.5px] break-all">{x.script}</td>
                  <td className="font-mono text-[12.5px] break-all">{x.args.length ? x.args.join(' ') : '—'}</td>
                  <td className="text-muted-foreground tabular">{x.startedAt}</td>
                  <td>
                    {/* shell 命令脚本不进保存体系：不提供勾选（后端 PATCH 同步拒绝） */}
                    {/\.(sh|bash)$/i.test(x.script) ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <Checkbox
                        checked={x.saved === true}
                        onCheckedChange={(v) => toggleSave(x, v === true)}
                        aria-label={t('rs.colSave')}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/** 事件流：只增历史（对话页消费唤醒队列不删它），最新在上 */
export function EventLogPanel({ s }: { s: ResearchSession }) {
  const { t } = useT();
  if (!s.eventLog.length) {
    return (
      <div className="text-muted-foreground border-border border border-dashed py-12 text-center text-sm">
        {t('rs.noEvents')}
      </div>
    );
  }
  return (
    <Panel title={t('rs.eventLog', { n: s.eventLog.length })}>
      <div className="flex flex-col">
        {[...s.eventLog].reverse().map((e, i) => (
          <div key={`${e.at}-${i}`} className="border-border/60 flex items-start gap-3 border-b py-2 last:border-b-0">
            <span className="text-muted-foreground tabular flex-none font-mono text-[12px]">{e.at}</span>
            <span className="text-muted-foreground flex-none font-mono text-[12px]">[{e.kind}]</span>
            <span className="text-foreground min-w-0 flex-1 text-[13px] leading-5 break-all">{e.text}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}
