// Copyright (c) ModelScope Contributors. All rights reserved.

/** Placement planner for actor/sampler dual groups in online RL (grpo/ppo/rft/gkd/opsd/mopd). This component only handles the placement shape (colocate / disaggregated) with count checks and summaries for the segment string; per-group card count stepping lives in the 'GPUs and sharding groups' dialog (writing back the segment string), as does intra-group parallelism (spec / vllm engine shape). Placement semantics follow swift plan_device_groups: with colocate the sample group time-shares the training group's cards (CLI default); with disaggregated placement each group's ranks are contiguous and disjoint, requiring an explicit --sampler_mode disaggregated. */
import { Field, SegmentedControl } from '@/components/FormField';
import { useT, type MessageKey } from '@/i18n';

/* Pure functions take the translate function: error texts contain interpolation and cannot be deferred to the render site */
type TFn = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** Form state: groups is the raw comma-separated string; parsing lives in the derived function (single source of truth) */
export interface RlPlacement {
  placement: 'disaggregated' | 'colocate';
  groups: string;
}

export interface RlPlacementInfo {
  valid: boolean;
  error?: string;
  actorCards: number;
  samplerCards: number;
  /** Cards per segment from segment 3 on (auxiliary group width); empty array = no auxiliary groups */
  auxSegments: number[];
  auxCards: number;
  totalCards: number;
}

/** Teacher shape constraint: gkd/opsd exactly 0/1 teacher; mopd has K (--teacher_model count) */
export interface RlTeacherOpts {
  /** Teacher count: mopd takes the teacher_model count; gkd/opsd is 1 when a teacher is set; other algorithms 0 */
  teacherCount?: number;
  /** Only the distill family (gkd/opsd/mopd) plans auxiliary groups per teacher */
  teacherRequired?: boolean;
}

export function parseRlPlacement(
  value: RlPlacement,
  totalGpus: number,
  opts: RlTeacherOpts = {},
  t: TFn,
): RlPlacementInfo {
  const empty: RlPlacementInfo = {
    valid: false, actorCards: 0, samplerCards: 0, auxSegments: [], auxCards: 0, totalCards: 0,
  };
  if (totalGpus <= 0) return { ...empty, error: t('rl.errPool') };
  const raw = value.groups.split(',').map((s) => s.trim()).filter(Boolean);
  if (raw.length === 0) return { ...empty, error: t('rl.errFill') };
  const segments: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const n = Number(raw[i]);
    if (!Number.isInteger(n) || n < 1) return { ...empty, error: t('rl.errSeg', { i: i + 1, v: raw[i] }) };
    segments.push(n);
  }
  if (value.placement === 'disaggregated' && segments.length < 2) {
    return { ...empty, error: t('rl.errNeedTwo') };
  }
  const actorCards = segments[0];
  /* colocate: the sampler overlays the training cards (separate rank space, no segment of its own); auxiliary groups still take one segment each - matching plan_device_groups, which appends disjoint ranks for them under both placements */
  const samplerCards = value.placement === 'disaggregated' ? (segments[1] ?? 0) : 0;
  const auxSegments = value.placement === 'disaggregated' ? segments.slice(2) : segments.slice(1);
  /* Auxiliary segment <-> teacher count relation (spec is a single value shared by all teachers; spread requires equal widths and segment count = teacher count) */
  if (auxSegments.length > 0 && opts.teacherRequired) {
    const k = opts.teacherCount ?? 0;
    if (k === 0) {
      return { ...empty, actorCards, error: t('rl.errTeacherMissing') };
    }
    if (k === 1 && auxSegments.length > 1) {
      return { ...empty, actorCards, error: t('rl.errTeacherSingle') };
    }
    if (k >= 2 && auxSegments.length >= 2) {
      if (new Set(auxSegments).size !== 1) {
        return { ...empty, actorCards, error: t('rl.errTeacherUneven') };
      }
      if (auxSegments.length !== k) {
        return { ...empty, actorCards, error: t('rl.errTeacherCount', { n: auxSegments.length, k }) };
      }
    }
  }
  const auxCards = auxSegments.reduce((a, b) => a + b, 0);
  const totalCards = actorCards + samplerCards + auxCards;
  if (totalCards > totalGpus) {
    return { ...empty, actorCards, error: t('rl.errOverBudget', { total: totalCards, pool: totalGpus }) };
  }
  return { valid: true, actorCards, samplerCards, auxSegments, auxCards, totalCards };
}

export function RlGpuPlanner({
  totalGpus,
  value,
  onChange,
  teacherOpts,
  expectedSegments,
}: {
  totalGpus: number;
  value: RlPlacement;
  onChange: (v: RlPlacement) => void;
  /** Teacher shape passed in by the distill family; default = non-teacher algorithms (auxiliary segments only checked for card usage) */
  teacherOpts?: RlTeacherOpts;
  /** Expected segment count derived by the planner dialog from algorithm/fields (2 + sum of auxiliary groups); prompts to align on mismatch */
  expectedSegments?: number;
}) {
  const { t } = useT();
  const info = parseRlPlacement(value, totalGpus, teacherOpts, t);
  /* Physical segment count (what the user must fill): colocate = 1 training segment + auxiliary segments; disaggregated = training + sample + auxiliary segments */
  const segmentCount = info.valid ? (value.placement === 'colocate' ? 1 : 2) + info.auxSegments.length : 0;
  const mismatch = info.valid && expectedSegments !== undefined && segmentCount !== expectedSegments;
  return (
    <div className="bg-muted/40 border-border/60 space-y-3 rounded-lg border p-3.5">
      <div className="text-muted-foreground/80 text-[11px] font-medium tracking-[0.08em] uppercase">
        {t('rl.title')}
      </div>
      <Field label={t('rl.placement')} hint={t('rl.placementHint')}>
        <SegmentedControl
          value={value.placement}
          onChange={(v) => onChange({ ...value, placement: v as RlPlacement['placement'] })}
          options={[
            { value: 'disaggregated', label: t('rl.disaggregated') },
            { value: 'colocate', label: t('rl.colocate') },
          ]}
        />
      </Field>
      <p className="text-muted-foreground text-[11px]">{t('rl.cardsMovedNote')}</p>
      {info.valid ? (
        <p className="text-muted-foreground text-[12px] leading-5">
          {value.placement === 'colocate' ? (
            <>
              {t('rl.summaryCo', { actor: info.actorCards })}
              {info.auxCards > 0 && t('rl.summaryAuxCo', { n: info.auxSegments.length, cards: info.auxCards })}
            </>
          ) : (
            <>
              {t('rl.summaryDis', { actor: info.actorCards, last: info.actorCards - 1, sampler: info.samplerCards, from: info.actorCards, to: info.actorCards + info.samplerCards - 1 })}
              {info.auxCards > 0 && t('rl.summaryAux', { n: info.auxSegments.length, cards: info.auxCards })}
              {t('rl.summaryTotal', { total: info.totalCards, pool: totalGpus })}
            </>
          )}
          {mismatch && (
            <span className="text-destructive block">{t('rl.mismatch', { n: segmentCount, expected: expectedSegments })}</span>
          )}
        </p>
      ) : (
        <p className="text-destructive text-[12px] leading-5">{info.error}</p>
      )}
    </div>
  );
}
