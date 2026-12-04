// Copyright (c) ModelScope Contributors. All rights reserved.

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
import type { PanelTrCtx } from '@/api/translate';
import { useTrMap } from '@/hooks/useTrCtx';
import type { ResearchIteration, ResearchSession } from '@/api/research';

/* Display-layer translation context for panel texts: same channel as conversation history (translate.ts; cache key = language + hash of the original, shared across panels). Research pages have no model selector, so the page layer supplies the execution model (global AI model memory first); null = no model available, panels show original text. */
export type { PanelTrCtx } from '@/api/translate';

/** Display text of the eval timing (shared by the research meta bar and the chat page's research panel): i18n key, t() at the render site */
export const EVAL_MODE_LABELS: Record<ResearchSession['evalPlan']['mode'], MessageKey> = {
  during: 'evm.during',
  checkpoint: 'evm.checkpoint',
  parallel: 'evm.parallel',
};

/** Research records: round / data version / train task / score / delta / note. Delta is relative to the previous iteration that has a score */
export function IterationsPanel({ s, trCtx }: { s: ResearchSession; trCtx: PanelTrCtx | null }) {
  const { t } = useT();
  /* Display-layer translation of the note column: same batch protocol and site-wide cache as the summary column/event texts; original kept when trCtx is empty */
  const noteTr = useTrMap(
    s.iterations.map((it) => it.note).filter((v): v is string => !!v && !!v.trim()),
    trCtx,
  );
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
                  <td className="text-muted-foreground">{it.note ? (noteTr.get(it.note) ?? it.note) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/** Metrics: convergence trend line over iterations with scores (x = round, threshold as a dashed line). Pure derivation, no polling - session is fed by the detail page's 2s polling */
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

/* Script list: background scripts started with run_script in the research's bound conversation (server maps conv -> researchId), newest first, so which scripts this research produced/used is visible at a glance. The only row action is the save toggle: checked = listed in the sidebar script list and persisted; the summary column helps decide. Stop and logs are on the script detail page; the script name is the entry link. Polls every 2s like the list page, mounted only while the tab is active (Shell renders only the current tab). */
export function ScriptsPanel({ s, trCtx }: { s: ResearchSession; trCtx: PanelTrCtx | null }) {
  const { t, locale } = useT();
  const [scripts, setScripts] = useState<ScriptTaskInfo[]>([]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const all = await listScripts();
        if (alive) setScripts(all.filter((x) => x.researchId === s.id));
      } catch {
        /* Backend unreachable: keep the previous frame */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [s.id]);

  /* Display-layer translation of the summary column: translated through the same batch protocol, reusing the site-wide cache; original kept when trCtx is empty */
  const summaryTr = useTrMap(
    scripts.map((x) => x.summary).filter((v): v is string => !!v && !!v.trim()),
    trCtx,
  );

  /* Save toggle: optimistic check (the next poll frame brings the server truth); rolls back and reports an error on write failure */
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
                    {/* Explicit user name wins (the semantic name of the research-linked task), bare file name by default; serves as the entry link */}
                    <Link
                      to={`/scripts/${x.id}/log`}
                      className="text-primary underline-offset-2 hover:underline"
                    >
                      {x.name ?? fileName}
                    </Link>
                  </td>
                  {/* Summary = the script's header comment (extracted by the backend), a reference for whether to save; falls back to the param list without one. Translated at display time per the current UI language (raw text when trCtx is null) */}
                  <td className="text-muted-foreground">{x.summary ? (summaryTr.get(x.summary) ?? x.summary) : '—'}</td>
                  <td className="font-mono text-[12.5px] break-all">{x.script}</td>
                  <td className="font-mono text-[12.5px] break-all">{x.args.length ? x.args.join(' ') : '—'}</td>
                  <td className="text-muted-foreground tabular">{x.startedAt}</td>
                  <td>
                    {/* Shell command scripts are not part of the save system: no checkbox (the backend PATCH rejects them too) */}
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

/* Event kind badges follow the UI language; unknown kinds fall back to the raw enum (the frontend does not break when the server adds kinds) */
const KIND_LABEL: Record<string, MessageKey> = {
  status: 'rs.evKindStatus',
  record: 'rs.evKindRecord',
};

/** Event stream: append-only history (the chat page consumes the wakeup queue without deleting it), newest on top */
export function EventLogPanel({ s, trCtx }: { s: ResearchSession; trCtx: PanelTrCtx | null }) {
  const { t } = useT();
  /* Display-layer translation of event stream texts: same batch protocol and site-wide cache as the note/summary columns; original kept when trCtx is empty */
  const eventTr = useTrMap(s.eventLog.map((e) => e.text).filter((v) => !!v.trim()), trCtx);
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
            <span className="text-muted-foreground flex-none font-mono text-[12px]">
              [{KIND_LABEL[e.kind] ? t(KIND_LABEL[e.kind]) : e.kind}]
            </span>
            <span className="text-foreground min-w-0 flex-1 text-[13px] leading-5 break-all">
              {eventTr.get(e.text) ?? e.text}
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
}
