// Copyright (c) ModelScope Contributors. All rights reserved.

/** Deployment parallelism planner dialog (deployment counterpart of the training ParallelPlanner, same layout): deployment has a single card group. TP/PP steppers (upper bounds follow the declared card count, TP x PP <= card count, the remainder becomes implicit data-parallel replicas) and an EP boolean toggle (MoE expert parallelism, flag mapped per engine); on the right an SVG card topology (TP interconnects, PP pipeline arrows, dashed replica boundaries). Edits are draft state inside the dialog: confirm writes back to the form, cancel/close restores; the engine selection stays in sync with the page form */
import { useState } from 'react';
import { Cpu } from 'lucide-react';
import { useT } from '@/i18n';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/FormField';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

/** Abstract deployment parallelism: TP/PP numbers (effective when >1) and an EP boolean (MoE expert parallelism) */
export type ParallelValue = { tp: number; pp: number; ep: boolean };

/* ---------- Small steppers (adjusted in the dimension row, same shape as the training planner) ---------- */

function DimStepper({
  label, value, max, disabled, title, onChange,
}: {
  label: string;
  value: number;
  max: number;
  disabled?: boolean;
  title?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-1" title={title}>
      <span className={`w-12 font-mono text-[11px] ${disabled ? 'text-muted-foreground/40 line-through' : 'text-muted-foreground'}`}>{label}</span>
      <Button
        variant="outline" size="sm" className="h-5 w-5 p-0" disabled={disabled || value <= 1}
        onClick={() => onChange(value - 1)}
      >−</Button>
      <span className={`w-7 rounded border py-0 text-center font-mono text-[12px] ${disabled ? 'bg-muted/30 border-border/40 text-muted-foreground/40' : 'bg-muted/60 border-border/60'}`}>{value}</span>
      <Button
        variant="outline" size="sm" className="h-5 w-5 p-0" disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >+</Button>
    </div>
  );
}

/* ---------- SVG card topology (single deployment group): TP interconnects + PP pipeline arrows ---------- */

const CARD_W = 46;
const CARD_H = 30;
const CARD_GAP = 10;

/* SVG text width estimate (no DOM measurement): CJK/full-width chars ~1em, ASCII ~0.55em (same method as the training version) */
const estTextW = (s: string, size: number): number =>
  [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0xff ? size : size * 0.55), 0);

function DeployTopology({ tp, pp, ep, n, cards, totalCards, color }: {
  tp: number;
  pp: number;
  ep: boolean;
  /** Declared card count (cards beyond the TP x PP world = implicit data-parallel replicas) */
  n: number;
  /** Selected local card ids (CUDA_VISIBLE_DEVICES order = rank order); empty for cluster, which shows ranks */
  cards: number[];
  totalCards: number;
  color: string;
}) {
  const { t } = useT();
  const world = tp * pp;
  const drep = world > 0 ? Math.floor(n / world) : 0;
  /* Row description text: rendering and label-column width estimation share the same function, so what is seen is what is measured */
  const note = `${t('planner.rowCards', { n })}${tp > 1 ? ` · tp${tp}` : ''}${pp > 1 ? ` ×pp${pp}` : ''}${ep ? ' · ep' : ''}`;
  const labelW = Math.max(estTextW(note, 10) + 20, 110);
  /* Legend: the single row is centered horizontally, items laid out by accumulated text width (same method as the training version) */
  const legMarks = [18, 6];
  const legTexts = [t('planner.legendTp'), t('planner.legendPp')];
  const legX: number[] = [];
  let legCursor = 0;
  for (let i = 0; i < legMarks.length; i++) {
    legX.push(legCursor);
    legCursor += legMarks[i] + 4 + estTextW(legTexts[i], 9) + (i < legMarks.length - 1 ? 14 : 0);
  }
  const width = Math.max(Math.max(n, 1) * (CARD_W + CARD_GAP) + labelW + 12, legCursor + 16);
  const height = CARD_H + 52;
  return (
    /* Fixed-pixel rendering (width/height = viewBox size) instead of proportional scaling such as w-full: scaling would resize labels with the card count, whereas fixed size keeps text at its real size and wide content scrolls via the container's overflow-x (same method as the training version) */
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      <g>
        <rect x={labelW - 4} y={6} width={Math.max(n, 1) * (CARD_W + CARD_GAP) - CARD_GAP + 8} height={CARD_H + 16} rx={8}
          fill={color + '14'} stroke={color} strokeWidth={1.2} />
        <text x={8} y={22} className="fill-foreground" style={{ fontSize: 11, fontWeight: 600 }}>{note}</text>
        {Array.from({ length: n }, (_, i) => {
          const x = labelW + i * (CARD_W + CARD_GAP);
          const cardNo = cards.length > i ? cards[i] : null;
          const sub = drep > 1 && i < world * drep ? `d${Math.floor(i / world)}` : '';
          return (
            <g key={i}>
              {/* Implicit data-parallel replica boundary (dashed vertical line): when the TP×PP world is smaller than the declared GPU count, leftover GPUs are grouped into replicas */}
              {drep > 1 && i > 0 && i % world === 0 && (
                <line x1={x - CARD_GAP / 2} y1={-2} x2={x - CARD_GAP / 2} y2={CARD_H + 10}
                  stroke="currentColor" strokeDasharray="3 3" strokeWidth={1} opacity={0.25} />
              )}
              <rect x={x} y={8} width={CARD_W} height={CARD_H} rx={4}
                fill={color + '33'} stroke={color} strokeWidth={1} />
              <text x={x + CARD_W / 2} y={8 + CARD_H / 2 - (sub ? 4 : 2)} textAnchor="middle" className="fill-foreground" style={{ fontSize: 10, fontWeight: 600 }}>
                {cardNo !== null ? t('planner.cardLabel', { no: cardNo }) : `r${i}`}
              </text>
              {sub && (
                <text x={x + CARD_W / 2} y={8 + CARD_H / 2 + 7} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 7 }}>{sub}</text>
              )}
              {/* Intra-TP interconnect lines: tp is the innermost group; nothing is drawn across stages or replicas */}
              {tp > 1 && (i + 1) % tp !== 0 && i < n - 1 && (
                <line x1={x + CARD_W} y1={8 + CARD_H / 2} x2={x + CARD_W + CARD_GAP} y2={8 + CARD_H / 2} stroke={color} strokeWidth={1.6} />
              )}
              {/* PP pipeline arrows: stage width = tp, drawn at stage ends except the last stage of a replica */}
              {pp > 1 && (i + 1) % tp === 0 && (i + 1) % world !== 0 && i < n - 1 && (
                <path d={`M ${x + CARD_W + 2} ${8 + CARD_H / 2} l 6 -3 l 0 6 z`} fill={color} />
              )}
            </g>
          );
        })}
      </g>
      {n > 0 && totalCards > n && (
        <g>
          <rect x={labelW + n * (CARD_W + CARD_GAP)} y={8} width={(totalCards - n) * (CARD_W + CARD_GAP) - CARD_GAP} height={CARD_H} rx={4}
            fill="none" stroke="currentColor" strokeDasharray="4 3" opacity={0.3} />
          <text x={labelW + n * (CARD_W + CARD_GAP) + 12} y={28} className="fill-muted-foreground" style={{ fontSize: 10 }}>
            {t('planner.unassigned', { n: totalCards - n })}
          </text>
        </g>
      )}
      {/* Legend: a single row centered horizontally (x centered, y at the bottom) */}
      <g transform={`translate(${(width - legCursor) / 2}, ${height - 14})`}>
        <line x1={legX[0]} y1={0} x2={legX[0] + legMarks[0]} y2={0} stroke="currentColor" strokeWidth={1.6} opacity={0.6} />
        <text x={legX[0] + legMarks[0] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[0]}</text>
        <path d={`M ${legX[1]} -3 l ${legMarks[1]} -3 l 0 6 z`} fill="currentColor" opacity={0.6} />
        <text x={legX[1] + legMarks[1] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[1]}</text>
      </g>
    </svg>
  );
}

/* ---------- Deployment parallelism planner dialog ---------- */

const PLANNER_COLOR = '#3b82f6';

/* TP stepper upper bound follows the declared card count; the pp bound follows tp (TP x PP <= card count) */
const ppMaxOf = (n: number, tp: number): number => Math.max(1, Math.floor(n / Math.max(1, tp)));

/* When tp changes, pp absorbs it automatically (auto worldsize, same idea as the training version): find the largest stage count not exceeding the bound that divides the card count (n % (tp x pp) = 0 is required to fill complete replicas), falling back to 1. Non-divisible combinations are no longer hard-blocked; the dialog warning and the confirm gate surface them instead */
const ppFor = (n: number, tp: number): number => {
  for (let p = ppMaxOf(n, tp); p > 1; p--) {
    if (n % (tp * p) === 0) return p;
  }
  return 1;
};

export function ParallelPlanner({
  model,
  engine,
  onEngineChange,
  value,
  onChange,
  cards,
  nproc,
  totalCards,
}: {
  model: string;
  engine: string;
  /** Engine switch: stays in sync with the page form's engine selection (changeable in the dialog; flag names map per engine) */
  onEngineChange: (e: string) => void;
  value: ParallelValue;
  onChange: (v: ParallelValue) => void;
  /** Selected local card ids (CUDA_VISIBLE_DEVICES order = rank order); empty for cluster, which shows ranks */
  cards: number[];
  /** Declared card count (local selected count or cluster declared count): stepper upper bound and topology row card count */
  nproc: number;
  /** Total locally detected cards: the topology shows the unallocated remainder; not shown when absent */
  totalCards?: number;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  /* Draft state: snapshotted when the dialog opens; all adjustments touch only the draft. Confirm writes back to the form, cancel/close restores */
  const [draft, setDraft] = useState<ParallelValue>(value);
  const handleOpenChange = (next: boolean): void => {
    if (next) setDraft({ ...value });
    setOpen(next);
  };
  const n = Math.max(0, nproc);
  /* Flag preview: the same mapping as parallelFlags in api/deploy.ts (for display, joined with a middle dot) */
  const m = engine === 'vllm'
    ? { tp: '--vllm_tensor_parallel_size', pp: '--vllm_pipeline_parallel_size', ep: '--vllm_enable_expert_parallel' }
    : { tp: '--sglang_tp_size', pp: '--sglang_pp_size', ep: '--sglang_enable_ep_moe' };
  const flagParts = [
    ...(draft.tp > 1 ? [`${m.tp} ${draft.tp}`] : []),
    ...(draft.pp > 1 ? [`${m.pp} ${draft.pp}`] : []),
    ...(draft.ep ? [`${m.ep} true`] : []),
  ];
  const flagText = flagParts.join(' · ') || t('dp.plannerFlagsNone');
  const world = draft.tp * draft.pp;
  const drep = world > 0 ? Math.floor(n / world) : 0;
  /* Incomplete-fit warning: when world does not divide the card count, complete replicas cannot be formed (an invalid engine config); confirm is disabled */
  const remainder = n > 0 && world > 0 && n % world !== 0 ? n % world : 0;
  const commit = (): void => {
    onChange(draft);
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-[12px]">
          <Cpu className="size-3.5" /> {t('dp.plannerTrigger')}
          {(value.tp > 1 || value.pp > 1 || value.ep) && (
            <span className="font-mono text-[10px] text-muted-foreground">
              {value.tp > 1 ? `tp${value.tp}` : ''}{value.pp > 1 ? ` · pp${value.pp}` : ''}{value.ep ? ' · ep' : ''}
            </span>
          )}
        </Button>
      </DialogTrigger>
      {/* sm: variants must be overridden explicitly (base sm:max-w-lg and max-w-* are at different breakpoints, cn won't cancel them), otherwise the desktop dialog is pinned at 32rem wide and the content breaks out of the background (same note as the training version) */}
      <DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto sm:max-w-6xl">
        <DialogHeader>
<DialogTitle>
            {model.trim()
              ? t('planner.title', { model: model.trim().split('/').pop() || '' })
              : t('planner.titlePlain')}
          </DialogTitle>
          <DialogDescription>{t('dp.plannerDesc')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {/* Engine switch (synced with the page form): flag names are mapped per engine */}
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              value={engine}
              onChange={onEngineChange}
              options={[
                { value: 'vllm', label: 'vLLM' },
                { value: 'sglang', label: 'SGLang' },
              ]}
            />
            <span className="text-muted-foreground text-[11px]">{t('dp.parallelHint')}</span>
          </div>

          {/* Two-column body: controls on the left, GPU interconnect topology on the right (stacked on narrow screens) */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Single control group for the deployment service */}
            <div className="min-w-0 space-y-2.5">
              <div className="border-border/60 rounded-lg border p-3" style={{ borderLeft: `3px solid ${PLANNER_COLOR}` }}>
                {/* One-row header: group name + GPU count on the left, flag preview on the right (truncated when long, full text on hover) */}
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-[13px] font-semibold">{t('dp.plannerGroup')}</span>
                    <span className="text-muted-foreground text-[11px]">{t('planner.cardsPerGroup', { n })}</span>
                  </div>
                  <code className="bg-muted/60 min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-[11px]" title={flagText}>{flagText}</code>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-x-3">
                  {/* tp upper bound = GPU count; pp converges automatically as tp grows (TP×PP <= GPU count) */}
                  <DimStepper
                    label="tp"
                    value={draft.tp}
                    max={Math.max(1, n)}
                    onChange={(v) => setDraft({ ...draft, tp: v, pp: ppFor(n, v) })}
                    title="vllm_tensor_parallel_size / sglang_tp_size"
                  />
                  <DimStepper
                    label="pp"
                    value={draft.pp}
                    max={ppMaxOf(n, draft.tp)}
                    onChange={(v) => setDraft({ ...draft, pp: v })}
                    title="vllm_pipeline_parallel_size / sglang_pp_size"
                  />
                  {/* EP boolean dimension: MoE expert parallel, doesn't change the GPU topology (reflected in the row description and flags) */}
                  <div className="flex items-center gap-1" title={t('dp.parallelEp')}>
                    <span className="w-12 font-mono text-[11px] text-muted-foreground">ep</span>
                    <Switch checked={draft.ep} onCheckedChange={(v) => setDraft({ ...draft, ep: v })} />
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {n > 0 ? (
                    <>
                      {t('dp.plannerWorld', { tp: draft.tp, pp: draft.pp, world, cards: n })}
                      {drep > 1 && <> · {t('dp.plannerReplicas', { n: drep })}</>}
                    </>
                  ) : t('dp.plannerNoCards')}
                </p>
                {remainder > 0 && (
                  <p className="mt-0.5 text-[11px] font-medium text-destructive">
                    {t('dp.plannerWorldRemainder', { world, cards: n, rem: remainder })}
                  </p>
                )}
              </div>
            </div>

            {/* SVG GPU interconnect topology (horizontal scroll in the container): takes draft values and the GPU id list */}
            <div className="min-w-0">
              <div className="text-muted-foreground mb-1 text-[11px] font-medium tracking-[0.08em] uppercase">{t('planner.topologyTitle')}</div>
              <div className="bg-muted/30 overflow-x-auto rounded-lg border p-2">
                <DeployTopology tp={draft.tp} pp={draft.pp} ep={draft.ep} n={n} cards={cards} totalCards={Math.max(0, totalCards ?? 0)} color={PLANNER_COLOR} />
              </div>
            </div>
          </div>

          {/* Confirm / cancel: write the draft back to the form or restore (Esc / top-right close behave as cancel) */}
          <div className="border-border/60 flex items-center justify-end gap-2 border-t pt-3">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>{t('planner.cancelBtn')}</Button>
            <Button size="sm" disabled={remainder > 0} onClick={commit}>{t('planner.confirmBtn')}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
