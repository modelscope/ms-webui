// Copyright (c) ModelScope Contributors. All rights reserved.

/** Shared training form definitions: field list (key = CLI flag name) and code-mode templates. Used by TrainNewPage and the AI prefill tool (create_train), so the AI tool's param schema and the form field keys have a single source. Text fields (label/hint/group) store i18n keys resolved via t() at render time; placeholders mostly show CLI default examples ('0.05', 'bfloat16') verbatim, descriptive text uses placeholderKey. Select option labels are mostly the CLI values themselves (dpo, local): no key when identical across languages, labelKey when translation is needed. */
import type { MessageKey } from '@/i18n';

export type Tuner = 'lora' | 'full' | 'trainable_tokens';

/* v5 exposes only three training commands: sft / pt / rl. dpo, grpo, gkd etc. are not standalone commands but algorithm variants of `swift rl --rl_type <t>` — the 12-value RLConfig.rl_type Literal, shown in three family groups. */
export type TaskType = 'sft' | 'pt' | 'rl';

export const TASK_TYPE_DESC: Record<TaskType, MessageKey> = {
  sft: 'tf.descSft',
  pt: 'tf.descPt',
  rl: 'tf.descRl',
};

export const RL_TYPE_OPTIONS: { group: MessageKey; items: { value: string; label: string; labelKey?: MessageKey }[] }[] = [
  {
    group: 'rlg.offline',
    items: [
      { value: 'dpo', label: 'dpo' },
      { value: 'kto', label: 'kto' },
      { value: 'orpo', label: 'orpo' },
      { value: 'cpo', label: 'cpo' },
      { value: 'simpo', label: 'simpo' },
    ],
  },
  { group: 'rlg.rm', items: [{ value: 'rm', label: 'rm' }] },
  {
    group: 'rlg.online',
    items: [
      { value: 'grpo', label: 'grpo' },
      { value: 'ppo', label: 'ppo' },
      { value: 'rft', label: 'rft', labelKey: 'rlg.rft' },
    ],
  },
  { group: 'rlg.distill', items: [
    { value: 'gkd', label: 'gkd' },
    { value: 'opsd', label: 'opsd' },
    { value: 'mopd', label: 'mopd' },
  ] },
];

/* Online RL families: rollout runs in a separate sampler group (actor/sampler dual-group GPU assignment); offline families (dpo/kto/orpo/cpo/simpo/rm) have no sampler and need a single group. Keep in sync with the online set in swift/dev/cli/rl.py. */
export const ONLINE_RL_TYPES = ['grpo', 'ppo', 'rft', 'gkd', 'opsd', 'mopd'];

/** One important form param: key = CLI flag name (backend params turn into --key value verbatim). wide = full-row long input (system prompt, teacher_model list); the rest go into a three-column grid — numeric params take one cell with the CLI default shown as grey placeholder text, empty means CLI default. kind 'list' = List[str] flag (teacher_model): the value is space-joined into params and the backend splits it back into multiple argv (HfArgumentParser nargs behavior). */
export interface ParamField {
  key: string;
  label: MessageKey;
  hint?: MessageKey;
  /** Input placeholder: mostly CLI default examples ('0.05', 'bfloat16'), kept verbatim */
  placeholder?: string;
  /** i18n key used when the placeholder is descriptive text (takes precedence over placeholder) */
  placeholderKey?: MessageKey;
  kind: 'number' | 'text' | 'bool' | 'list' | 'select' | 'password';
  wide?: boolean;
  /** Options when kind='select'; value is the CLI flag value, label shown verbatim when labelKey is missing */
  options?: { value: string; label: string; labelKey?: MessageKey }[];
}

/* Default server address when training is locked to remote in expo mode (TRAINBENCH_MODE=expo): the expo host never runs training itself and always submits to the remote twinkle-server. */
export const EXPO_SERVER_URL = 'https://www.modelscope.cn/twinkle';

/* Important param list: training params highlighted in legacy docs + high-frequency examples (lora_sft.sh / full/train.sh), shown in four groups. Params not in the list go through the extra args ("will be executed") free-form input. */
export const TRAIN_PARAMS: { group: MessageKey; fields: ParamField[] }[] = [
  {
    group: 'tf.groupRun',
    fields: [
      {
        key: 'mode',
        label: 'tf.mode',
        kind: 'select',
        placeholderKey: 'tf.modePh',
        options: [
          { value: 'local', label: 'local', labelKey: 'tf.optLocal' },
          { value: 'remote', label: 'Twinkle Server' },
          { value: 'ray', label: 'Ray' },
        ],
        hint: 'tf.modeHint',
      },
      /* Run name for the ray tier (twinkle.initialize(name=...), read only when mode=ray at the CLI layer): optional, distinguishes resource ownership of multiple task groups on the same ray cluster; default name when empty. */
      {
        key: 'ray_exp_name',
        label: 'tf.rayExpName',
        kind: 'text',
        placeholderKey: 'tf.rayExpNamePh',
        hint: 'tf.rayExpNameHint',
      },
      {
        key: 'server_base_url',
        label: 'tf.serverUrl',
        kind: 'text',
        wide: true,
        placeholder: 'http://127.0.0.1:8000',
        hint: 'tf.serverUrlHint',
      },
      {
        key: 'server_api_key',
        label: 'tf.token',
        kind: 'password',
        wide: true,
        placeholderKey: 'tf.tokenPh',
        hint: 'tf.tokenHint',
      },
    ],
  },
  {
    group: 'tf.groupSeq',
    fields: [
      { key: 'torch_dtype', label: 'tf.dtype', kind: 'text', placeholder: 'bfloat16' },
      { key: 'max_length', label: 'tf.maxLength', kind: 'number', placeholder: '2048' },
      { key: 'system', label: 'tf.system', kind: 'text', wide: true, placeholderKey: 'tf.systemPh' },
    ],
  },
  {
    group: 'tf.groupData',
    fields: [
      { key: 'streaming', label: 'tf.streaming', kind: 'bool', hint: 'tf.streamingHint' },
      { key: 'lazy_tokenize', label: 'tf.lazyTokenize', kind: 'bool', hint: 'tf.lazyTokenizeHint' },
      { key: 'split_dataset_ratio', label: 'tf.splitRatio', kind: 'number', hint: 'tf.splitRatioHint', placeholder: '0' },
      { key: 'dataset_num_proc', label: 'tf.numProc', kind: 'number', hint: 'tf.numProcHint', placeholder: '1' },
      { key: 'shuffle_buffer_size', label: 'tf.shuffleBuffer', kind: 'number', hint: 'tf.shuffleBufferHint', placeholder: '1000' },
    ],
  },
  {
    group: 'tf.groupHparam',
    fields: [
      { key: 'learning_rate', label: 'tf.lr', kind: 'text', placeholder: 'lora 1e-4 / full 1e-5' },
      { key: 'num_train_epochs', label: 'tf.epochs', kind: 'number', placeholder: '3' },
      { key: 'per_device_train_batch_size', label: 'tf.batch', kind: 'number', placeholder: '1' },
      { key: 'gradient_accumulation_steps', label: 'tf.gradAccum', kind: 'number', placeholder: '16' },
      { key: 'warmup_ratio', label: 'tf.warmup', kind: 'text', placeholder: '0.05' },
      { key: 'packing', label: 'tf.packing', kind: 'bool', hint: 'tf.packingHint' },
    ],
  },
  {
    group: 'tf.groupSave',
    fields: [
      { key: 'save_steps', label: 'tf.saveSteps', kind: 'number', placeholder: '500' },
      { key: 'save_total_limit', label: 'tf.saveLimit', kind: 'number', placeholder: '2' },
      { key: 'logging_steps', label: 'tf.logSteps', kind: 'number', placeholder: '5' },
    ],
  },
];

/** Common LoRA target-module presets (base candidates for the "target modules" picker): all-linear is swift's default (auto-selects all linear layers by structure); the rest are attention/FFN projection names of mainstream transformers. Presets are shortcuts, not a whitelist — detected structures and arbitrary hand-typed names both work. */
export const COMMON_TARGET_MODULES = [
  'all-linear',
  'q_proj', 'k_proj', 'v_proj', 'o_proj',
  'gate_proj', 'up_proj', 'down_proj',
  'in_proj', 'out_proj',
];

/** LoRA-specific params (shown when tuner=lora; the tuner field maps to the dev-side `--tuner`) */
export const LORA_PARAMS: ParamField[] = [
  { key: 'lora_rank', label: 'tf.loraRank', kind: 'number', placeholder: '8' },
  { key: 'lora_alpha', label: 'tf.loraAlpha', kind: 'number', placeholder: '32' },
  { key: 'target_modules', label: 'tf.targetModules', kind: 'text', wide: true, hint: 'tf.targetModulesHint', placeholderKey: 'tf.targetModulesPh' },
];

/* Online RL (grpo/ppo/rft) reward channels and sampling-engine knobs. At least one reward channel is a hard CLI validation rule (ValueError without one). vllm_gpu_memory_utilization is a first-class knob in colocate mode (the default 0.9 starves training memory). generation_batch_size controls the prompt count per rollout batch — the framework derives it from the training batch (spanning several optimizer steps) and it must never fall back to one batch over the whole dataset (seen: 5000 rows x8 samples in the first batch, hours of generation with zero training logs, looking hung). Values mix rule names and model ids (space-separated List); weights/companion fields (orm_weights, adapters) are long-tail and go through extra args. */
export const ONLINE_RL_PARAMS: ParamField[] = [
  { key: 'orm', label: 'tf.orm', kind: 'list', wide: true, hint: 'tf.ormHint', placeholderKey: 'tf.ormPh' },
  { key: 'prm', label: 'tf.prm', kind: 'list', wide: true, hint: 'tf.prmHint', placeholderKey: 'tf.prmPh' },
  { key: 'vllm_gpu_memory_utilization', label: 'tf.vllmGpuMem', kind: 'number', hint: 'tf.vllmGpuMemHint', placeholder: '0.9' },
  { key: 'generation_batch_size', label: 'tf.genBatch', kind: 'number', hint: 'tf.genBatchHint', placeholderKey: 'tf.genBatchPh' },
];

/* Per-algorithm RL params (RLConfig section mirror, key = flag name). Only the top knobs of each section that visibly change behavior; long-tail (CHORD, f-divergence, importance-sampling layers, etc.) goes through the extra args ("will be executed"). Two structural facts: opsd is self-distillation (teacher = the policy's own privileged prompt view), has no teacher_model and rejects beta; teacher_model exists only for gkd (exactly one) and mopd (multiple). */
export const RL_PARAMS: Record<string, ParamField[]> = {
  dpo: [
    { key: 'beta', label: 'tf.beta', kind: 'number', hint: 'tf.betaHint', placeholder: '0.1' },
    { key: 'label_smoothing', label: 'tf.labelSmoothing', kind: 'number', placeholder: '0' },
    { key: 'rpo_alpha', label: 'tf.rpoAlpha', kind: 'number', hint: 'tf.rpoAlphaHint', placeholderKey: 'tf.offPh' },
    { key: 'ref_model', label: 'tf.refModel', kind: 'text', wide: true, hint: 'tf.refModelHint', placeholderKey: 'tf.refModelPh' },
  ],
  kto: [
    { key: 'beta', label: 'tf.beta', kind: 'number', placeholder: '0.1' },
    { key: 'desirable_weight', label: 'tf.desirableW', kind: 'number', placeholder: '1' },
    { key: 'undesirable_weight', label: 'tf.undesirableW', kind: 'number', placeholder: '1' },
    { key: 'ref_model', label: 'tf.refModel', kind: 'text', wide: true, placeholderKey: 'tf.refModelPh' },
  ],
  orpo: [
    { key: 'beta', label: 'tf.orpoBeta', kind: 'number', placeholder: '1' },
    { key: 'ref_model', label: 'tf.refModel', kind: 'text', wide: true, placeholderKey: 'tf.refModelPh' },
  ],
  cpo: [
    { key: 'beta', label: 'tf.beta', kind: 'number', placeholder: '0.1' },
    { key: 'cpo_alpha', label: 'tf.cpoAlpha', kind: 'number', placeholder: '1' },
    { key: 'simpo_gamma', label: 'tf.simpoGamma', kind: 'number', placeholder: '1' },
    { key: 'ref_model', label: 'tf.refModel', kind: 'text', wide: true, placeholderKey: 'tf.refModelPh' },
  ],
  simpo: [
    { key: 'simpo_gamma', label: 'tf.targetMargin', kind: 'number', placeholder: '1' },
    { key: 'cpo_alpha', label: 'tf.cpoAlpha', kind: 'number', placeholder: '1' },
  ],
  rm: [
    { key: 'center_rewards_coefficient', label: 'tf.centerRewards', kind: 'number', hint: 'tf.centerRewardsHint', placeholderKey: 'tf.offPh' },
    { key: 'ref_model', label: 'tf.refModel', kind: 'text', wide: true, placeholderKey: 'tf.refModelPh' },
  ],
  ppo: [
    { key: 'num_ppo_epochs', label: 'tf.ppoEpochs', kind: 'number', placeholder: '4' },
    { key: 'kl_coef', label: 'tf.klCoef', kind: 'number', placeholder: '0.05' },
    { key: 'cliprange', label: 'tf.cliprange', kind: 'number', placeholder: '0.2' },
    { key: 'vf_coef', label: 'tf.vfCoef', kind: 'number', placeholder: '0.1' },
    { key: 'max_completion_length', label: 'tf.maxCompletion', kind: 'number', placeholder: '512' },
  ],
  grpo: [
    { key: 'num_generations', label: 'tf.numGenerations', kind: 'number', hint: 'tf.numGenerationsHint', placeholder: '8' },
    { key: 'epsilon', label: 'tf.epsilon', kind: 'number', placeholder: '0.2' },
    { key: 'advantage_estimator', label: 'tf.advantageEstimator', kind: 'text', hint: 'tf.advantageEstimatorHint', placeholder: 'grpo' },
    { key: 'num_iterations', label: 'tf.numIterations', kind: 'number', placeholder: '1' },
    { key: 'max_completion_length', label: 'tf.maxCompletion', kind: 'number', placeholder: '512' },
  ],
  rft: [
    { key: 'rft_num_samples', label: 'tf.rftNumSamples', kind: 'number', hint: 'tf.rftNumSamplesHint', placeholderKey: 'tf.rftNumSamplesPh' },
    { key: 'rft_select', label: 'tf.rftSelect', kind: 'text', hint: 'tf.rftSelectHint', placeholder: 'best_of_n' },
    { key: 'rft_threshold', label: 'tf.rftThreshold', kind: 'number', hint: 'tf.rftThresholdHint', placeholder: '0' },
    { key: 'rft_iterations', label: 'tf.rftIterations', kind: 'number', hint: 'tf.rftIterationsHint', placeholder: '1' },
  ],
  gkd: [
    { key: 'teacher_model', label: 'tf.teacherModel', kind: 'list', wide: true, hint: 'tf.teacherModelHint' },
    { key: 'distill_temperature', label: 'tf.distillTemp', kind: 'number', hint: 'tf.distillTempHint', placeholder: '0.9' },
    { key: 'sft_alpha', label: 'tf.sftAlpha', kind: 'number', hint: 'tf.sftAlphaHint', placeholder: '0' },
    { key: 'lmbda', label: 'tf.lmbda', kind: 'number', hint: 'tf.lmbdaHint', placeholder: '0.5' },
    { key: 'offload_teacher_model', label: 'tf.offloadTeacher', kind: 'bool', hint: 'tf.offloadTeacherHint' },
  ],
  opsd: [
    { key: 'distill_temperature', label: 'tf.distillTemp', kind: 'number', placeholder: '0.9' },
    { key: 'lmbda', label: 'tf.lmbda', kind: 'number', hint: 'tf.opsdLmbdaHint', placeholder: '1' },
    { key: 'opsd_reverse', label: 'tf.opsdReverse', kind: 'bool', hint: 'tf.opsdReverseHint', placeholder: '' },
  ],
  mopd: [
    { key: 'teacher_model', label: 'tf.teacherModels', kind: 'list', wide: true, hint: 'tf.teacherModelsHint' },
    { key: 'teacher_weights', label: 'tf.teacherWeights', kind: 'text', wide: true, hint: 'tf.teacherWeightsHint', placeholderKey: 'tf.teacherWeightsPh' },
    { key: 'auxiliary_placement', label: 'tf.auxPlacement', kind: 'text', hint: 'tf.auxPlacementHint', placeholder: 'pack' },
    { key: 'distill_temperature', label: 'tf.distillTemp', kind: 'number', placeholder: '0.9' },
    { key: 'offload_teacher_model', label: 'tf.offloadTeacher', kind: 'bool', hint: 'tf.offloadTeacherHint' },
  ],
};

export const ALL_PARAMS = [...TRAIN_PARAMS.flatMap((g) => g.fields), ...LORA_PARAMS, ...Object.values(RL_PARAMS).flat(), ...ONLINE_RL_PARAMS];

/* Full set of ParamFields active in the current shape (same source as the page's param-section render conditions): task_type=rl adds the algorithm section, online families add the reward-channel section, tuner=lora adds the LoRA section. AI-proposal validation and final command-assembly filtering both rely on it — "active" and "visible/editable on the page" are the same concept and must not be judged in two places. */
export function paramFieldsFor(taskType: TaskType, rlType: string, tuner: Tuner): ParamField[] {
  const online = taskType === 'rl' && ONLINE_RL_TYPES.includes(rlType);
  return [
    ...TRAIN_PARAMS.flatMap((g) => g.fields),
    ...(tuner === 'lora' ? LORA_PARAMS : []),
    ...(taskType === 'rl' ? (RL_PARAMS[rlType] ?? []) : []),
    ...(online ? ONLINE_RL_PARAMS : []),
  ];
}

/* Keys of all conditionally active fields (RL algorithms ∪ online families ∪ LoRA): params KV persists across shape switches (values are not cleared when fields disappear), so at command assembly keys in this set that are not in the active set are dropped — otherwise stale flags reach the command line and get rejected by the CLI or silently lose their meaning. */
export const SCOPED_PARAM_KEYS: ReadonlySet<string> = new Set([
  ...Object.values(RL_PARAMS).flat().map((f) => f.key),
  ...ONLINE_RL_PARAMS.map((f) => f.key),
  ...LORA_PARAMS.map((f) => f.key),
]);

/* Union of all RL algorithm-specific fields (deduped by key across algorithms, holders of same-named keys merged): the AI-writable field set is always the full union so the model sees every key in any turn; each key's activation is decided by its holder set (beta belongs to dpo/kto/orpo/cpo, num_generations only to grpo). */
export const RL_PARAM_UNION: { field: ParamField; algos: string[] }[] = (() => {
  const byKey = new Map<string, { field: ParamField; algos: Set<string> }>();
  for (const [algo, list] of Object.entries(RL_PARAMS)) {
    for (const f of list) {
      const entry = byKey.get(f.key) ?? { field: f, algos: new Set<string>() };
      entry.algos.add(algo);
      byKey.set(f.key, entry);
    }
  }
  return [...byKey.values()].map(({ field, algos }) => ({ field, algos: [...algos] }));
})();
