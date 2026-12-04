// Copyright (c) ModelScope Contributors. All rights reserved.

/** Pure-function layer of the parallel planner: DeviceMesh spec dimension model (vocabulary aligned with twinkle parse_spec), group-list derivation by algorithm/form fields (aligned with each recipe's group_requests), plan state -> CLI flag conversion, and a textbook theoretical-efficiency rough estimate. Scope: this layer decides intra-group sharding (spec dims); per-group card count is no longer a separate input but a derived value: per-group cards = product of that group's spec rank dims (sampler group = vllm engine world), and the segment string is generated from plan state by deriveSegments. Only dp/fsdp/tp/pp/cp occupy rank dims (world = product of the five, must exactly equal the group's card count, matching from_spec(spec, world_size=nproc)'s reshape check); ep/etp/vpp/ul/sp are mesh-attribute dims that don't occupy rank. Backend vocabulary: transformers consumes dp/fsdp/ep/ul, tp/pp/cp/etp/vpp/sp are megatron-only; ul (ulysses) is transformers-only (marked transformers only in device_mesh) and hidden under the megatron backend. */
import type { RlPlacement, RlPlacementInfo } from './RlGpuPlanner';
import type { MessageKey } from '@/i18n';

export type Backend = 'transformers' | 'megatron';

export interface SpecDims {
  dp: number;
  fsdp: number;
  tp: number;
  pp: number;
  cp: number;
  ep: number;
  etp: number;
  epfsdp: number;
  vpp: number;
  ul: number;
  sp: boolean;
}

export const DEFAULT_SPEC: SpecDims = { dp: 1, fsdp: 1, tp: 1, pp: 1, cp: 1, ep: 1, etp: 1, epfsdp: 1, vpp: 1, ul: 1, sp: false };

/** Dimension vocabulary: key, display name, whether it occupies a rank dim, transformers availability, whether it's a boolean flag */
export const DIM_TABLE: ReadonlyArray<{
  key: keyof SpecDims;
  label: string;
  rank: boolean;
  tf: boolean;
  bool?: boolean;
}> = [
  { key: 'dp', label: 'dp', rank: true, tf: true },
  { key: 'fsdp', label: 'fsdp', rank: true, tf: true },
  { key: 'tp', label: 'tp', rank: true, tf: false },
  { key: 'pp', label: 'pp', rank: true, tf: false },
  { key: 'cp', label: 'cp', rank: true, tf: false },
  { key: 'ep', label: 'ep', rank: false, tf: true },
  { key: 'ul', label: 'ul', rank: false, tf: true },
  { key: 'etp', label: 'etp', rank: false, tf: false },
  { key: 'epfsdp', label: 'epfsdp', rank: false, tf: false },
  { key: 'vpp', label: 'vpp', rank: false, tf: false },
  { key: 'sp', label: 'sp', rank: false, tf: false, bool: true },
];

export function specWorld(s: SpecDims): number {
  return s.dp * s.fsdp * s.tp * s.pp * s.cp;
}

/** Spec string (only non-default dims, fixed order); all-default returns null (equals the CLI default, no flag generated) */
export function specToString(s: SpecDims): string | null {
  const parts: string[] = [];
  for (const d of DIM_TABLE) {
    const v = s[d.key];
    if (d.bool) {
      if (v === true) parts.push(d.label);
    } else if (typeof v === 'number' && v > 1) {
      parts.push(`${d.label}${v}`);
    }
  }
  return parts.length ? parts.join('_') : null;
}

/** Pure DP (dp=world, rest default): equivalent to the CLI default of not passing a spec */
export function isDefaultSpec(s: SpecDims, world: number): boolean {
  return specToString(s) === null || (s.dp === world && specToString({ ...s, dp: 1 }) === null);
}

/** Group card count -> default spec filling world (dp absorbs all cards) */
export function defaultSpecFor(cards: number): SpecDims {
  return { ...DEFAULT_SPEC, dp: Math.max(1, cards) };
}

/* ---------- Group-list derivation (aligned with each recipe's group_requests) ---------- */

export type GroupKind = 'mesh' | 'vllm';

export interface PlannerGroup {
  /** Group identity key: model/sampler/teacher/ref/orm/prm (groups with the same key share one spec) */
  key: string;
  label: MessageKey;
  /** Source description (i18n key + interpolation vars; t() at the render site) */
  detail?: { key: MessageKey; vars?: Record<string, string | number> };
  /** Number of groups sharing the spec (mopd spread = K, orm model count = N; otherwise 1) */
  count: number;
  /** Cards per group (total card count for vllm groups) */
  cards: number;
  /** Spec shape: mesh -> *parallel_spec string; vllm -> engine int flag */
  kind: GroupKind;
  /** Flag name for the mesh shape (without the -- prefix) */
  flag?: string;
  /** Topology-view group color */
  color: string;
}

const GROUP_COLORS = {
  model: '#2563eb',
  sampler: '#059669',
  teacher: '#7c3aed',
  ref: '#ea580c',
  orm: '#db2777',
  prm: '#0891b2',
} as const;

export interface DeriveGroupsInput {
  taskType: 'sft' | 'pt' | 'rl';
  /** Online algorithm name (when taskType=rl) */
  rlType?: string;
  tuner: 'lora' | 'full' | 'trainable_tokens';
  params: Record<string, string | number | boolean>;
  /** Policy model id: when teacher = student + adapter family, the CLI derivation clears teacher (self-distillation reuses the policy actor, no group; aligned with _teacher_use_disable_adapter); by default this check is skipped */
  model?: string;
  /** Card pool for sft/pt (= training group card count) */
  nproc: number;
  /** Parsed dual-group GPU assignment for rl (online algorithms) */
  rlInfo?: RlPlacementInfo;
  /** Registered orm/prm rule names (probe endpoint; decides whether an entry is a rule name (no group) or a model id (occupies a group)) */
  ormRules?: string[];
  prmRules?: string[];
}

function modelIdCount(value: unknown, rules: string[]): number {
  if (typeof value !== 'string') return 0;
  return value.trim().split(/\s+/).filter(Boolean).filter((item) => !rules.includes(item)).length;
}

/** Group list: the training group always exists; rl online adds the sampler group (always, vllm shape) and auxiliary groups. Auxiliary order matches the recipe's group_requests (grpo: ref->teacher->orm->prm; distill: teacher). Groups with count>1 take count segments in 'cards per group' (one shared single-value spec, equal-width segments). Under colocate the sampler group can still tune the engine shape (overlaid on training cards). */
export function deriveGroups(input: DeriveGroupsInput): PlannerGroup[] {
  const { taskType, tuner, params } = input;
  if (taskType !== 'rl') {
    return [{ key: 'model', label: 'planner.groupModel', count: 1, cards: Math.max(1, input.nproc), kind: 'mesh', flag: 'parallel_spec', color: GROUP_COLORS.model }];
  }
  const rl = input.rlInfo;
  const online = input.rlType !== undefined;
  const rlType = input.rlType!;
  if (!online || !rl) {
    /* Non-online RL (sft/pt/offline preference optimization): a single training group owning the whole pool */
    return [{ key: 'model', label: 'planner.groupModel', count: 1, cards: Math.max(1, input.nproc), kind: 'mesh', flag: 'parallel_spec', color: GROUP_COLORS.model }];
  }
  const groups: PlannerGroup[] = [
    {
      key: 'model', label: 'planner.groupModel', count: 1, cards: rl.actorCards, kind: 'mesh',
      flag: 'parallel_spec', color: GROUP_COLORS.model,
      /* PPO's value critic trains in the same group and cards as the policy (initialize_ppo_cluster: shared 'model' group, same slice_dp, no separate group or extra cards). Display annotation only, no independent spec. */
      detail: rlType === 'ppo' ? { key: 'planner.groupCritic' } : undefined,
    },
  ];
  /* The sampler group always exists (cards=0 under colocate: overlaid on training cards, engine shape still tunable) */
  groups.push({
    key: 'sampler', label: 'planner.groupSampler', detail: { key: 'planner.groupSamplerDetail' }, count: 1,
    cards: rl.samplerCards, kind: 'vllm', color: GROUP_COLORS.sampler,
  });
  const auxSegments = rl.auxSegments;
  let seg = 0;
  const takeCards = (): number => {
    const c = auxSegments[seg] ?? 0;
    seg += 1;
    return Math.max(1, c);
  };
  const ormRules = input.ormRules ?? [];
  const prmRules = input.prmRules ?? [];
  /* grpo/ppo: ref group first (matching the order of grpo_group_requests/ppo_group_requests). Predicate aligned with the recipe's disable branch: when tuner_config exists (lora/trainable_tokens) and ref_adapters/sync_ref_model isn't set, the policy actor is reused and no group is created (the form has neither field, so tuner==trainable_tokens also creates none); PPO always anchors KL, so full-parameter always creates the group without beta/ref_model. grpo additionally requires beta>0 and calculate_KL not false; both are long-tail outside the form (merged into params via the extra-args whitelist), same creation behavior as CLI users passing --beta/--ref_model. */
  if (rlType === 'grpo' || rlType === 'ppo') {
    const fullParam = tuner === 'full';
    const klOff = String(params.calculate_KL ?? '').trim().toLowerCase() === 'false';
    const hasRef = rlType === 'ppo'
      ? fullParam
      : fullParam && !klOff && Boolean(params.ref_model) && Number(params.beta ?? 0) > 0;
    if (hasRef) {
      groups.push({ key: 'ref', label: 'planner.groupRef', detail: { key: 'planner.groupRefDetail' }, count: 1, cards: takeCards(), kind: 'mesh', flag: 'ref_parallel_spec', color: GROUP_COLORS.ref });
    }
  }
  /* Teacher group (aligned with distill_group_requests and grpo's RLSD/SDAR teacher): when teacher = student itself + adapter family, the CLI derivation clears teacher (self-distillation reuses the policy actor) and no group is created; mopd uses the auxiliary_placement parameter to decide spread (K groups, one segment each) or pack (default, 1 group); gkd/opsd/grpo exactly 1 group (CLI single_teacher_id is exactly one). teacher_model enters via the form (gkd/mopd fields) or the extra-args whitelist. */
  const teacherList = typeof params.teacher_model === 'string' && params.teacher_model.trim()
    ? params.teacher_model.trim().split(/\s+/).filter(Boolean)
    : [];
  const selfDistill = teacherList.length === 1 && input.model !== undefined
    && teacherList[0] === input.model.trim() && tuner !== 'full';
  const teacherCount = teacherList.length > 0 && !selfDistill
    ? (rlType === 'mopd' ? teacherList.length : 1)
    : 0;
  const spread = rlType === 'mopd'
    && String(params.auxiliary_placement ?? '').trim().toLowerCase() === 'spread';
  if (teacherCount > 0) {
    groups.push({
      key: 'teacher', label: 'planner.groupTeacher',
      detail: rlType === 'mopd'
        ? { key: spread ? 'planner.teacherSpread' : 'planner.teacherPack', vars: { count: teacherCount } }
        : { key: 'planner.teacherSingle' },
      count: spread ? teacherCount : 1, cards: takeCards(), kind: 'mesh', flag: 'teacher_parallel_spec', color: GROUP_COLORS.teacher,
    });
    if (spread) seg += teacherCount - 1; /* Each of spread's K segments takes one (first segment already taken) */
  }
  /* Reward channels: one group per orm model id (shared orm_parallel_spec); a single prm group. Only grpo/ppo consume the prm channel (rft_group_requests has no prm and the CLI rejects it fail-loud). */
  const ormModels = modelIdCount(params.orm, ormRules);
  if (ormModels > 0) {
    groups.push({ key: 'orm', label: 'planner.groupOrm', detail: { key: 'planner.ormDetail', vars: { count: ormModels } }, count: ormModels, cards: takeCards(), kind: 'mesh', flag: 'orm_parallel_spec', color: GROUP_COLORS.orm });
    seg += ormModels - 1;
  }
  const prmModels = (rlType === 'grpo' || rlType === 'ppo') ? modelIdCount(params.prm, prmRules) : 0;
  if (prmModels > 0) {
    groups.push({ key: 'prm', label: 'planner.groupPrm', detail: { key: 'planner.prmDetail' }, count: 1, cards: takeCards(), kind: 'mesh', flag: 'prm_parallel_spec', color: GROUP_COLORS.prm });
  }
  return groups;
}

/* ---------- Plan state -> CLI flags ---------- */

export interface ParallelPlan {
  backend: Backend;
  /** Dims per spec group (group key -> spec); vllm groups go through vllmDims */
  specs: Record<string, SpecDims>;
  /** Sampler group engine shape (vLLM int flags) */
  vllmDims: { dp: number; tp: number; pp: number };
  /** ZeRO stage on the transformers backend (for memory; megatron uses the fsdp dim) */
  zero: 0 | 1 | 2 | 3;
}

export function defaultPlan(): ParallelPlan {
  return { backend: 'transformers', specs: {}, vllmDims: { dp: 1, tp: 1, pp: 1 }, zero: 0 };
}

/** Plan -> CLI flags (command preview and submission share this source). Defaults generate no flag: the transformers backend doesn't pass --backend (hf default), pure DP passes no spec, all-1 vllm passes no engine flag. */
export function planFlags(plan: ParallelPlan, groups: PlannerGroup[]): Record<string, string | number> {
  const flags: Record<string, string | number> = {};
  if (plan.backend === 'megatron') flags.backend = 'megatron';
  for (const g of groups) {
    if (g.kind === 'vllm') {
      const { dp, tp, pp } = plan.vllmDims;
      if (dp > 1) flags.vllm_data_parallel_size = dp;
      if (tp > 1) flags.vllm_tensor_parallel_size = tp;
      if (pp > 1) flags.vllm_pipeline_parallel_size = pp;
      continue;
    }
    if (g.key === 'model' && g.cards <= 1) continue;
    const spec = plan.specs[g.key];
    if (!spec) continue;
    const s = specToString(spec);
    if (s && g.flag) flags[g.flag] = s;
  }
  return flags;
}

/* ---------- Group card-count derivation (auto worldsize: cards = product of spec rank dims) ---------- */

/** Group key -> segment-string index: model is segment 0; sampler takes a segment only when disaggregated (colocate overlays training cards, no segment); auxiliary groups expand per count (spread teachers / multiple orm, one segment each) */
export function groupSegments(groups: PlannerGroup[], placement: RlPlacement['placement']): Record<string, number[]> {
  const map: Record<string, number[]> = {};
  let seg = 0;
  for (const g of groups) {
    if (g.key === 'model') {
      map.model = [seg++];
    } else if (g.key === 'sampler') {
      map.sampler = placement === 'disaggregated' ? [seg++] : [];
    } else {
      map[g.key] = Array.from({ length: Math.max(1, g.count) }, () => seg++);
    }
  }
  return map;
}

/** Plan + group list -> segment string: the sole derivation source of per-group card counts (written back to RlGpuPlanner on modal confirm). Each segment = product of that group's spec rank dims; specs default = pure DP, card counts keep the allocation from the group list; sampler group = vllm engine world; groups with count>1 (spread teachers / multiple orm) have equal-width segments (one shared single-value spec). */
export function deriveSegments(
  plan: ParallelPlan,
  groups: PlannerGroup[],
  placement: RlPlacement['placement'],
): string {
  const segMap = groupSegments(groups, placement);
  const out: number[] = [];
  for (const g of groups) {
    const segs = segMap[g.key] ?? [];
    if (g.key === 'sampler') {
      if (segs.length > 0) out.push(plan.vllmDims.dp * plan.vllmDims.tp * plan.vllmDims.pp);
      continue;
    }
    const spec = plan.specs[g.key] ?? defaultSpecFor(g.cards);
    for (let i = 0; i < segs.length; i++) out.push(specWorld(spec));
  }
  return out.join(',');
}

/* ---------- Theoretical-efficiency rough estimate (textbook, not measured) ---------- */

export interface EfficiencyFactor {
  label: string;
  /** Efficiency factor of this dim (0-1); overall speedup = dp x product of factors */
  eff: number;
  note: MessageKey;
  /** Interpolation vars for note (e.g. m = micro-batch count for pp bubble); t(note, noteVars) at the render site */
  noteVars?: Record<string, string | number>;
}

export function efficiencyEstimate(spec: SpecDims, microBatches = 4): { speedup: number; factors: EfficiencyFactor[] } {
  const factors: EfficiencyFactor[] = [];
  if (spec.tp > 1) {
    factors.push({ label: `tp=${spec.tp}`, eff: 1 / (1 + 0.08 * (spec.tp - 1)), note: 'planner.effTpNote' });
  }
  if (spec.pp > 1) {
    const bubble = (spec.pp - 1) / (microBatches + spec.pp - 1);
    factors.push({ label: `pp=${spec.pp}`, eff: 1 - bubble, note: 'planner.effPpNote', noteVars: { m: microBatches } });
  }
  if (spec.cp > 1) {
    factors.push({ label: `cp=${spec.cp}`, eff: 1 / (1 + 0.05 * (spec.cp - 1)), note: 'planner.effCpNote' });
  }
  if (spec.fsdp > 1) {
    factors.push({ label: `fsdp=${spec.fsdp}`, eff: 0.95, note: 'planner.effFsdpNote' });
  }
  const speedup = spec.dp * factors.reduce((acc, f) => acc * f.eff, 1);
  return { speedup, factors };
}
