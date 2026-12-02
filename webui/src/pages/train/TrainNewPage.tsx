import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Zap } from 'lucide-react';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import { EMPTY_GPU_SELECTION, GpuPicker, type GpuSelection } from '@/components/GpuPicker';
import { SearchSelect, TagInput, type SearchOption } from '@/components/SearchSelect';
import type { ConfigField } from '@/components/PageAssistant';
import { Field, FieldStack, NumberInput, SegmentedControl, SelectInput } from '@/components/FormField';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/theme/modules';
import { listCatalog, modelOption, datasetOption, listCkptCatalog, ckptOption, useCkptModelField, type CatalogEntry } from '@/api/catalog';
import { listPlugins } from '@/api/plugins';
import { listTrains, startTrain, type TrainTaskInfo, fetchDatasetPreview, fetchModelStructure, listOrmRules, type DatasetPreviewRow, type ModelStructure } from '@/api/train';
import { listGpus, type GpuInfo } from '@/api/deploy';
import { DatasetPreviewDialog, StructurePanel } from './TrainPreflight';
import { parseRlPlacement, RlGpuPlanner, type RlPlacement, type RlPlacementInfo, type RlTeacherOpts } from './RlGpuPlanner';
import { ParallelPlanner } from './ParallelPlanner';
import { defaultPlan, deriveGroups, planFlags, type ParallelPlan } from './parallelSpec';
import { estimateMemorySharded } from './memoryEstimate';
import { pushRecent } from '@/store/recent';
import { prefillIntro, usePrefill } from '@/store/prefill';
import {
  ALL_PARAMS, COMMON_TARGET_MODULES, EXPO_SERVER_URL, LORA_PARAMS, ONLINE_RL_PARAMS, ONLINE_RL_TYPES,
  RL_PARAM_UNION, RL_PARAMS, RL_TYPE_OPTIONS, SCOPED_PARAM_KEYS, TASK_TYPE_DESC, TRAIN_PARAMS, paramFieldsFor,
  type ParamField, type TaskType, type Tuner,
} from '@/config/trainForm';
import { useT } from '@/i18n';
import { useSettings } from '@/settings/SettingsContext';

/*
 * 关注指标候选集（key = swift 训练侧 metrics.jsonl step record 的指标名，展示
 * 侧直接用它选曲线）：与 twinkle.metric 各组件 calculate() 的输出同文——swift
 * dev 循环把 calculate_metric 全量输出并进 record（recipe/utils.py normalize
 * 后落 metrics.jsonl），TrainBench 优先读它。base 四键来自通用 LossMetric/TrainMetric
 * （grad_norm/learning rate）与 MTP tracker（mtp_loss，非 MTP 模型不打、交集过滤
 * 自动跳过）；偏好系（DPOMetric）键随 ref 有无而异——swift 只给 dpo/kto 建 reference
 * （rlhf/assembly.py _REF_TYPES），dpo 打全 rewards/* + logps/*，cpo/orpo/simpo
 * reference-free 只有 logps/chosen|rejected（has_rewards 恒 False）；在线系 reward 的
 * record 键是 train/total_reward（rewards 渠道 'total' 经 train/{key}_reward 模板
 * 产出；控制台头部的 reward= 只是展示名，jsonl 里没有裸 reward），ppo 另有
 * value_loss/value_grad_norm/train/explained_variance，grpo/ppo 另有 advantage/absmean
 * （策略梯度幅值）、advantage/zero_rows（零梯度行占比，broken run 判别）与
 * GRPOMetric/PPOMetric 的策略诊断五键 train/entropy、train/clip_ratio(_low/high)、
 * train/approx_kl（PPOMetric 继承 GRPOMetric 同键）；更细的 sampler_*、ratio_oob_*、
 * token_kl_max 等不在预选，需要时自由输入即可上图。
 * accuracy 来自 twinkle Accuracy（transformers 组件 _build_metrics 默认挂载，token 级
 * argmax；megatron 后端不挂）：sft/pt 默认 CE forward 有值，故预选。其余算法不预选：
 * 偏好系 pairwise 无 per-token labels、distill/kto/rm 的 forward 形态特殊、liger
 * fused-linear-CE（opt-in 双开关）不物化 logits——这些场景 Accuracy 早退返回空。
 * 后续训练侧往 record 多打一个数值键，这里补一项（或用户自由输入）即可上图。
 */
const MODEL_PLACEHOLDER = 'Qwen/Qwen3.8-27B';
/** 并行规格缺省：复用同一个空对象，避免每次 render 打穿结构面板的 memo。 */
const NO_PARALLEL = {};

const WATCH_METRICS: Record<string, string[]> = {
  sft: ['loss', 'grad_norm', 'lr', 'mtp_loss', 'accuracy'],
  pt: ['loss', 'grad_norm', 'lr', 'mtp_loss', 'accuracy'],
  dpo: ['loss', 'grad_norm', 'lr', 'rewards/margins', 'rewards/accuracies', 'rewards/chosen', 'rewards/rejected', 'logps/chosen', 'logps/rejected', 'logps/ref_chosen', 'logps/ref_rejected'],
  cpo: ['loss', 'grad_norm', 'lr', 'logps/chosen', 'logps/rejected'],
  orpo: ['loss', 'grad_norm', 'lr', 'logps/chosen', 'logps/rejected'],
  simpo: ['loss', 'grad_norm', 'lr', 'logps/chosen', 'logps/rejected'],
  kto: ['loss', 'grad_norm', 'lr'],
  rm: ['loss', 'grad_norm', 'lr'],
  grpo: ['loss', 'grad_norm', 'lr', 'train/total_reward', 'advantage/absmean', 'advantage/zero_rows', 'train/entropy', 'train/clip_ratio', 'train/clip_ratio_low', 'train/clip_ratio_high', 'train/approx_kl'],
  ppo: ['loss', 'grad_norm', 'lr', 'value_loss', 'value_grad_norm', 'train/total_reward', 'train/explained_variance', 'train/entropy', 'train/clip_ratio', 'train/clip_ratio_low', 'train/clip_ratio_high', 'train/approx_kl'],
  rft: ['loss', 'grad_norm', 'lr', 'train/total_reward'],
  gkd: ['loss', 'grad_norm', 'lr'],
  opsd: ['loss', 'grad_norm', 'lr'],
  mopd: ['loss', 'grad_norm', 'lr'],
};

/*
 * 附加参数（「将要执行」文本框）里与组规划相关的键白名单。表单对这些键的
 * 暴露随算法而异（beta/ref_model 只在偏好系、calculate_KL 是纯长尾），CLI 用户
 * 经 --flag 直写时 rl_config 会真实改变 *_group_requests 的建组判据——组展示
 * 与分段串必须同源，否则弹窗少显一段、卡数分配与实际运行不符。白名单外
 * 不合并：组规划只消费这些键，其余附加参数与分组无关。
 */
const PLANNER_EXTRA_KEYS = ['ref_model', 'beta', 'calculate_KL', 'teacher_model', 'auxiliary_placement', 'orm', 'prm'];

/** 解析附加参数里的白名单 KV（--key value；值省略视为布尔 flag）。 */
function parseExtraKv(extraArgs: string): Record<string, string> {
  const tokens = extraArgs.trim().split(/\s+/).filter(Boolean);
  const out: Record<string, string> = {};
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok.startsWith('--')) continue;
    const key = tok.slice(2);
    if (!PLANNER_EXTRA_KEYS.includes(key)) continue;
    const next = tokens[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

/**
 * 新建训练。命令行表单（POST /api/train，核心字段结构化、其余旋钮以
 * params KV 携带）。表单没暴露的参数在「将要执行」的附加参数框直写。
 * 产物固定落 ~/.trainbench/train/<任务 id>/output/。
 */
export function TrainNewPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useT();
  const prefill = usePrefill('train');
  /*
   * 启动模式：展览模式下训练锁 remote——展览机多人共用，不允许在机器上起
   * 训练进程。
   */
  const { mode: launch, settings } = useSettings();
  const token = settings.msToken;
  const [model, setModel] = useState('');
  const [modelEditing, setModelEditing] = useState(false);
  const [taskType, setTaskType] = useState<TaskType>('sft');
  const [rlType, setRlType] = useState('dpo');
  const [datasets, setDatasets] = useState<string[]>([]);
  const [valDatasets, setValDatasets] = useState<string[]>([]);
  const [tuner, setTuner] = useState<Tuner>('lora');
  const [plugins, setPlugins] = useState<string[]>([]);
  const [params, setParams] = useState<Record<string, string | number | boolean>>({});
  const [extraArgs, setExtraArgs] = useState('');
  /*
   * 关注指标：候选集按任务类型/算法预置（各算法控制台头部行会打出的收敛信号），
   * 默认全选；切类型/算法时重置为新候选集——旧算法的指标（如 DPO 的
   * rewards/margins）对新算法是噪声。可自由输入补充：日志行里出现的任意
   * key=value 都能上图（后端解析器是通用的）。
   */
  const [watchMetrics, setWatchMetrics] = useState<string[]>(WATCH_METRICS.sft);
  useEffect(() => {
    setWatchMetrics(WATCH_METRICS[taskType === 'rl' ? rlType : taskType] ?? WATCH_METRICS.sft);
  }, [taskType, rlType]);
  const [gpuSel, setGpuSel] = useState<GpuSelection>(EMPTY_GPU_SELECTION);
  /* 在线 RL 的双组配卡（actor/sampler）：groups 是逗号串原文，解析在派生函数 */
  const [rlPlacement, setRlPlacement] = useState<RlPlacement>({ placement: 'disaggregated', groups: '' });
  /* 并行计划（「显卡与分片分组」弹窗调节、实时写回命令预览与提交）；缺省 = transformers 纯 DP */
  const [plan, setPlan] = useState<ParallelPlan>(defaultPlan());
  /* 奖励规则名注册表（判别 orm/prm 条目是规则名还是模型 id，决定是否占组） */
  const [ormRules, setOrmRules] = useState<{ orm: string[]; prm: string[] }>({ orm: [], prm: [] });
  const [submitting, setSubmitting] = useState(false);
  /** 候选清单：模型/数据集（catalog）、插件（plugins.json 登记名） */
  const [modelOptions, setModelOptions] = useState<SearchOption[]>([]);
  /* Local training checkpoints: a picked one lands on model/adapters through this hook. */
  const ckptField = useCkptModelField(setModel, (path) => setParam('adapters', path));
  const [datasetOptions, setDatasetOptions] = useState<SearchOption[]>([]);
  const [pluginOptions, setPluginOptions] = useState<SearchOption[]>([]);
  /*
   * 训练预检（可视化）状态：模型结构与数据集样例都手动触发（hub 首次要联网/下载）；
   * gpuList 供显存预估拿对比基准（本机卡显存）。模型/数据集切换后旧结果作废。
   */
  const [structure, setStructure] = useState<ModelStructure | null>(null);
  const [structureLoading, setStructureLoading] = useState(false);
  const [structureError, setStructureError] = useState<string | null>(null);
  const [previewRows, setPreviewRows] = useState<DatasetPreviewRow[] | null>(null);
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewN, setPreviewN] = useState(5);
  const [gpuList, setGpuList] = useState<GpuInfo[]>([]);

  useEffect(() => {
    listGpus().then(setGpuList).catch(() => {
      /* 无驱动/无卡：显存预估退化为无对比基准 */
    });
  }, []);

  const loadStructure = () => {
    if (!model.trim()) return;
    setStructureLoading(true);
    setStructureError(null);
    fetchModelStructure(model.trim())
      .then(setStructure)
      .catch((e) => setStructureError(String(e instanceof Error ? e.message : e)))
      .finally(() => setStructureLoading(false));
  };

  const loadPreview = () => {
    const ds = datasets[0];
    if (!ds) return;
    setPreviewLoading(true);
    setPreviewError(null);
    fetchDatasetPreview(ds, previewN)
      .then((r) => {
        setPreviewRows(r.rows);
        setPreviewTruncated(r.truncated);
      })
      .catch((e) => {
        setPreviewError(String(e instanceof Error ? e.message : e));
        setPreviewRows(null);
      })
      .finally(() => setPreviewLoading(false));
  };

  useEffect(() => {
    setStructure(null);
    setStructureError(null);
  }, [model]);

  useEffect(() => {
    setPreviewRows(null);
    setPreviewError(null);
  }, [datasets[0]]);

  /*
   * self-cognition 数据集的身份必填门：数据集问答应里的 {{NAME}}/{{AUTHOR}}
   * 占位符靠 --model_name/--model_author 替换，不填会训出带字面占位符的无效
   * 身份（模型学不到任何具体名字，推理时回落底座认知）。两个键走 params 字典
   * （key 即 CLI flag），命令预览与后端拼装同源，零拼装改动。
   */
  const selfCognition = datasets.some((d) => d.includes('self-cognition'));
  /* 显存预估的表单输入（未填项取 CLI 默认）：LoRA r / batch / seq / 检查点 */
  const loraRank = Number(params.lora_rank) > 0 ? Number(params.lora_rank) : 8;
  const mBatch = Number(params.per_device_train_batch_size) > 0 ? Number(params.per_device_train_batch_size) : 1;
  const mSeqLen = Number(params.max_length) > 0 ? Number(params.max_length) : 2048;
  const mGradCkpt = params.gradient_checkpointing === true;
  /* 对比基准：本机模式取所选卡的最小显存（卡型不均时以窄卡为准）；集群模式按本机卡型估。
   * GpuInfo.total/used 的单位是 MiB（nvidia-smi 口径），预估是字节——乘 1024² 对齐 */
  const selectedTotals = gpuSel.mode === 'local'
    ? gpuSel.cards.map((c) => gpuList.find((g) => g.index === c)?.total ?? 0).filter(Boolean)
    : [];
  const estCardBytes =
    gpuSel.mode === 'local'
      ? selectedTotals.length
        ? Math.min(...selectedTotals) * 1024 * 1024
        : 0
      : gpuSel.mode === 'cluster'
        ? (gpuList[0]?.total ?? 0) * 1024 * 1024
        : 0;
  const estCardLabel =
    gpuSel.mode === 'local' && gpuSel.cards.length
      ? t('tn.cardsList', { ids: gpuSel.cards.join(',') })
      : gpuSel.mode === 'cluster'
        ? t('tn.byLocalType', { name: gpuList[0]?.name ?? '' })
        : '';

  useEffect(() => {
    /*
     * 模型候选一次装配到位：注册表清单（python 探针，秒级）与本机 ckpt（实时
     * 扫描，毫秒级）各自先行 set 会互相覆盖（先到的被后到的整体 set 抹掉）；
     * 两路到齐一次拼接，ckpt 排前——注册表千余条，空关键词下拉截前 50，
     * 排后面永远轮不到显示。任一路失败退空数组，不拦另一路。
     */
    void Promise.all([
      listCatalog()
        .then((c) => {
          setDatasetOptions(c.datasets.map(datasetOption));
          return c.models;
        })
        .catch(() => [] as CatalogEntry[]),
      listCkptCatalog(),
    ]).then(([models, ckpts]) => {
      setModelOptions([...ckpts.map(ckptOption), ...models.map(modelOption)]);
      ckptField.setCheckpoints(ckpts);
    });
    listPlugins()
      .then((ps) =>
        setPluginOptions(
          ps.map((p) => ({
            value: p.source,
            label: p.id,
            /* 类型标签与备注一起进 hint：下拉里就能看出这个插件是干什么的 */
            hint: [p.tags.join(' · '), p.note].filter(Boolean).join(' — ') || undefined,
          })),
        ),
      )
      .catch(() => {
        /* 同上 */
      });
  }, []);

  /*
   * 「以此为模板新建」入口：?from=<任务 id> 预填该训练的全部表单字段
   * （params 只回填表单认识的 key；经附加参数直写的值原样回填）。
   */
  useEffect(() => {
    const from = searchParams.get('from');
    /* AI 预填与模板克隆是两个互斥入口：带了预填就不回填模板任务 */
    if (!from || prefill) return;
    listTrains()
      .then((tasks) => {
        const src = tasks.find((x) => x.id === from) as TrainTaskInfo | undefined;
        if (!src) return;
        /* 代码任务（已下线形态的历史遗留）没有 CLI 表单字段可回填：保持空表单 */
        if (src.taskType === 'code') return;
        setModel(src.model);
        setTaskType(src.taskType);
        if (src.params.rl_type) setRlType(String(src.params.rl_type));
        setDatasets([...src.datasets]);
        setValDatasets(src.valDatasets ?? []);
        setTuner(src.tuner);
        setPlugins([...src.plugins]);
        const known: Record<string, string | number | boolean> = {};
        for (const f of ALL_PARAMS) {
          if (src.params[f.key] !== undefined && src.params[f.key] !== '') known[f.key] = src.params[f.key];
        }
        /* rl_type 是独立选择器管的，不进 params 表单面 */
        delete known.rl_type;
        /* adapters/model_name/model_author 是联动字段（不在 ALL_PARAMS 清单），
         * 必须并进 known 一起回填：setParams(known) 是整体替换，先单独 setParam
         * 会被它按批处理顺序抹掉。 */
        for (const k of ['adapters', 'model_name', 'model_author'] as const) {
          if (typeof src.params[k] === 'string' && src.params[k]) known[k] = src.params[k];
        }
        setParams(known);
        setExtraArgs(src.extraArgs ?? '');
        setGpuSel(
          src.gpus?.length
            ? { ...EMPTY_GPU_SELECTION, mode: 'local', cards: src.gpus }
            : src.gpuCount || src.rayAddress
              ? { ...EMPTY_GPU_SELECTION, mode: 'cluster', count: src.gpuCount, rayAddress: src.rayAddress ?? '' }
              : EMPTY_GPU_SELECTION,
        );
      })
      .catch(() => {
        /* 后端暂不可达：保持空表单 */
      });
  }, [searchParams]);

  /*
   * 首页 AI 创建工具带来的预填：mount 时读取（读取即清），字段缺失静默忽略，
   * 回命令行表单。
   */
  useEffect(() => {
    if (!prefill) return;
    const f = prefill.fields;
    if (typeof f.model === 'string' && f.model.trim()) setModel(f.model.trim());
    if (f.taskType === 'pt' || f.taskType === 'rl') setTaskType(f.taskType);
    if (typeof f.rlType === 'string' && f.rlType) setRlType(f.rlType);
    if (Array.isArray(f.datasets)) setDatasets(f.datasets.map(String).filter(Boolean));
    if (Array.isArray(f.valDatasets)) setValDatasets(f.valDatasets.map(String).filter(Boolean));
    if (f.tuner === 'full' || f.tuner === 'trainable_tokens') setTuner(f.tuner);
    if (Array.isArray(f.plugins)) setPlugins(f.plugins.map(String).filter(Boolean));
    if (f.params && typeof f.params === 'object' && !Array.isArray(f.params)) {
      const kv: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(f.params)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') kv[k] = v;
      }
      setParams(kv);
    }
    if (Array.isArray(f.gpus) && f.gpus.length) {
      setGpuSel({ ...EMPTY_GPU_SELECTION, mode: 'local', cards: f.gpus.map(Number).filter(Number.isInteger) });
    }
    /* AI 预填的 Ray 集群地址：独立分支（可与卡数同传），函数式更新不覆盖上面装配的档位 */
    if (typeof f.ray_address === 'string' && f.ray_address.trim()) {
      setGpuSel((prev) => ({ ...prev, rayAddress: f.ray_address as string }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setParam = (key: string, v: string | number | boolean | undefined) =>
    setParams((prev) => {
      const next = { ...prev };
      if (v === undefined || v === '' || v === false) delete next[key];
      else next[key] = v;
      return next;
    });

  /*
   * 切算法 = 换一套参数面板：旧算法的专有 flag（如 mopd 的 teacher_model）
   * 不能跟着进新算法的命令行——opsd 是自蒸馏、dpo 没有 num_generations，
   * 残留的 flag 要么被 CLI 拒绝要么语义错位。gkd/mopd 共享 teacher 段、
   * 偏好族共享 beta，这些 key 在两侧面板都在，互切时自然保留。
   */
  const changeRlType = (next: string) => {
    setRlType(next);
    const nextKeys = new Set((RL_PARAMS[next] ?? []).map((f) => f.key));
    setParams((prev) => {
      const cleaned = { ...prev };
      let changed = false;
      for (const f of Object.values(RL_PARAMS).flat()) {
        if (!nextKeys.has(f.key) && cleaned[f.key] !== undefined) {
          delete cleaned[f.key];
          changed = true;
        }
      }
      return changed ? cleaned : prev;
    });
  };

  /*
   * 运行模式切换：本地是 CLI 默认形态，选「本地」不落 --mode flag（回到
   * 未选的默认展示）；切离 remote 时连带清掉 server 两个字段、切离 ray 时
   * 清掉 ray_exp_name——各自只在所属形态下有意义，残留值会变成命令行里
   * 被静默忽略的死 flag。
   */
  const changeMode = (next: string) => {
    setParam('mode', next === 'local' ? undefined : next);
    if (next !== 'remote') {
      setParams((prev) => {
        const cleaned = { ...prev };
        delete cleaned.server_base_url;
        delete cleaned.server_api_key;
        return cleaned;
      });
    }
    if (next !== 'ray') {
      setParam('ray_exp_name', undefined);
      /* 集群地址与 ray_exp_name 同属 ray 形态：切离时一并清掉（GPU 区输入框的值） */
      setGpuSel((prev) => (prev.rayAddress ? { ...prev, rayAddress: '' } : prev));
    }
  };

  /*
   * 远端 server 地址预填：展览模式锁定训练只能 remote（mode 钉 remote +
   * 预填默认地址）；已登录的正常模式同样预填（可改、不钉 mode）。token 都
   * 不进表单状态——提交时从登录会话注入，避免它出现在命令预览或任何可
   * 回显的地方。依赖 launch/token（登录状态中途变化时补预填）。
   */
  useEffect(() => {
    if (launch === 'expo') {
      setParams((prev) => ({
        ...prev,
        mode: 'remote',
        server_base_url: prev.server_base_url || EXPO_SERVER_URL,
      }));
      return;
    }
    if (token) {
      setParams((prev) => (prev.server_base_url ? prev : { ...prev, server_base_url: EXPO_SERVER_URL }));
    }
  }, [launch, token]);

  /*
   * 运行位置与显卡分配联动：local（缺省）= 本机选卡/声明卡数两档；ray = 只声明
   * 卡数（实际落卡由 ray 调度器分配，本机卡号 CUDA_VISIBLE_DEVICES 不适用）；
   * remote（Twinkle Server）= 训练在远端 server 执行，本机无卡可分配，整组隐藏。
   */
  const isRemoteMode = params.mode === 'remote';
  const isRayMode = params.mode === 'ray';
  /* 切运行模式时收敛 GPU 档位：ray 强制 cluster、local 强制 local，残留的另一档
   * 选择（卡号/张数）一并清空——否则不可见的旧值会串台进命令预览与提交。
   * 只挂运行模式依赖：local 下两档本就自由切换，监听 gpuSel.mode 会把用户
   * 手动切到「声明卡数」的档位立即拉回（等于点不动） */
  useEffect(() => {
    if (isRemoteMode) return;
    const wanted = isRayMode ? 'cluster' : 'local';
    if (gpuSel.mode !== wanted) setGpuSel({ ...EMPTY_GPU_SELECTION, mode: wanted });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRemoteMode, isRayMode]);
  /* 卡池总量：remote 恒 0（远端执行本机不占卡）；本机档取勾选数，声明档取张数 */
  const totalGpus = isRemoteMode
    ? 0
    : gpuSel.mode === 'local'
      ? gpuSel.cards.length
      : (gpuSel.count ?? 0);
  /* 在线 RL（rollout 走独立采样器的 6 个算法）需要 actor/sampler 双组配卡；
   * 离线族与 sft/pt 仍是单组：进程数 = 卡池全部 */
  const isOnlineRl = taskType === 'rl' && ONLINE_RL_TYPES.includes(rlType);
  /* distill 族（gkd/opsd/mopd）与 grpo 的 RLSD/SDAR 教师组走 teacher_parallel_spec。
   * teacher_model 经表单（gkd/mopd 字段）或附加参数白名单进入，教师判定与
   * deriveGroups 同源（selfDistill 派生 + mopd 按 auxiliary_placement 定 spread） */
  const plannerExtra = parseExtraKv(extraArgs);
  const teacherList = (() => {
    const v = params.teacher_model ?? plannerExtra.teacher_model;
    return typeof v === 'string' && v.trim() ? v.trim().split(/\s+/).filter(Boolean) : [];
  })();
  const selfDistill = teacherList.length === 1 && teacherList[0] === model.trim() && tuner !== 'full';
  /* CLI 的 spread/pack 真值是 auxiliary_placement 参数（缺省 pack）：spread 时 K 教师
   * 各占一段（段数与教师数一一对应）、pack 时恰 1 组（多段被 CLI 拒绝，配卡校验
   * 按 clamp 后的 1 走）；gkd/opsd 恰 0/1 个教师（多教师被 single_teacher_id 拒绝） */
  const mopdSpread = rlType === 'mopd'
    && String(params.auxiliary_placement ?? plannerExtra.auxiliary_placement ?? '').trim().toLowerCase() === 'spread';
  const teacherCount = isOnlineRl && teacherList.length > 0 && !selfDistill
    ? (rlType === 'mopd' ? (mopdSpread ? teacherList.length : 1) : 1)
    : 0;
  /* 教师段数约束只对蒸馏族生效：parseRlPlacement 的校验模型是「辅助段全是教师段」，
   * 仅蒸馏族（辅助段=教师段）满足；grpo 的辅助段=ref+teacher 混合（RLSD/SDAR 教师
   * 恒 1 组、组数由 deriveGroups 决定），若同样传约束会把 ref 段误当教师段，
   * k=1 时 ref+teacher 两个辅助段直接触发 errTeacherSingle（浏览器实测坐实） */
  const teacherOpts: RlTeacherOpts = isOnlineRl && teacherCount > 0 && ['gkd', 'opsd', 'mopd'].includes(rlType)
    ? { teacherCount, teacherRequired: true }
    : {};
  const rlInfo = parseRlPlacement(rlPlacement, totalGpus, teacherOpts, t);
  /* 分段串失配/为空时的兜底形态（训练组吃余量、其余每段 1 卡）：组清单恒取完整结构，
   * 否则弹窗与段数校验会随降级清单漂移；失配由下方重置效应修复 */
  const fallbackInfo: RlPlacementInfo = {
    valid: false,
    actorCards: Math.max(1, totalGpus - (rlPlacement.placement === 'disaggregated' ? 1 : 0)),
    samplerCards: rlPlacement.placement === 'disaggregated' ? 1 : 0,
    auxSegments: [],
    auxCards: 0,
    totalCards: totalGpus,
  };
  /* 组清单（算法/字段推导，对齐各 recipe 的 group_requests）与并行计划 → CLI flag：
   * 「显卡与分片分组」弹窗（确认后落盘）、命令预览、提交三处同源；非在线 RL 退化为单训练组。
   * params 并入附加参数白名单 KV：CLI 用户经 --flag 直写的 beta/ref_model/teacher_model/
   * calculate_KL 等会真实改变 *_group_requests 建组判据，展示与命令同源 */
  const groups = deriveGroups({
    taskType,
    rlType: isOnlineRl ? rlType : undefined,
    tuner,
    params: { ...params, ...plannerExtra },
    model: model.trim(),
    nproc: totalGpus,
    rlInfo: isOnlineRl ? (rlInfo.valid ? rlInfo : fallbackInfo) : undefined,
    ormRules: ormRules.orm,
    prmRules: ormRules.prm,
  });
  /* remote 下并行布局由 server 侧部署配置全权拥有（CLI 的 build_dp_mesh 只服务
   * local/ray，辅助 spec 如 teacher_parallel_spec 在 remote 下 fail-loud 拒绝）——
   * 并行计划 flag 一律不进 remote 命令，切回本地时 plan 状态原样恢复 */
  const planFlagMap = isRemoteMode ? {} : planFlags(plan, groups);
  /* 用户需填的物理段数（RlGpuPlanner 对齐校验）：colocate = 训练 1 段，独立分片 = 训练+采样；
   * 辅助组按 count 展开（spread K 教师 / N orm 模型各占一段） */
  const expectedSegments = (rlPlacement.placement === 'colocate' ? 1 : 2)
    + groups.filter((g) => g.key !== 'model' && g.key !== 'sampler').reduce((a, g) => a + g.count, 0);
  /* 初次进入/算法或放置切换后段数与组结构失配时，回填默认分配：训练组拿余量、
   * 其余每段 1 卡（组卡数的常规来源是弹窗确认时由 spec 派生的分段串） */
  useEffect(() => {
    if (!isOnlineRl) return;
    const segmentCount = rlInfo.valid ? (rlPlacement.placement === 'colocate' ? 1 : 2) + rlInfo.auxSegments.length : 0;
    if (rlInfo.valid && segmentCount === expectedSegments) return;
    const others = expectedSegments - 1;
    const defaultGroups = [Math.max(1, totalGpus - others), ...Array.from({ length: others }, () => 1)].join(',');
    if (rlPlacement.groups !== defaultGroups) setRlPlacement((prev) => ({ ...prev, groups: defaultGroups }));
  }, [isOnlineRl, rlInfo, expectedSegments, rlPlacement.placement, rlPlacement.groups, totalGpus]);
  /* orm/prm 规则名注册表：一次拉取缓存（失败降级空清单——条目将全按模型 id 处理） */
  useEffect(() => {
    let alive = true;
    listOrmRules().then((r) => { if (alive) setOrmRules(r); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  /* 进程数（--nproc_per_node）：在线 RL 取训练组卡数，其余取卡池全部；>1 时才给 flag */
  const nproc = isOnlineRl && rlInfo.valid ? rlInfo.actorCards : totalGpus;

  /*
   * 当前形态生效的参数键集（paramFieldsFor 与页面渲染条件同源）：params KV
   * 跨形态残留（页面切走字段时不回清值），命令预览与提交两处统一丢弃
   * 「条件键里不属于当前生效面」的——否则残留 flag 会进命令行，被 CLI
   * 拒绝或静默失义（AI 恒全集可写面让这类残留更容易出现，终态过滤是它
   * 的对侧闸门）。
   */
  const effectiveKeys = new Set(paramFieldsFor(taskType, rlType, tuner).map((f) => f.key));
  const dropScoped = (k: string) => SCOPED_PARAM_KEYS.has(k) && !effectiveKeys.has(k);

  const preview = useMemo(() => {
    /* rl 的算法以 --rl_type 携带（params 的 key 就是 flag 名），sft/pt 无此项 */
    const effectiveParams: Record<string, string | number | boolean> =
      taskType === 'rl' ? { ...params, rl_type: rlType } : { ...params };
    /* 会话 token 作 server 凭据：占位符展示（真实值提交时注入）。展览钉 remote */
    if (launch === 'expo') {
      effectiveParams.mode = 'remote';
      effectiveParams.server_api_key = t('tn.cmdToken');
    } else if (token && params.mode === 'remote') {
      effectiveParams.server_api_key = t('tn.cmdToken');
    }
    const flagLines = [
      `--model ${model || t('tn.cmdModel')}`,
      datasets.length ? `--dataset ${datasets.join(' ')}` : `--dataset ${t('tn.cmdDatasetPh')}`,
      ...(valDatasets.length ? [`--val_dataset ${valDatasets.join(' ')}`] : []),
      `--tuner ${tuner}`,
      ...(plugins.length ? [`--external_plugins ${plugins.join(' ')}`] : []),
      ...(nproc > 1 ? [`--nproc_per_node ${nproc}`] : []),
      /* 在线 RL 的双组放置：CLI 缺省是 colocate，独立分片必须显式声明 */
      ...(isOnlineRl && rlInfo.valid ? [`--sampler_mode ${rlPlacement.placement}`] : []),
      /* 并行计划 flag（弹窗实时调节写回）：后端选择与各组 spec / vllm 引擎形状 */
      ...Object.entries(planFlagMap).map(([k, v]) => `--${k} ${v}`),
      /* 运行位置字段与实际拼装同源过滤（见后端 buildTrainArgs）：异 mode 的残留值不进预览 */
      ...Object.entries(effectiveParams).flatMap(([k, v]) => {
        /* 终态过滤（与提交同源）：非当前形态的残留键不进预览，预览即命令 */
        if (dropScoped(k)) return [];
        if ((k === 'server_base_url' || k === 'server_api_key') && effectiveParams.mode !== 'remote') return [];
        if (k === 'ray_exp_name' && effectiveParams.mode !== 'ray') return [];
        return [`--${k} ${v}`];
      }),
      ...(extraArgs.trim() ? [extraArgs.trim()] : []),
      t('tn.cmdOutputDir'),
    ];
    return [
      t('tn.cmdComment'),
      /* 本机卡号只对本机直跑有意义：ray 由集群调度器分卡、remote 在远端执行，
       * 两种模式下残留的本机选卡不进命令 */
      ...(gpuSel.mode === 'local' && gpuSel.cards.length && !isRemoteMode && !isRayMode
        ? [`CUDA_VISIBLE_DEVICES=${gpuSel.cards.join(',')} \\`]
        : []),
      /* ray 模式指定了集群地址：spawn 经 RAY_ADDRESS 注入（预览如实展示）。留空不显示
       * ——后端同样只在有值时注入，CLI 缺省连本机集群（auto） */
      ...(isRayMode && gpuSel.rayAddress.trim() ? [`RAY_ADDRESS=${gpuSel.rayAddress.trim()} \\`] : []),
      `USE_SWIFT_V5=1 swift ${taskType} \\`,
      ...flagLines.map((l) => `    ${l}`),
    ].join(' \\\n');
  }, [model, taskType, rlType, datasets, valDatasets, tuner, plugins, nproc, params, extraArgs, gpuSel, launch, token,
    isOnlineRl, rlPlacement, planFlagMap, isRemoteMode, isRayMode, t]);

  /*
   * 提交：失败时返回原因文案（供 AI 助手的 submit_form 回喂模型，它能据此
   * 自治修正后重提）；null = 成功。页面侧的拦截点与 CLI 校验同源（GRPO
   * 必须有奖励通道是 CLI validate 的硬规则，前移到提交门省一次 spawn）。
   */
  const submit = async (): Promise<string | null> => {
    if (!model.trim()) {
      toast.error(t('tn.errModel'));
      return t('tn.errModel');
    }
    if (!datasets.length) {
      toast.error(t('tn.errDataset'));
      return t('tn.errDataset');
    }
    /* self-cognition 身份必填：不填训出的是字面 {{NAME}} 占位符，详见字段旁提示 */
    if (selfCognition && (!String(params.model_name ?? '').trim() || !String(params.model_author ?? '').trim())) {
      toast.error(t('tn.errCognition'));
      return t('tn.errCognition');
    }
    /* 在线 RL：双组配卡不合法（未填/超卡数/不能整分）时拒绝提交并点名原因 */
    if (isOnlineRl && !rlInfo.valid) {
      toast.error(rlInfo.error ?? t('tn.errRlFirst'));
      return rlInfo.error ?? t('tn.errRlFirst');
    }
    /*
     * GRPO 无奖励通道：CLI validate 必拒（ValueError: needs at least one
     * reward channel），前移到提交门——否则 spawn 后才 traceback，AI 侧
     * 还拿不到失败原因只能瞎猜。奖励通道也可经附加参数直写（--orm/--prm），
     * 校验吃合并视图与组规划同源。
     */
    if (
      taskType === 'rl' &&
      rlType === 'grpo' &&
      !String(params.orm ?? plannerExtra.orm ?? '').trim() &&
      !String(params.prm ?? plannerExtra.prm ?? '').trim()
    ) {
      toast.error(t('tn.errNoReward'));
      return t('tn.errNoReward');
    }
    /* RFT 不消费 prm 通道：CLI fail-loud（ValueError: RFT does not consume a
     * --prm channel），前移到提交门与组展示（不建 prm 组）对齐 */
    if (taskType === 'rl' && rlType === 'rft' && String(params.prm ?? plannerExtra.prm ?? '').trim()) {
      toast.error(t('tn.errRftPrm'));
      return t('tn.errRftPrm');
    }
    /* 展览模式的独占校验：remote 凭据来自登录会话，没登录就没有可用的 server token */
    if (launch === 'expo' && !token) {
      toast.error(t('tn.errLoginExpo'));
      return t('tn.errLoginExpo');
    }
    setSubmitting(true);
    try {
      /*
       * 会话 token 作 server 凭据（表单里不存）：展览钉 remote；已登录的
       * 正常模式在 remote 下同样注入，未登录手填值原样透传。
       */
      const submitParams =
        launch === 'expo'
          ? { ...params, mode: 'remote', server_api_key: token }
          : token && params.mode === 'remote'
            ? { ...params, server_api_key: token }
            : params;
      /* 终态过滤（与命令预览同源）：非当前形态的残留键不随任务落盘 */
      const filteredParams = Object.fromEntries(
        Object.entries(submitParams).filter(([k]) => !dropScoped(k)),
      );
      const id = await startTrain({
        model: model.trim(),
        taskType,
        datasets,
        ...(valDatasets.length ? { valDatasets } : {}),
        tuner,
        plugins,
        /* rl 时算法并入 params（key=rl_type → --rl_type）；sft/pt 原样 */
        ...(taskType === 'rl'
          ? {
              params: {
                ...filteredParams,
                rl_type: rlType,
                /* 在线 RL 的双组放置 flag（与命令预览同源） */
                ...(isOnlineRl && rlInfo.valid ? { sampler_mode: rlPlacement.placement } : {}),
                /* 并行计划 flag（弹窗调节实时写回，与命令预览同源） */
                ...planFlagMap,
              },
            }
          : { params: filteredParams }),
        ...(extraArgs.trim() ? { extraArgs: extraArgs.trim() } : {}),
        ...(watchMetrics.length ? { watchMetrics } : {}),
        /* 展览模式不占本机卡（训练在远端 server 上跑）；Twinkle Server 模式同理，
         * 本机的卡号/张数对远端训练无意义，不随任务提交 */
        ...(launch !== 'expo' && !isRemoteMode && gpuSel.mode === 'local'
          ? gpuSel.cards.length
            ? { gpus: gpuSel.cards }
            : {}
          : launch !== 'expo' && !isRemoteMode && gpuSel.count
            ? { gpuCount: gpuSel.count }
            : {}),
        /* ray 模式的集群地址：任务级快照字段（env 通道注入，不进 params/args） */
        ...(launch !== 'expo' && !isRemoteMode && isRayMode && gpuSel.rayAddress.trim()
          ? { rayAddress: gpuSel.rayAddress.trim() }
          : {}),
      });
      pushRecent({
        id: `train:${id}`,
        label: t('tn.trainLabel', { name: model.trim().split('/').pop() || model.trim() }),
        path: `/train/${id}/metrics`,
      });
      toast.success(t('tn.started'));
      navigate('/train');
      return null;
    } catch (e) {
      toast.error(String(e));
      return String(e);
    } finally {
      setSubmitting(false);
    }
  };

  /*
   * 交给 AI 助手的字段（恒全集）：结构化核心项 + 参数注册表的全部键。
   * 页面只渲染当前形态生效的字段，但 AI 的可写面不随形态裁剪——pageTools
   * 的 schema 是回合级快照，按形态裁剪会让模型在切换前判断「字段不在清单
   * 里」而连试都不试（出过：让用户先手动点两张切换卡再回来补配，一次配置
   * 拆成两轮往返）。生效性由 active 判据表达：提议校验按「本批应用后」的
   * 虚拟形态评估，不满足时回执点名缺什么条件字段。task_type/rl_type 必须
   * 在列（否则模型切算法时会把算法名写进 tuner 等不相干枚举字段，出过：
   * grpo 写进训练方式）；password 类（server 凭据）不给 AI；bool 字段以
   * true/false 枚举表达，应用时转回布尔。命令拼装的终态过滤（dropScoped）
   * 与这里的恒全集互为对侧：什么都能写，但只有生效形态下的值进命令。
   */
  const paramCfg = (
    f: ParamField,
    active?: ConfigField['active'],
    scopeNote?: string,
  ): ConfigField => ({
    key: f.key,
    label: `${f.key}（${t(f.label)}）`,
    value: String(params[f.key] ?? ''),
    ...(f.kind === 'bool'
      ? { options: ['true', 'false'] as const }
      : f.kind === 'select' && f.options
        ? { options: f.options.map((o) => o.value) }
        : {}),
    ...(active ? { active } : {}),
    ...(scopeNote ? { scopeNote } : {}),
    apply: (v: string) => setParam(f.key, f.kind === 'bool' ? v === 'true' : v),
  });
  /* 在线族判据与条件说明：sampler_mode / 奖励通道 / vLLM 显存占比共用 */
  const onlineRlActive = (v: Record<string, string>) => v.task_type === 'rl' && ONLINE_RL_TYPES.includes(v.rl_type ?? '');
  const ONLINE_RL_SCOPE = 'task_type=rl 且 rl_type 为在线族（grpo/ppo/rft/gkd/opsd/mopd）';
  const fields: ConfigField[] = [
    { key: 'task_type', label: 'task_type（任务类型）', value: taskType, options: ['sft', 'pt', 'rl'], apply: (v) => setTaskType(v as TaskType) },
    /* 与页面算法选择器同一条链路（changeRlType 连带清算法残留值） */
    { key: 'rl_type', label: 'rl_type（RL 算法，task_type=rl 时生效）', value: rlType, options: RL_TYPE_OPTIONS.flatMap((g) => g.items.map((i) => i.value)), apply: changeRlType },
    { key: 'model', label: t('tn.modelLabel'), value: model, apply: ckptField.onChange },
    { key: 'adapters', label: t('tn.adaptersLabel'), value: String(params.adapters ?? ''), apply: (v) => setParam('adapters', v.trim()) },
    { key: 'dataset', label: t('tn.fDataset'), value: datasets.join(' '), apply: (v) => setDatasets(v.split(/[\s,]+/).filter(Boolean)) },
    { key: 'tuner', label: t('tn.tunerLabel'), value: tuner, options: ['lora', 'full', 'trainable_tokens'], apply: (v) => setTuner(v as Tuner) },
    { key: 'external_plugins', label: 'external_plugins（插件文件/目录/hub id，多个用空格分隔）', value: plugins.join(' '), apply: (v) => setPlugins(v.split(/[\s,]+/).filter(Boolean)) },
    /*
     * 显卡与 RL 放置：AI 只写两个粗粒度旋钮（卡号/卡数、colocate/独立分片），
     * parallel_spec/分段串不用它写——卡数或放置变化时既有自愈链会把失配的
     * 段串重置为默认分配；精细 mesh 维度仍归「显卡与分片分组」弹窗。
     * 不接这两项时 AI 改了 task_type=rl 而卡池不变，校验报「合计 N 张超出
     * 可用 M 张」它也救不了（GpuPicker/rlPlacement 都不在它可写面里）。
     */
    {
      key: 'gpus',
      label: `gpus（${gpuSel.mode === 'local' ? '本机卡号，逗号分隔，如 0,2,3；避开被占用的卡' : '声明卡数，如 4'}）`,
      value: gpuSel.mode === 'local' ? gpuSel.cards.join(',') : String(gpuSel.count ?? ''),
      apply: (v) => {
        const nums = v.split(/[\s,]+/).map(Number).filter(Number.isInteger);
        setGpuSel(
          gpuSel.mode === 'cluster'
            ? { ...EMPTY_GPU_SELECTION, mode: 'cluster', count: nums[0], rayAddress: gpuSel.rayAddress }
            : { ...EMPTY_GPU_SELECTION, mode: 'local', cards: nums },
        );
      },
    },
    {
      key: 'ray_address',
      label: 'ray_address（Ray 集群地址；mode=ray 时生效，留空 = 本机集群 auto）',
      value: gpuSel.rayAddress,
      active: (v) => v.mode === 'ray',
      scopeNote: 'mode=ray',
      apply: (v: string) => setGpuSel((prev) => ({ ...prev, rayAddress: v.trim() })),
    },
    {
      key: 'sampler_mode',
      label: 'sampler_mode（RL 放置：colocate=采样器与训练同卡；disaggregated=独立分片，至少 2 张卡）',
      value: rlPlacement.placement,
      options: ['colocate', 'disaggregated'] as const,
      active: onlineRlActive,
      scopeNote: ONLINE_RL_SCOPE,
      apply: (v: string) => setRlPlacement((prev) => ({ ...prev, placement: v as RlPlacement['placement'] })),
    },
    /*
     * 奖励通道与 vLLM 显存占比（与页面奖励通道区同源）：GRPO 必须至少
     * 一条奖励通道（CLI 校验 fail-loud，提交门也拦）。组规划 (deriveGroups)
     * 读 params.orm/prm 展开奖励组；规则名清单来自 ormRules 注册表探测，
     * 也可写模型 id（每 id 独占一组）——候选拼进 orm 的 label 给模型看。
     * 三个需要给模型额外指引的字段显式覆盖 label；generation_batch_size
     * 走 paramCfg 缺省（i18n label/hint 已备）。
     */
    ...ONLINE_RL_PARAMS.map((f) => {
      const cfg = paramCfg(f, onlineRlActive, ONLINE_RL_SCOPE);
      if (f.key === 'orm') {
        cfg.label = `orm（${t('tf.orm')}；grpo 必须至少一条。规则注册表：${ormRules.orm.join(' ') || '（探测中，可用 accuracy 等内置规则）'}）`;
      } else if (f.key === 'prm') {
        cfg.label = `prm（${t('tf.prm')}；可选，可与 orm 并存）`;
      } else if (f.key === 'vllm_gpu_memory_utilization') {
        cfg.label = 'vllm_gpu_memory_utilization（colocate 下 vLLM 占卡显存比例；默认 0.9 会挤爆共卡训练，建议 0.5）';
      }
      return cfg;
    }),
    /*
     * 通用与 LoRA/RL 专有参数：运行位置字段（server_base_url、ray_exp_name）的
     * 生效条件挂 active（mode 值判据）而非从可写面剔除——剔除会让模型
     * 「同批切 mode=remote + 填 server_base_url」时后者在清单里找不到，
     * 又是快照滞后那类两轮往返。
     */
    ...TRAIN_PARAMS.flatMap((g) => g.fields)
      .filter((f) => f.kind !== 'password')
      .map((f) =>
        f.key === 'server_base_url'
          ? paramCfg(f, (v) => v.mode === 'remote', 'mode=remote')
          : f.key === 'ray_exp_name'
            ? paramCfg(f, (v) => v.mode === 'ray', 'mode=ray')
            : paramCfg(f),
      ),
    ...LORA_PARAMS.map((f) => paramCfg(f, (v) => v.tuner === 'lora', 'tuner=lora')),
    /* RL 专有参数的全算法并集：生效判据 = 任一持有算法被选中 */
    ...RL_PARAM_UNION.map(({ field, algos }) =>
      paramCfg(
        field,
        (v) => v.task_type === 'rl' && algos.includes(v.rl_type ?? ''),
        `task_type=rl 且 rl_type ∈ {${algos.join('/')}}`,
      ),
    ),
  ];

  const paramInput = (f: ParamField) => {
    const value = params[f.key];
    if (f.key === 'target_modules') {
      /*
       * 目标模块点选：候选 = 常见模块名预设 + 「模型结构」探测出的本模型
       * 真实模块名（loraModules，模型切换后旧结果作废）。值仍空格分隔进
       * --target_modules，手输任意模块名兼容——候选是捷径不是白名单。
       */
      const values = typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
      const probed = Object.keys(structure?.loraModules ?? {});
      const options = [...new Set([...COMMON_TARGET_MODULES, ...probed])].map((m) => ({ value: m, label: m }));
      return (
        <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
          <TagInput
            values={values}
            onChange={(vs) => setParam(f.key, vs.join(' '))}
            options={options}
            placeholder={f.placeholderKey ? t(f.placeholderKey) : f.placeholder}
          />
        </Field>
      );
    }
    if (f.kind === 'bool') {
      return (
        <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
          {/* 开关带状态字：一格网格里只放一枚 Switch 会显得空 */}
          <div className="flex h-8 items-center gap-2.5">
            <Switch checked={value === true} onCheckedChange={(c) => setParam(f.key, c)} />
            <span className="text-muted-foreground text-[12px]">{value === true ? t('tn.switchOn') : t('tn.switchOff')}</span>
          </div>
        </Field>
      );
    }
    if (f.kind === 'list') {
      /*
       * List[str] 型 flag：值以空格 join 存 params，chip 输入。候选按字段给：
       * orm/prm 用奖励规则注册表（模型 id 走自由输入），teacher_model 用模型清单。
       */
      const vals = typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
      const ruleCandidates = f.key === 'orm' || f.key === 'prm' ? (ormRules[f.key] ?? []) : [];
      return (
        <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
          <TagInput
            values={vals}
            onChange={(vs) => setParam(f.key, vs.join(' '))}
            options={ruleCandidates.length ? ruleCandidates.map((r) => ({ value: r, label: r })) : modelOptions}
            placeholder={f.placeholderKey ? t(f.placeholderKey) : t('tn.teacherPh')}
          />
        </Field>
      );
    }
    if (f.kind === 'number') {
      return (
        <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
          {/* 默认值直接灰字显示在框里：留空 = 走 CLI 默认，不用猜 */}
          <NumberInput
            value={typeof value === 'number' ? value : undefined}
            placeholder={f.placeholderKey ? t(f.placeholderKey) : f.placeholder}
            onChange={(n) => setParam(f.key, n)}
          />
        </Field>
      );
    }
    if (f.kind === 'select') {
      /* mode 是独占入口：切换要走 changeMode（连带隐藏/清理 server 字段） */
      const onChange = f.key === 'mode' ? changeMode : (v: string) => setParam(f.key, v);
      return (
        <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
          <SelectInput
            value={typeof value === 'string' ? value : undefined}
            onChange={onChange}
            options={(f.options ?? []).map((o) => ({ value: o.value, label: o.labelKey ? t(o.labelKey) : o.label }))}
            placeholder={f.placeholderKey ? t(f.placeholderKey) : f.placeholder}
          />
        </Field>
      );
    }
    if (f.kind === 'password') {
      /*
       * 已登录时 server token 不走输入框：凭据来自登录会话，提交时注入。
       * 这里渲染的是状态行（已登录/未登录），避免把 token 放进可回显的表单值。
       */
      if (token && f.key === 'server_api_key') {
        return (
          <Field
            label={t(f.label)}
            hint={token ? t('tn.tokenAuto') : t('tn.tokenLogin')}
          >
            <div className="text-muted-foreground flex h-8 items-center text-[12px]">
              {token ? t('tn.tokenReady') : t('tn.notLoggedIn')}
            </div>
          </Field>
        );
      }
      return (
        <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
          <Input
            type="password"
            value={typeof value === 'string' ? value : ''}
            placeholder={f.placeholderKey ? t(f.placeholderKey) : f.placeholder}
            onChange={(e) => setParam(f.key, e.target.value)}
            className="h-8 text-[13px]"
          />
        </Field>
      );
    }
    return (
      <Field label={t(f.label)} hint={f.hint && t(f.hint)}>
        <Input
          value={typeof value === 'string' ? value : ''}
          placeholder={f.placeholderKey ? t(f.placeholderKey) : f.placeholder}
          onChange={(e) => setParam(f.key, e.target.value)}
          className="h-8 text-[13px]"
        />
      </Field>
    );
  };

  /*
   * 参数组布局：wide（长输入）独占一行，其余进自适应网格（约三列，窄屏自动
   * 折成两列）。数值参数一格一枚，比逐字段整行堆叠紧凑得多。
   */
  const paramGrid = (list: ParamField[]) => {
    const rows: ParamField[][] = [];
    let cur: ParamField[] = [];
    for (const f of list) {
      if (f.wide) {
        if (cur.length) rows.push(cur);
        cur = [];
        rows.push([f]);
      } else {
        cur.push(f);
      }
    }
    if (cur.length) rows.push(cur);
    return rows.map((row, i) =>
      row.length === 1 ? (
        <div key={i}>{paramInput(row[0])}</div>
      ) : (
        <div key={i} className="grid gap-x-4 gap-y-3.5 [grid-template-columns:repeat(auto-fill,minmax(168px,1fr))]">
          {row.map((f) => (
            <Fragment key={f.key}>{paramInput(f)}</Fragment>
          ))}
        </div>
      ),
    );
  };

  /*
   * 运行位置：server 两字段只服务 remote 形态、ray_exp_name 只服务 ray
   * 形态，本地（默认）下都隐藏。展览模式锁 remote——mode 选择框与
   * ray_exp_name 都不渲染（无本地/集群可选），server 字段恒显。
   * 整组上提到训练配置最上面：先定在哪跑，再填跑什么。
   */
  const runLocationSection = {
    title: t('tf.groupRun'),
    content: (
      <FieldStack>
        {launch === 'expo' && (
          <p className="text-muted-foreground/90 text-[12px] leading-5">
            {t('tn.expoRemoteNote')}
          </p>
        )}
        {paramGrid(
          (TRAIN_PARAMS.find((g) => g.group === 'tf.groupRun')?.fields ?? []).filter((f) =>
            launch === 'expo'
              ? f.key !== 'mode' && f.key !== 'ray_exp_name'
              : f.key === 'mode'
                || (f.key === 'ray_exp_name' ? params.mode === 'ray' : params.mode === 'remote'),
          ),
        )}
      </FieldStack>
    ),
  };

  /* 命令行形态的分区（原有表单面） */
  /*
   * 关注指标小节：候选随任务类型/算法切换（state 的 useEffect 同步重置）；
   * TagInput 支持删减与自由输入——后端解析器对日志行里任意 key=value 通用。
   */
  const watchMetricsSection = {
    title: t('tn.secMetrics'),
    hint: t('tn.watchHint'),
    content: (
      <FieldStack>
        <TagInput
          values={watchMetrics}
          onChange={setWatchMetrics}
          options={(WATCH_METRICS[taskType === 'rl' ? rlType : taskType] ?? WATCH_METRICS.sft).map((k) => ({
            value: k,
            label: k,
          }))}
          placeholder={t('tn.watchPh')}
          emptyHint={t('tn.watchEmpty')}
        />
      </FieldStack>
    ),
  };

  const cliSections = [
    /* 运行位置：训练配置最上面的模块（先定在哪跑，再填跑什么） */
    runLocationSection,
    {
      title: t('tn.secType'),
      content: (
        <FieldStack>
          <Field label={t('tn.trainCmd')} hint={t('tn.trainCmdHint')}>
            <SegmentedControl
              value={taskType}
              onChange={(v) => setTaskType(v as TaskType)}
              options={[
                { value: 'sft', label: t('tn.optSft') },
                { value: 'pt', label: t('tn.optPt') },
                { value: 'rl', label: t('tn.optRl') },
              ]}
            />
          </Field>
          {/* 当前类型的一句话说明：先告诉用户该喂什么样的数据集，再去填 */}
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t(TASK_TYPE_DESC[taskType])}</p>
          {taskType === 'rl' && (
            <div className="bg-muted/40 border-border/60 rounded-lg border p-3.5">
              <div className="text-muted-foreground/80 mb-2.5 text-[11px] font-medium tracking-[0.08em] uppercase">
                {t('tn.rlAlgo')}
              </div>
              <Field label="rl_type" hint={t('tn.rlTypeHint')}>
                <SelectInput
                  value={rlType}
                  onChange={changeRlType}
                  options={RL_TYPE_OPTIONS.flatMap((g) =>
                    g.items.map((i) => ({ value: i.value, label: `${i.labelKey ? t(i.labelKey) : i.label} · ${t(g.group)}` })),
                  )}
                />
              </Field>
              {/* 该算法的专有参数（RLConfig 对应分段）：切算法即换一套面板 */}
              {(RL_PARAMS[rlType]?.length ?? 0) > 0 && (
                <>
                  <div className="text-muted-foreground/80 mt-3.5 mb-2.5 text-[11px] font-medium tracking-[0.08em] uppercase">
                    {t('tn.rlSpecific', { algo: rlType })}
                  </div>
                  {paramGrid(RL_PARAMS[rlType])}
                </>
              )}
              {/* 奖励通道（在线族）：GRPO 必须至少一条是 CLI 硬校验，缺了提交门也会拦 */}
              {isOnlineRl && (
                <>
                  <div className="text-muted-foreground/80 mt-3.5 mb-2.5 text-[11px] font-medium tracking-[0.08em] uppercase">
                    {t('tn.rewardChannel')}
                  </div>
                  {paramGrid(ONLINE_RL_PARAMS)}
                </>
              )}
            </div>
          )}
        </FieldStack>
      ),
    },
    {
      title: t('tn.secModelData'),
      content: (
        <FieldStack>
          <Field label={t('tn.modelLabel')} hint={t('tn.modelHint')}>
            <SearchSelect
              value={model}
              onChange={ckptField.onChange}
              options={modelOptions}
              placeholder={MODEL_PLACEHOLDER}
              display={ckptField.display}
              onEditingChange={setModelEditing}
              /* 注册表上千条：空输入不弹全量清单，键入后展示搜索结果 */
              searchOnly
            />
          </Field>
          {/*
           * LoRA 断点继续训：--adapters 指向训练产出的 checkpoint 目录，在原
           * adapter 上继续训练。params 键即 CLI flag（命令预览与后端拼装同源）。
           */}
          <Field label={t('tn.adaptersLabel')} hint={t('tn.adaptersHint')}>
            <Input
              value={String(params.adapters ?? '')}
              onChange={(e) => setParam('adapters', e.target.value)}
              placeholder="/root/.trainbench/train/<任务>/output/<run>/checkpoints/checkpoint"
            />
          </Field>
          <Field label={t('tn.datasetLabel')} hint={t('tn.datasetHint')}>
            <TagInput
              values={datasets}
              onChange={setDatasets}
              options={datasetOptions}
              placeholder="AI-ModelScope/alpaca-gpt4-data-zh"
            />
          </Field>
          {selfCognition && (
            <>
              {/* 联动身份字段：选了 self-cognition 数据集才出现，不填不让提交（见 submit 门） */}
              <Field label={t('tn.cognitionNameLabel')} hint={t('tn.cognitionNameHint')}>
                <Input
                  value={String(params.model_name ?? '')}
                  onChange={(e) => setParam('model_name', e.target.value)}
                  placeholder="swift-assistant"
                />
              </Field>
              <Field label={t('tn.cognitionAuthorLabel')} hint={t('tn.cognitionAuthorHint')}>
                <Input
                  value={String(params.model_author ?? '')}
                  onChange={(e) => setParam('model_author', e.target.value)}
                  placeholder="ModelScope"
                />
              </Field>
            </>
          )}
          {datasets.length > 0 && (
            <DatasetPreviewDialog
              dataset={datasets[0]}
              rows={previewRows}
              truncated={previewTruncated}
              loading={previewLoading}
              error={previewError}
              n={previewN}
              onN={setPreviewN}
              onFetch={loadPreview}
            />
          )}
          <Field label={t('tn.valLabel')} hint={t('tn.valHint')}>
            <TagInput
              values={valDatasets}
              onChange={setValDatasets}
              options={datasetOptions}
              placeholder={t('tn.optionalPh')}
            />
          </Field>
        </FieldStack>
      ),
    },
    {
      title: t('tn.tunerLabel'),
      content: (
        <FieldStack>
          <Field label="tuner" hint={t('tn.tunerHint')}>
            <SelectInput
              value={tuner}
              onChange={(v) => setTuner(v as Tuner)}
              options={[
                { value: 'lora', label: 'LoRA' },
                { value: 'full', label: t('tn.optFull') },
                { value: 'trainable_tokens', label: t('tn.optTokens') },
              ]}
            />
          </Field>
          {tuner === 'lora' && (
            /* LoRA 专有参数收进浅底子块：与通用参数拉开层次，切到全参时整体消失 */
            <div className="bg-muted/40 border-border/60 rounded-lg border p-3.5">
              <div className="text-muted-foreground/80 mb-2.5 text-[11px] font-medium tracking-[0.08em] uppercase">
                {t('tn.loraSpecific')}
              </div>
              {paramGrid(LORA_PARAMS)}
            </div>
          )}
        </FieldStack>
      ),
    },
    /* 运行位置组已上提到 cliSections 首位，这里只渲染其余参数组 */
    ...TRAIN_PARAMS.filter((g) => g.group !== 'tf.groupRun').map((g) => ({
      title: t(g.group),
      content: <FieldStack>{paramGrid(g.fields)}</FieldStack>,
    })),
    {
      title: t('tn.secPlugins'),
      content: (
        <FieldStack>
          <Field
            label={t('tn.pluginsLabel')}
            hint={t('tn.pluginsHint')}
          >
            <TagInput
              values={plugins}
              onChange={setPlugins}
              options={pluginOptions}
              placeholder="/path/to/plugin.py"
              emptyHint={t('tn.pluginsEmpty')}
            />
          </Field>
        </FieldStack>
      ),
    },
    /*
     * 关注指标候选集：key 与训练日志行的指标名同文。各算法的头部收敛信号——
     * rl 家族按算法分档（偏好系有 margins/accuracies，在线系有 reward，ppo 另有
     * critic 面板）；未来训练行多打的指标可自由输入补进来，前端解析器是通用的。
     */
    watchMetricsSection,
    /*
     * 显卡分配：展览模式整组隐藏（训练锁 remote，本机无卡可分配）；运行模式选
     * Twinkle Server 时同样整组隐藏（训练在远端 server 执行，本机卡号/张数无效）。
     * 本地档位 = 本机选卡 + 声明卡数两档；ray 只留声明卡数（落卡由集群调度器分配）。
     */
    ...(launch !== 'expo' && !isRemoteMode
      ? [
          {
            title: t('tn.secGpu'),
            hint: isRayMode ? t('tn.gpuPickHintRay') : t('tn.gpuPickHint'),
            content: (
              <FieldStack>
                <GpuPicker value={gpuSel} onChange={setGpuSel} allowLocal={!isRayMode} allowRayAddress={isRayMode} />
                {isOnlineRl && (
                  <RlGpuPlanner totalGpus={totalGpus} value={rlPlacement} onChange={setRlPlacement} teacherOpts={teacherOpts} expectedSegments={expectedSegments} />
                )}
                <ParallelPlanner
                  model={model}
                  structure={structure}
                  structureLoading={structureLoading}
                  structureError={structureError}
                  onFetchStructure={loadStructure}
                  groups={groups}
                  plan={plan}
                  onPlanChange={setPlan}
                  cards={gpuSel.mode === 'local' ? gpuSel.cards : []}
                  totalCards={Math.max(1, isOnlineRl && rlInfo.valid ? rlInfo.totalCards : totalGpus)}
                  cardsPool={isOnlineRl ? totalGpus : undefined}
                  placement={isOnlineRl ? rlPlacement : undefined}
                  onPlacementCommit={isOnlineRl ? (seg) => setRlPlacement((prev) => ({ ...prev, groups: seg })) : undefined}
                  memory={{
                    tuner,
                    loraRank,
                    batch: mBatch,
                    seqLen: mSeqLen,
                    gradCheckpoint: mGradCkpt,
                    cardBytes: estCardBytes,
                    cardLabel: estCardLabel,
                    /* spec → 显存口径：fsdp>1 ≈ ZeRO3；cp 并入激活缩减 */
                    estimate: (spec, zero) => structure
                      ? estimateMemorySharded(
                          { structure, tuner, loraRank, batch: mBatch, seqLen: mSeqLen, gradCheckpoint: mGradCkpt, dtypeBytes: 2, optimizerBytes: 8 },
                          { dp: spec.dp, tp: spec.tp, pp: spec.pp, zero: (spec.fsdp > 1 ? 3 : zero) as 0 | 1 | 2 | 3 },
                        )
                      : null,
                  }}
                />
              </FieldStack>
            ),
          },
        ]
      : []),
  ];

  return (
    <ConfigFormShell
      module={MODULES.train}
      title={t('tn.newTrain')}
      desc={t('tn.descCli', { taskType })}
      preview={preview}
      side={
        <StructurePanel
          model={model}
          editing={modelEditing}
          tuner={tuner}
          params={params}
          extraArgs={extraArgs}
          backend={plan.backend}
          parallel={plan.specs.model ?? NO_PARALLEL}
        />
      }
      fields={fields}
      extraArgs={extraArgs}
      onExtraArgsChange={setExtraArgs}
      warning={t('tn.tipCli')}
      actions={
        <Button onClick={() => void submit()} disabled={submitting}>
          <Zap /> {submitting ? t('tn.launching') : t('tn.launchBtn')}
        </Button>
      }
      sections={cliSections}
      onSubmit={() => submit()}
      assistantAutoOpen={Boolean(prefill?.context)}
      assistantIntro={prefill?.context ? prefillIntro('训练', prefill) : undefined}
      assistantConv={prefill?.context?.conv}
      assistantModel={prefill?.context?.model}
    />
  );
}
