// Copyright (c) ModelScope Contributors. All rights reserved.

/** Parallel planner dialog (an upgraded 'GPUs and sharding groups'): not just a preview, it also edits parallel_spec - one adjustment area per DeviceGroup, with the dimension vocabulary filtered by backend (transformers: dp/fsdp/ep/ul; megatron full set) and sampler groups using vLLM engine int flags (dp/tp/pp). Edits write back to the form command immediately (live callback, kept on close). Three live-linked views: SVG card topology (group-colored frames, TP full-mesh lines, PP pipeline arrows, colocate overlay), per-card memory estimate (fsdp ~ ZeRO3, cp folded into the activation term), and a rough theoretical efficiency estimate (dp linear x tp communication x pp bubble x ..., textbook figures, not measured). */
import { useEffect, useState } from 'react';
import { Cpu, Loader2 } from 'lucide-react';
import { useT } from '@/i18n';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/FormField';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import type { ModelStructure } from '@/api/train';
import { fmtBytes, fmtParams } from './memoryEstimate';
import type { RlPlacement } from './RlGpuPlanner';
import {
  DIM_TABLE, defaultSpecFor, deriveSegments, efficiencyEstimate, specToString, specWorld,
  type Backend, type ParallelPlan, type PlannerGroup, type SpecDims,
} from './parallelSpec';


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


const CARD_W = 46;
const CARD_H = 30;
const CARD_GAP = 10;

/* SVG text width estimate (no DOM measurement): CJK/fullwidth ~1em, ASCII ~0.55em; the error is acceptable at 9-11px - used for label column auto-width */
const estTextW = (s: string, size: number): number =>
  [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0xff ? size : size * 0.55), 0);

function TopologySvg({ groups, plan, cards, totalCards }: {
  groups: PlannerGroup[];
  plan: ParallelPlan;
  /** Checked card indices in local mode (CUDA_VISIBLE_DEVICES order = rank order); empty for cluster, which shows rank */
  cards: number[];
  totalCards: number;
}) {
  const { t } = useT();
  let rank = 0;
  const rows: Array<{
    group: PlannerGroup;
    spec?: SpecDims;
    vllm?: { dp: number; tp: number; pp: number };
    ranks: number[];
    colocate?: boolean;
    /* Subgroup index for multi-group rows (spread K teachers / N orm: one row per group, sharing the group color and spec) */
    sub?: number;
  }> = [];
  for (const g of groups) {
    const spec = g.kind === 'mesh' ? (plan.specs[g.key] ?? defaultSpecFor(g.cards)) : undefined;
    if (g.key === 'sampler') {
      /* colocate: the sampler overlays the training cards (separate rank space) without taking new slots from the card pool */
      if (g.cards === 0) { rows.push({ group: g, vllm: plan.vllmDims, ranks: [], colocate: true }); continue; }
      /* Physical slots are allocated per segment width (g.cards, so later groups' ranks align with cards-per-group); the engine world may be smaller than the segment width - the remaining slots are greyed out (vLLM starts no worker, cards idle) */
      rows.push({ group: g, vllm: plan.vllmDims, ranks: Array.from({ length: g.cards }, (_, i) => rank + i) });
      rank += g.cards;
      continue;
    }
    /* count>1 (spread multi-teacher / multi-orm): split into separate subgroup rows so the topology matches the real device layout */
    for (let c = 0; c < g.count; c++) {
      rows.push({ group: g, spec, ranks: Array.from({ length: g.cards }, () => rank++), sub: g.count > 1 ? c + 1 : undefined });
    }
  }
  const used = rank;
  /* Row description text: rendering and label width estimation share this function so what is seen is what is measured */
  const rowNote = (row: (typeof rows)[number], n: number, engineWorld: number): string => {
    if (row.colocate) return t('planner.rowColocate');
    const spec = row.spec;
    return `${t('planner.rowCards', { n })}${row.sub !== undefined ? t('planner.rowSub', { sub: row.sub, count: row.group.count }) : ''}${spec ? ` · ${specToString(spec) ?? t('planner.pureDp')}` : row.vllm ? ` · dp${row.vllm.dp}×tp${row.vllm.tp}${n > engineWorld ? t('planner.engineIdle', { world: engineWorld, n: n - engineWorld }) : ''}` : ''}`;
  };
  /* Label column auto-width: the max estimated width over all rows' group names/descriptions - a fixed width leaves a large gap between labels and cards for pure DP with few cards; auto-width keeps short texts compact and long spec rows from overflowing */
  let labelNeed = 0;
  for (const row of rows) {
    const n = row.colocate ? (groups.find((x) => x.key === 'model')?.cards ?? 0) : row.ranks.length;
    const ew = row.vllm ? row.vllm.dp * row.vllm.tp * row.vllm.pp : 0;
    labelNeed = Math.max(
      labelNeed,
      estTextW(`${t(row.group.label)}${row.sub !== undefined ? ` #${row.sub}` : ''}`, 11),
      estTextW(rowNote(row, n, ew), 10),
    );
  }
  const labelW = Math.max(labelNeed + 20, 120);
  /* Legend: a single merged row (four marker items + small captions under cards), horizontally centered on the canvas so it shifts symmetrically with the card count instead of sticking to one side; items are laid out by accumulated text width, adapting to CN/EN width differences. Caption items without a marker (mark=0) drop the marker gap and use a muted color */
  const legMarks = [18, 6, 18, 6, 0];
  const legTexts = [t('planner.legendTp'), t('planner.legendPp'), t('planner.legendColocate'), t('planner.legendDp'), t('planner.legendDpTitle')];
  const legX: number[] = [];
  let legCursor = 0;
  for (let i = 0; i < legMarks.length; i++) {
    legX.push(legCursor);
    legCursor += legMarks[i] + (legMarks[i] > 0 ? 4 : 0) + estTextW(legTexts[i], 9)
      + (i < legMarks.length - 1 ? 14 : 0);
  }
  /* The minimum canvas width includes the legend's single-row width so narrow canvases do not clip text (8px margin on each side when centered) */
  const width = Math.max(
    Math.max(totalCards, 1) * (CARD_W + CARD_GAP) + labelW + 12,
    legCursor + 16,
  );
  const rowH = CARD_H + 34;
  const height = rows.length * rowH + 26;
  return (
    /* Fixed-pixel rendering (width/height = viewBox size) instead of w-full proportional scaling: scaling would grow/shrink labels with the card count (unreadable 5px with many cards, blown up by minWidth with few); fixed size keeps text at its real size, and wide content scrolls via the container's overflow-x. */
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      {rows.map((row, r) => {
        const y = 14 + r * rowH;
        const g = row.group;
        const n = row.colocate
          ? (groups.find((x) => x.key === 'model')?.cards ?? 0)
          : row.ranks.length;
        const spec = row.spec;
        const engineWorld = row.vllm ? row.vllm.dp * row.vllm.tp * row.vllm.pp : 0;
        const tp = row.vllm ? row.vllm.tp : (spec?.tp ?? 1);
        const pp = row.vllm ? row.vllm.pp : (spec?.pp ?? 1);
        /* Subgroup ownership labels (matching DeviceMesh.from_sizes rank layout: tp innermost, then cp, then dp/fsdp, pp outermost): each card shows its dp replica and pp stage; vllm rows only label cards the engine actually occupies */
        const cp = row.vllm ? 1 : (spec?.cp ?? 1);
        const dpTotal = row.vllm ? row.vllm.dp : (spec?.dp ?? 1) * (spec?.fsdp ?? 1);
        const engineLimit = row.vllm ? engineWorld : n;
        const subOf = (i: number): string => {
          if (i >= engineLimit) return '';
          const parts: string[] = [];
          if (dpTotal > 1) parts.push(`d${Math.floor(i / (cp * tp))}`);
          if (pp > 1) parts.push(`p${Math.floor(i / (dpTotal * cp * tp))}`);
          return parts.join('·');
        };
        return (
          <g key={g.key + r}>
            <rect x={labelW - 4} y={y - 8} width={n * (CARD_W + CARD_GAP) - CARD_GAP + 8} height={CARD_H + 16} rx={8}
              fill={g.color + '14'} stroke={g.color} strokeDasharray={row.colocate ? '5 3' : undefined} strokeWidth={1.2} />
            <text x={8} y={y + 8} className="fill-foreground" style={{ fontSize: 11, fontWeight: 600 }}>{t(g.label)}{row.sub !== undefined && <tspan className="fill-muted-foreground" style={{ fontWeight: 400 }}> #{row.sub}</tspan>}</text>
            <text x={8} y={y + 21} className="fill-muted-foreground" style={{ fontSize: 10 }}>
              {rowNote(row, n, engineWorld)}
            </text>
            {Array.from({ length: n }, (_, i) => {
              const x = labelW + i * (CARD_W + CARD_GAP);
              const base = row.ranks[0] ?? 0;
              const cardNo = cards.length > i + base ? cards[base + i] : null;
              const sub = subOf(i);
              return (
                <g key={i}>
                  {/* DP replica boundary (dashed vertical line): the GPUs on each side belong to different data-parallel replicas with no interconnect */}
                  {dpTotal > 1 && i > 0 && i < engineLimit && i % (cp * tp) === 0 && (
                    <line x1={x - CARD_GAP / 2} y1={y - 8} x2={x - CARD_GAP / 2} y2={y + CARD_H + 8}
                      stroke="currentColor" strokeDasharray="3 3" strokeWidth={1} opacity={0.25} />
                  )}
                  <rect x={x} y={y} width={CARD_W} height={CARD_H} rx={4}
                    fill={row.colocate ? g.color + '26' : g.color + '33'} stroke={g.color} strokeWidth={1}
                    opacity={row.colocate ? 0.75 : row.vllm && i >= engineWorld ? 0.3 : 1}
                    strokeDasharray={row.vllm && i >= engineWorld ? '3 2' : undefined} />
                  <text x={x + CARD_W / 2} y={y + CARD_H / 2 - (sub ? 4 : 2)} textAnchor="middle" className="fill-foreground" style={{ fontSize: 10, fontWeight: 600 }}>
                    {cardNo !== null ? t('planner.cardLabel', { no: cardNo }) : `r${row.ranks[i] ?? i}`}
                  </text>
                  {sub && (
                    <text x={x + CARD_W / 2} y={y + CARD_H / 2 + 7} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 7 }}>{sub}</text>
                  )}
                  {tp > 1 && i < n - 1 && (i + 1) % tp !== 0 && (
                    <line x1={x + CARD_W} y1={y + CARD_H / 2} x2={x + CARD_W + CARD_GAP} y2={y + CARD_H / 2} stroke={g.color} strokeWidth={1.6} />
                  )}
                  {pp > 1 && (i + 1) % (n / pp) === 0 && i < n - 1 && (
                    <path d={`M ${x + CARD_W + 2} ${y + CARD_H / 2} l 6 -3 l 0 6 z`} fill={g.color} />
                  )}
                </g>
              );
            })}
          </g>
        );
      })}
      {totalCards > used && (
        <g>
          <rect x={labelW + used * (CARD_W + CARD_GAP)} y={14} width={(totalCards - used) * (CARD_W + CARD_GAP) - CARD_GAP} height={CARD_H} rx={4}
            fill="none" stroke="currentColor" strokeDasharray="4 3" opacity={0.3} />
          <text x={labelW + used * (CARD_W + CARD_GAP) + 12} y={34} className="fill-muted-foreground" style={{ fontSize: 10 }}>
            {t('planner.unassigned', { n: totalCards - used })}
          </text>
        </g>
      )}
      {/* Legend: a single row centered horizontally (x centered, y at the bottom), items laid out by accumulated text width */}
      <g transform={`translate(${(width - legCursor) / 2}, ${height - 14})`}>
        <line x1={legX[0]} y1={0} x2={legX[0] + legMarks[0]} y2={0} stroke="currentColor" strokeWidth={1.6} opacity={0.6} />
        <text x={legX[0] + legMarks[0] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[0]}</text>
        <path d={`M ${legX[1]} -3 l ${legMarks[1]} -3 l 0 6 z`} fill="currentColor" opacity={0.6} />
        <text x={legX[1] + legMarks[1] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[1]}</text>
        <line x1={legX[2]} y1={0} x2={legX[2] + legMarks[2]} y2={0} stroke="currentColor" strokeDasharray="5 3" strokeWidth={1.2} opacity={0.6} />
        <text x={legX[2] + legMarks[2] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[2]}</text>
        <line x1={legX[3]} y1={-6} x2={legX[3]} y2={6} stroke="currentColor" strokeDasharray="3 3" strokeWidth={1} opacity={0.5} />
        <text x={legX[3] + legMarks[3] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[3]}</text>
        <text x={legX[4]} y={3} className="fill-muted-foreground/70" style={{ fontSize: 9 }}>{legTexts[4]}</text>
      </g>
    </svg>
  );
}


export function ParallelPlanner({
  model,
  structure,
  structureLoading,
  structureError,
  onFetchStructure,
  groups,
  plan,
  onPlanChange,
  cards,
  totalCards,
  /* Memory estimation inputs (training group terms) */
  memory,
  /* Total card pool (budget cap for derived card counts); defaults to totalCards (non-online RL single group = card pool) */
  cardsPool,
  /* Online RL placement values and confirmed write-back: per-group card count derived from spec; the segment string is rewritten on confirm */
  placement,
  onPlacementCommit,
}: {
  model: string;
  structure: ModelStructure | null;
  structureLoading: boolean;
  structureError: string | null;
  onFetchStructure: () => void;
  /** Group list (derived from the form: algorithm/fields -> train/sample/teacher/ref/orm...) */
  groups: PlannerGroup[];
  plan: ParallelPlan;
  onPlanChange: (p: ParallelPlan) => void;
  cards: number[];
  totalCards: number;
  memory: {
    tuner: 'lora' | 'full' | 'trainable_tokens';
    loraRank: number;
    batch: number;
    seqLen: number;
    gradCheckpoint: boolean;
    cardBytes: number;
    cardLabel: string;
    /** Per-card memory of the training group (recomputed with the spec), passed in by the parent or computed internally */
    estimate: (spec: SpecDims, zero: number) => { perCard: number; weights: number; grads: number; optimizer: number; activations: number; ctx: number } | null;
  };
  /** Total card pool (budget constraint); defaults to totalCards */
  cardsPool?: number;
  /** Online RL placement values (the segment string is rewritten from derived values on confirm); default = non-online RL */
  placement?: RlPlacement;
  /** Confirm callback: writes the derived segment string back into rlPlacement.groups */
  onPlacementCommit?: (groups: string) => void;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  /* Draft state: plan is snapshotted when the dialog opens and all edits touch the draft only - confirm commits, cancel/close restores */
  const [draft, setDraft] = useState<ParallelPlan>(() => ({ ...plan, specs: { ...plan.specs }, vllmDims: { ...plan.vllmDims } }));
  const handleOpenChange = (next: boolean): void => {
    if (next) setDraft({ ...plan, specs: { ...plan.specs }, vllmDims: { ...plan.vllmDims } });
    setOpen(next);
  };
  useEffect(() => {
    if (open && model.trim() && !structure && !structureLoading && !structureError) onFetchStructure();
  }, [open, model, structure, structureLoading, structureError, onFetchStructure]);

  const pool = cardsPool ?? totalCards;
  /* Effective group view (auto worldsize): group card count = product of the spec's rank dims (specs default = pure DP, keeping the allocation from the group list); sample group disaggregated = engine world, colocate overlaying training cards = 0 */
  const effGroups: PlannerGroup[] = groups.map((g) => {
    if (g.kind === 'vllm') {
      return g.cards === 0 ? g : { ...g, cards: draft.vllmDims.dp * draft.vllmDims.tp * draft.vllmDims.pp };
    }
    return { ...g, cards: specWorld(draft.specs[g.key] ?? defaultSpecFor(g.cards)) };
  });
  /* Card pool budget: the remainder after subtracting other groups' usage when one group expands (count>1 groups counted per segment) */
  const othersCards = (g: PlannerGroup): number =>
    effGroups.filter((x) => x.key !== g.key).reduce((a, x) => a + x.cards * Math.max(1, x.count), 0);
  const groupBudget = (g: PlannerGroup): number =>
    Math.max(1, Math.floor((pool - othersCards(g)) / Math.max(1, g.count)));
  const actorEffCards = effGroups.find((g) => g.key === 'model')?.cards ?? 0;
  const engineWorld = draft.vllmDims.dp * draft.vllmDims.tp * draft.vllmDims.pp;
  const colocateSampler = effGroups.some((g) => g.key === 'sampler' && g.cards === 0);
  /* Over budget (confirm disabled): total exceeds the card pool; colocate engine world exceeds the training group's card count (hard constraint sampler_world <= nproc) */
  const totalEffCards = effGroups.reduce((a, g) => a + g.cards * Math.max(1, g.count), 0);
  const poolOverflow = totalEffCards > pool;
  const colocateOverflow = colocateSampler && engineWorld > actorEffCards;
  const canConfirm = !poolOverflow && !colocateOverflow;

  /* Confirm: commit the draft (parallel plan + derived segment string) and close the dialog */
  const commit = (): void => {
    onPlanChange(draft);
    if (placement && onPlacementCommit) {
      onPlacementCommit(deriveSegments(draft, groups, placement.placement));
    }
    setOpen(false);
  };

  const setSpec = (key: string, dim: keyof SpecDims, v: number | boolean) => {
    const g = groups.find((x) => x.key === key);
    const prev = draft.specs[key] ?? defaultSpecFor(g?.cards ?? 1);
    const next = { ...prev, [dim]: v } as SpecDims;
    /* Auto worldsize: when a non-dp rank dim changes, dp absorbs it and the group card count stays; leftover cards that do not fit are not absorbed (world grows), left to the pool over-budget warning and the confirm gate */
    const meta = DIM_TABLE.find((d) => d.key === dim);
    if (meta?.rank && dim !== 'dp') {
      const rest = specWorld({ ...next, dp: 1 });
      const world = specWorld(prev);
      if (rest > 0 && world % rest === 0) next.dp = world / rest;
    }
    setDraft({ ...draft, specs: { ...draft.specs, [key]: next } });
  };
  const modelGroup = effGroups.find((g) => g.key === 'model');
  const modelSpec = draft.specs.model ?? defaultSpecFor(modelGroup?.cards ?? 1);
  /* Memory: spec mapping (fsdp>1 ~ ZeRO3 sharding; cp folded into activation reduction) */
  const est = memory.estimate(modelSpec, draft.zero);
  const eff = efficiencyEstimate(modelSpec);
  const backend = draft.backend;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-[12px]">
          <Cpu className="size-3.5" /> {t('planner.triggerLabel')}{groups.length > 1 ? t('planner.groupCountSuffix', { n: groups.length }) : ''}
        </Button>
      </DialogTrigger>
      {/* sm: variants must be overridden explicitly (base sm:max-w-lg and max-w-* are at different breakpoints, cn won't cancel them), otherwise the desktop dialog is pinned at 32rem wide and the content breaks out of the background */}
      <DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto sm:max-w-6xl">
        <DialogHeader>
<DialogTitle>
            {model.trim()
              ? t('planner.title', { model: model.trim().split('/').pop() || '' })
              : t('planner.titlePlain')}
          </DialogTitle>
          <DialogDescription>
            {t('planner.desc')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {/* Backend selection: where the vocabulary and flags diverge */}
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              value={backend}
              onChange={(v) => setDraft({ ...draft, backend: v as Backend })}
              options={[
                { value: 'transformers', label: 'transformers（hf）' },
                { value: 'megatron', label: 'megatron' },
              ]}
            />
            <span className="text-muted-foreground text-[11px]">
              {backend === 'transformers'
                ? t('planner.dimsAvailable')
                : t('planner.dimsAll')}
            </span>
            {backend === 'megatron' && <span className="text-amber-600 dark:text-amber-400 text-[11px]">{t('planner.megatronFlag')}</span>}
          </div>

          {/* Two-column body: group controls on the left, GPU interconnect topology on the right (stacked on narrow screens) */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Group list: one control block per group */}
            <div className="min-w-0 space-y-2.5">
              {effGroups.map((g) => {
                const spec = draft.specs[g.key] ?? defaultSpecFor(g.cards);
                const flagText = g.kind === 'vllm'
                  ? `--vllm_data_parallel_size ${draft.vllmDims.dp}${draft.vllmDims.tp > 1 ? ` · --vllm_tensor_parallel_size ${draft.vllmDims.tp}` : ''}${draft.vllmDims.pp > 1 ? ` · --vllm_pipeline_parallel_size ${draft.vllmDims.pp}` : ''}`
                  : `--${g.flag} ${specToString(spec) ?? t('planner.specFlagDefault')}`;
                /* transformers renders only available dims; megatron the full set minus ul - ulysses is transformers-only (device_mesh marks it transformers only) and a dead dim under megatron */
                const dims = DIM_TABLE.filter((d) => (backend === 'megatron' ? d.key !== 'ul' : d.tf));
                /* Derived card count over-budget warning: this group's usage + other groups' usage > card pool */
                const overPool = g.cards * Math.max(1, g.count) + othersCards(g) > pool;
                return (
                  <div key={g.key} className="border-border/60 rounded-lg border p-3" style={{ borderLeft: `3px solid ${g.color}` }}>
                    {/* One-row header: group name + GPU count + description on the left, flag preview on the right (truncated when long, full text on hover) */}
                    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-[13px] font-semibold">{t(g.label)}{g.count > 1 && <span className="text-muted-foreground font-normal"> ×{g.count}</span>}</span>
                        <span className="text-muted-foreground text-[11px]">{t('planner.cardsPerGroup', { n: g.cards })}</span>
                        {g.detail && <span className="text-muted-foreground text-[11px]">{t(g.detail.key, g.detail.vars)}</span>}
                      </div>
                      <code className="bg-muted/60 min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-[11px]" title={flagText}>{flagText}</code>
                    </div>
                    {overPool && <p className="text-destructive mt-1 text-[11px] font-medium">{t('planner.poolOverflow', { total: g.cards * Math.max(1, g.count) + othersCards(g), pool })}</p>}
                    {g.kind === 'vllm' ? (
                      <>
                        <div className="mt-2 grid grid-cols-3 gap-x-3">
                          {/* dp = replica count, i.e. stage width: colocate is hard-bound by the training group's GPU count, standalone sharding by the GPU pool budget */}
                          <DimStepper label={t('planner.dpLabel')} value={draft.vllmDims.dp}
                            max={g.cards === 0
                              ? Math.max(1, Math.floor(actorEffCards / Math.max(1, draft.vllmDims.tp * draft.vllmDims.pp)))
                              : Math.max(1, Math.floor(groupBudget(g) / Math.max(1, draft.vllmDims.tp * draft.vllmDims.pp)))}
                            onChange={(v) => setDraft({ ...draft, vllmDims: { ...draft.vllmDims, dp: v } })} title="vllm_data_parallel_size" />
                          <DimStepper label="tp" value={draft.vllmDims.tp} max={8} onChange={(v) => setDraft({ ...draft, vllmDims: { ...draft.vllmDims, tp: v } })} title={t('planner.tpTitle')} />
                          <DimStepper label="pp" value={draft.vllmDims.pp} max={4} onChange={(v) => setDraft({ ...draft, vllmDims: { ...draft.vllmDims, pp: v } })} title="vllm_pipeline_parallel_size" />
                        </div>
                        <p className="mt-1.5 text-[11px] text-muted-foreground">
                          {g.cards === 0 ? t('planner.colocateNote') : t('planner.engineWorld', { world: engineWorld, cards: g.cards })}
                        </p>
                        {colocateOverflow && g.cards === 0 && (
                          <p className="mt-0.5 text-[11px] font-medium text-destructive">{t('planner.colocateOverflow', { world: engineWorld, cards: actorEffCards })}</p>
                        )}
                        {draft.vllmDims.pp > 1 && (
                          <p className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">{t('planner.vllmPpNote')}</p>
                        )}
                      </>
                    ) : (
                      <div className="mt-2 grid grid-cols-4 gap-x-3 gap-y-1.5">
                        {dims.map((d) => (
                          <DimStepper
                            key={d.key}
                            label={d.label}
                            value={spec[d.key] as number}
                            max={d.key === 'dp' ? Math.max(1, Math.floor(groupBudget(g) / Math.max(1, specWorld({ ...spec, dp: 1 })))) : 64}
                            title={d.rank ? t('planner.dimRankTitle') : t('planner.dimMeshTitle')}
                            onChange={(v) => setSpec(g.key, d.key, v)}
                          />
                        ))}
                        {backend === 'transformers' && g.key === 'model' && (
                          <div className="col-span-2 flex items-center gap-1">
                            <span className="text-muted-foreground w-10 font-mono text-[11px]">ZeRO</span>
                            <SegmentedControl
                              value={String(draft.zero)}
                              onChange={(v) => setDraft({ ...draft, zero: Number(v) as ParallelPlan['zero'] })}
                              options={[0, 1, 2, 3].map((z) => ({ value: String(z), label: String(z) }))}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {effGroups.length === 0 && <p className="text-muted-foreground text-sm">{t('planner.emptyGroups')}</p>}
            </div>

            {/* SVG GPU interconnect topology (horizontal scroll in the container, minWidth no longer breaks the dialog background): takes the derived view and the draft */}
            <div className="min-w-0">
              <div className="text-muted-foreground mb-1 text-[11px] font-medium tracking-[0.08em] uppercase">{t('planner.topologyTitle')}</div>
              <div className="bg-muted/30 overflow-x-auto rounded-lg border p-2">
                <TopologySvg groups={effGroups} plan={draft} cards={cards} totalCards={Math.max(1, totalCards)} />
              </div>
            </div>
          </div>

          {/* VRAM and efficiency */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="text-muted-foreground mb-1 text-[11px] font-medium tracking-[0.08em] uppercase">{t('planner.memTitle')}</div>
              {structureLoading && <div className="text-muted-foreground flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" /> {t('planner.probing')}</div>}
              {structureError && <p className="text-destructive text-sm">{structureError}</p>}
              {est && structure ? (
                <>
                  <div className="flex h-4 w-full overflow-hidden rounded-sm bg-zinc-200 dark:bg-zinc-700">
                    {([
                      [t('planner.memWeights'), est.weights, 'bg-blue-500/80'],
                      [t('planner.memGrads'), est.grads, 'bg-cyan-500/80'],
                      [t('planner.memOptimizer'), est.optimizer, 'bg-violet-500/80'],
                      [t('planner.memActivations'), est.activations, 'bg-amber-500/80'],
                      [t('planner.memFixed'), est.ctx, 'bg-zinc-400/80'],
                    ] as const)
                      .filter(([, b]) => b > 0)
                      .map(([l, b, c]) => <div key={l} className={c} style={{ width: `${(b / est.perCard) * 100}%` }} title={`${l} ${fmtBytes(b)}`} />)}
                  </div>
                  <p className="mt-1.5 text-[12px] leading-5">
                    {t('planner.perCard')} <b className={memory.cardBytes > 0 && est.perCard > memory.cardBytes * 0.95 ? 'text-destructive' : ''}>{fmtBytes(est.perCard)}</b>
                    {memory.cardBytes > 0 && t('planner.ofCard', { size: fmtBytes(memory.cardBytes), label: memory.cardLabel })}
                    <span className="text-muted-foreground">{t('planner.memFootnote', {
                      source: structure.paramsSource === 'config-estimate'
                        ? t('planner.configEstimate')
                        : t('planner.exactParams', { params: fmtParams(structure.params) }),
                    })}</span>
                  </p>
                </>
              ) : (!structureLoading && !structureError && <p className="text-muted-foreground text-sm">{t('planner.memHint')}</p>)}
            </div>
            <div>
              <div className="text-muted-foreground mb-1 text-[11px] font-medium tracking-[0.08em] uppercase">{t('planner.effTitle')}</div>
              <p className="text-[13px] leading-6">
                {t('planner.effSpeedup')} <b>{eff.speedup.toFixed(1)}×</b>
                <span className="text-muted-foreground">{t('planner.effDp', { dp: modelSpec.dp })}</span>
              </p>
              {eff.factors.length === 0
                ? <p className="text-muted-foreground text-[11px]">{t('planner.effPureDp')}</p>
                : eff.factors.map((f) => (
                  <p key={f.label} className="text-[11px] leading-4">
                    <span className="font-mono">{f.label}</span> ×{f.eff.toFixed(2)} <span className="text-muted-foreground">{t(f.note, f.noteVars)}</span>
                  </p>
                ))}
              <p className="text-muted-foreground/70 mt-1 text-[10px]">{t('planner.effNote')}</p>
            </div>
          </div>

          {/* Confirm / cancel: persist the draft or restore (Esc / top-right close behave as cancel) */}
          <div className="border-border/60 flex items-center justify-end gap-2 border-t pt-3">
            {poolOverflow && <p className="text-destructive mr-auto text-[11px] font-medium">{t('planner.poolOverflow', { total: totalEffCards, pool })}</p>}
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>{t('planner.cancelBtn')}</Button>
            <Button size="sm" disabled={!canConfirm} onClick={commit}>{t('planner.confirmBtn')}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
