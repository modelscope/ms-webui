import registryData from './registry.json';
import type { GraphEdge, GraphFrame, GraphNode, NodeParam } from './nodeTypes';
import type { MessageKey } from '@/i18n';

/**
 * 示例图（v6 契约版）：轨迹是唯一样本载荷——driver/generate 的数据口是
 * trajectory；评分列写回轨迹（score 出 trajectory）；训练目标由 advantage 写回轨迹，
 * advantage.trajectory 直接接管 train_step 的 batch。前向汇成单一 MODEL_OUTPUT 出口
 * （out），参考/教师信号接 advantage 的 ref_out 或 train_step 的 reference/teacher 口。
 * 离线算法的数据一律经 encode 节点：格式是节点参数（conversation / preference_pairs /
 * kto / seq_cls / embedding / reranker / decision），编出的 features 同时喂训练步与前向。
 *
 * 同一个预设按训练类型生成两种拓扑（新建编排时选）：
 * - lora：全图一个模型节点；参考/自教师就是策略模型自身，model_forward 的 disable_lora
 *   关掉 adapter（recipe 的 has_adapter → reference is model 分支）；产物经 merge 折进底座。
 * - full：参考是独立冻结模型节点（PPO 另加 weight_average 的 EMA 参考）；无 adapter 可合，
 *   checkpoint 的 model profile 直接作为产物。
 */
export type TrainType = 'lora' | 'full';

export interface Preset {
  key: string;
  label: MessageKey;
  desc: MessageKey;
  nodes: GraphNode[];
  edges: GraphEdge[];
  frames?: GraphFrame[];
  /** 画布真实的声明版本（preset 自身即当前版本，留空按 6 记；载入旧图时被覆盖） */
  version?: number;
}

export interface PresetDef {
  key: string;
  label: MessageKey;
  desc: MessageKey;
  build: (trainType: TrainType) => Preset;
}

const E = (from: string, fromPort: string, to: string, toPort: string, slot?: string): GraphEdge => ({
  id: `${from}.${fromPort}-${to}.${toPort}${slot ? `#${slot}` : ''}`,
  from,
  fromPort,
  to,
  toPort,
  ...(slot ? { slot } : {}),
});

type Params = NodeParam[] | undefined;
interface Spec {
  id: string;
  type: string;
  params?: Params;
  portSides?: GraphNode['portSides'];
}

const P = (label: string, value: string) => ({ label, value });

/* 布局规范（契约测试断言）：环成员主链从 x=262 起每列 262px、y=0 横向排开；只向主链供信号的
 * stage（帧成员）自下而上叠在消费者同列的上方（卡间 40px）；主链消费的资源（loss / scorer /
 * rollout，不是帧成员）放在消费者同列、帧顶之上；其余非环节点一律在左侧资源列（x=0，第二列
 * x=-262）按卡高自上而下排布；环外后处理接在主链末列之后。帧矩形由成员卡位置算出（frameOf），
 * 成员永远画在帧内，非成员永远在帧外。资源→消费者的边走顶部空带，CTRL 回环沿底部走，主链边只在
 * 相邻列之间。 */
const COL = 262;
const GAP = 40;
const NODE_W = 208;
/* 卡高：画布的名义高度公式（NodeCanvas.nominalHeight：头部 + 端口行 + 参数行，按 registry 的
 * 全部参数数），列间距与帧矩形都按它算；契约测试用同一公式从 registry.json 复算。 */
const cardH = (s: { type: string }) => {
  const c = (registryData.components as Record<string, { ports_in: unknown[]; ports_out: unknown[]; params: unknown[] }>)[s.type];
  return 72 + Math.max(c.ports_in.length, c.ports_out.length) * 20 + c.params.length * 19;
};

/** 不能进帧的节点类型（后端：Resource 不能进入循环）；above 栈里它们排在信号 stage 之上 */
const RESOURCE_TYPES = new Set(['loss', 'scorer', 'model', 'dataset', 'sampler', 'toolset', 'sandbox_env', 'rollout', 'group_rule']);

interface Layout {
  chain: Spec[];
  /** 消费者列上方的栈：信号 stage 按层贴近主链，资源统一抬到帧顶之上 */
  above?: Record<string, Spec[]>;
  left?: Spec[];
  left2?: Spec[];
  after?: Spec[];
}

function layout(spec: Layout): GraphNode[] {
  const nodes: GraphNode[] = [];
  const place = (s: Spec, x: number, y: number) =>
    nodes.push({ id: s.id, type: s.type, x, y, status: 'idle', ...(s.params ? { params: s.params } : {}), ...(s.portSides ? { portSides: s.portSides } : {}) });
  spec.chain.forEach((s, i) => place(s, COL * (i + 1), s.type === 'weight_sync' ? 760 : 0));
  const stacks = Object.entries(spec.above ?? {});
  const columnOf = (consumer: string) => {
    const index = spec.chain.findIndex((s) => s.id === consumer);
    if (index < 0) throw new Error(`layout: signal stack for unknown chain node ${consumer}`);
    return COL * (index + 1);
  };
  /* 自下而上叠：下一张卡贴着上一张卡的顶再留 GAP */
  const stackUp = (x: number, top: number, list: Spec[]) => {
    let cursor = top;
    for (const s of list) {
      place(s, x, cursor - cardH(s));
      cursor = cursor - cardH(s) - GAP;
    }
    return cursor;
  };
  let frameTop = -GAP;
  for (const [consumer, stack] of stacks) {
    frameTop = Math.min(frameTop, stackUp(columnOf(consumer), -GAP, stack.filter((s) => !RESOURCE_TYPES.has(s.type))) - GAP);
  }
  for (const [consumer, stack] of stacks) {
    stackUp(columnOf(consumer), frameTop - GAP, stack.filter((s) => RESOURCE_TYPES.has(s.type)));
  }
  const column = (list: Spec[] | undefined, x: number) => {
    let y = 0;
    for (const s of list ?? []) {
      place(s, x, y);
      y += cardH(s) + GAP;
    }
  };
  column(spec.left, 0);
  column(spec.left2, -COL);
  (spec.after ?? []).forEach((s, i) => place(s, COL * (spec.chain.length + 1 + i), 0));
  return nodes;
}

/* 帧矩形：包住全部成员卡（上下各留空带），右边界落在后处理列之前。 */
function frameOf(id: string, label: MessageKey, note: MessageKey, nodes: GraphNode[], memberIds: string[]): GraphFrame {
  const members = nodes.filter((n) => memberIds.includes(n.id));
  if (members.length !== memberIds.length) throw new Error(`frameOf ${id}: unknown member`);
  const top = Math.min(...members.map((n) => n.y)) - GAP;
  const bottom = Math.max(...members.map((n) => n.y + cardH(n))) + 60;
  // 与 NodeCanvas.frameBox 同式：帧包住成员卡的包围盒，右边界落在后处理列之前
  const right = Math.max(...members.map((n) => n.x)) + NODE_W + GAP;
  return { id, label, note, x: 222, y: top, w: right - 222, h: bottom - top, memberIds };
}

const TOKENIZER = 'Qwen/Qwen3.5-4B';
const MATH_SET = '["AI-MO/NuminaMath-TIR"]';
// 编码模板显式钉在 qwen3_5（Qwen3_5Template）；loader 的 model_type→template
// 自动解析同样命中，显式声明只是防 registry 演进漂移。
const TEMPLATE = '{"template": "qwen3_5"}';
/*
 * 思考体实测 2K token 上下：补全上限 3072（RL 的 rl_config.max_completion_length、
 * 生成的 max_tokens），vLLM 序列上限 4096（prompt ~150 + completion 3072）。
 */
const COMPLETION = '{"max_completion_length": 3072}';
const GEN_ARGS = '{"max_tokens": 3072, "temperature": 1.0}';
const SAMPLING = '{"temperature": 1.0}';
// vLLM 引擎参数用引擎自己的参数名（gpu_memory_utilization）；拼错的名字
// 会被 VLLMEngine 当无效参数滤掉，静默落回默认 0.7。
const ENGINE_ARGS = '{"max_model_len": 4096, "gpu_memory_utilization": 0.3}';

const modelNode = (id: string, trainType: TrainType, extra: Params = []): Spec => ({
  id, type: 'model', params: [P('model', TOKENIZER), P('train_type', trainType), ...(extra ?? [])],
});
const samplerNode = (id: string): Spec => ({
  id, type: 'sampler', params: [P('model', TOKENIZER), P('engine', 'vllm'), P('engine_args', ENGINE_ARGS), P('template_config', TEMPLATE)],
});
const trainNode = (id: string, lr: string, extra: Params = []): Spec => ({
  id, type: 'train_step',
  params: [P('lr', lr), P('gradient_accumulation_steps', '1'), P('micro_batch_size', '4'), ...(extra ?? [])],
  portSides: { then: 'left' },
});
// 在线 RL 的轨迹已由 rollout 编码：train_step / model_forward 只收已编码输入，不持有 tokenizer 参数。
const onlineTrain = (id: string, lr: string, extra: Params = []) => trainNode(id, lr, extra ?? []);
const refForward = (id: string, disableLora: boolean, extra: Params = []): Spec => ({
  id, type: 'model_forward',
  params: [P('outputs', '["logps"]'), P('disable_lora', String(disableLora)), ...(extra ?? [])],
});
const forward = (id: string, params: Params): Spec => ({ id, type: 'model_forward', params });
const offlineEncode = (id: string, format: string, modelConfig: string, extra: Params = []): Spec => ({
  id, type: 'encode',
  params: [P('tokenizer', TOKENIZER), P('template_config', TEMPLATE), P('model_config', modelConfig), P('format', format), ...(extra ?? [])],
});
const offlineTrain = (id: string, lr: string, modelConfig: string, extra: Params = []): Spec => ({
  id, type: 'train_step',
  params: [P('model_config', modelConfig), P('lr', lr), P('gradient_accumulation_steps', '1'), ...(extra ?? [])],
  portSides: { then: 'left' },
});
const loader = (id: string, source: 'prompts' | 'rows', size: string, extra: Params = []): Spec => ({
  id, type: 'dataloader', params: [P('batch_size', size), P('source', source), ...(extra ?? [])],
});
const dataset = (id: string, name: string, extra: Params = []): Spec => ({
  id, type: 'dataset', params: [P('dataset', name), ...(extra ?? [])],
});
const loss = (kind: string, extra: Params = []): Params => [P('kind', kind), ...(extra ?? [])];
const ckpt = (id: string): Spec => ({ id, type: 'checkpoint', params: [P('profile', 'model')] });
const merge = (id: string): Spec => ({ id, type: 'merge' });
const infer = (id: string): Spec => ({ id, type: 'infer', params: [P('infer_config', '{"sampler": "vllm"}')] });

/** 离线预设的尾部：LoRA 经 merge 折进底座，全参直接拿 checkpoint；infer 读同一数据集。 */
function offlineTail(prefix: string, trainType: TrainType, dataId: string, lastChainId: string) {
  const after = trainType === 'lora' ? [ckpt(`${prefix}_ckpt`), merge(`${prefix}_merge`), infer(`${prefix}_infer`)]
    : [ckpt(`${prefix}_ckpt`), infer(`${prefix}_infer`)];
  const edges = [E(lastChainId, 'step', `${prefix}_ckpt`, 'step')];
  if (trainType === 'lora') {
    edges.push(E(`${prefix}_ckpt`, 'artifact', `${prefix}_merge`, 'artifact'), E(`${prefix}_merge`, 'model', `${prefix}_infer`, 'artifact'));
  } else {
    edges.push(E(`${prefix}_ckpt`, 'artifact', `${prefix}_infer`, 'artifact'));
  }
  edges.push(E(dataId, 'data', `${prefix}_infer`, 'data'));
  return { after, edges };
}

/* 在线预设共用的 LoRA/全参参考链：返回参考前向节点、参考模型节点（全参）与边。 */
function referenceChain(prefix: string, trainType: TrainType, policyId: string, scoreId: string, refTarget: [string, string]) {
  const refsig = refForward(`${prefix}_refsig`, trainType === 'lora');
  const nodes = trainType === 'lora' ? [] : [{ id: `${prefix}_ref`, type: 'model', params: [P('model', TOKENIZER), P('train_type', 'full'), P('freeze', 'true')] }];
  const edges = [
    E(scoreId, 'trajectory', `${prefix}_refsig`, 'trajectory'),
    E(trainType === 'lora' ? policyId : `${prefix}_ref`, 'model', `${prefix}_refsig`, 'model'),
    E(`${prefix}_refsig`, 'out', refTarget[0], refTarget[1]),
  ];
  return { refsig, refModel: nodes[0], edges };
}

/**
 * GRPO：dataset→dataloader→driver→score→advantage→train→ckpt→infer；参考前向的 logps 接
 * advantage.ref_out（估计器把 ref_logps 写回轨迹，KL 锚在训练目标里）。loss 的 beta 显式
 * 给值：GRPOLoss 只在 beta>0 时读 ref_logps，缺省 0 会让整条参考链白算。
 * 温度一致：采样 1.0 与 train_step / model_forward 的 temperature 同值（环内校验）。
 */
const GRPO: PresetDef = {
  key: 'grpo', label: 'wf.presetGrpo', desc: 'wf.presetGrpoDesc',
  build(t) {
    const ref = referenceChain('g', t, 'g_policy', 'g_score', ['g_adv', 'ref_out']);
    const tail = offlineTail('g', t, 'g_data', 'g_train');
    const nodes = layout({
      chain: [
        { id: 'g_driver', type: 'streaming_driver', params: [P('tokenizer', TOKENIZER), P('template_config', TEMPLATE), P('rl_config', COMPLETION), P('generation_config', SAMPLING), P('async_mode', 'none'), P('max_staleness', '0'), P('num_generations', '4')] },
        { id: 'g_score', type: 'score' },
        { id: 'g_adv', type: 'advantage', params: [P('estimator', 'grpo'), P('num_generations', '4')] },
        onlineTrain('g_train', t === 'lora' ? '1e-4' : '1e-6', [P('temperature', '1.0')]),
        { id: 'g_sync', type: 'weight_sync', portSides: { after: 'right', then: 'left' } },
      ],
      above: {
        g_score: [{ id: 'g_scor', type: 'scorer', params: [P('kind', 'accuracy')] }],
        g_adv: [ref.refsig],
        g_train: [{ id: 'g_loss', type: 'loss', params: loss('grpo', [P('loss_kwargs', '{"beta": 0.04}')]) }],
      },
      left: [loader('g_loader', 'prompts', '4'), modelNode('g_policy', t)],
      left2: [dataset('g_data', MATH_SET), samplerNode('g_sampler'), ...(t === 'full' ? [ref.refModel] : [])],
      after: tail.after,
    });
    const edges: GraphEdge[] = [
      E('g_data', 'data', 'g_loader', 'data'),
      E('g_loader', 'source', 'g_driver', 'prompts'),
      E('g_sampler', 'sampler', 'g_driver', 'engine', 'engine'),
      E('g_scor', 'scorer', 'g_score', 'scorers', 'math'),
      E('g_driver', 'trajectory', 'g_score', 'trajectory'),
      E('g_score', 'trajectory', 'g_adv', 'trajectory'),
      E('g_adv', 'trajectory', 'g_train', 'batch'),
      E('g_loss', 'loss', 'g_train', 'loss'),
      E('g_policy', 'model', 'g_train', 'model'),
      ...(t === 'full' ? [E('g_train', 'model', 'g_ckpt', 'model')] : []),
      E('g_train', 'then', 'g_sync', 'after'),
      E('g_sync', 'then', 'g_driver', 'after'),
      E('g_sampler', 'sampler', 'g_sync', 'targets', 'targets'),
      E('g_policy', 'model', 'g_sync', 'model'),
      ...ref.edges, ...tail.edges,
    ];
    return {
      key: 'grpo', label: GRPO.label, desc: GRPO.desc, nodes, edges,
      frames: [frameOf('g_loop', 'wf.frameStreamLoop', 'wf.noteGrpo', nodes, ['g_driver', 'g_score', 'g_adv', 'g_train', 'g_sync', 'g_refsig'])],
    };
  },
};

/**
 * PPO（双模型）：在 GRPO 骨架上加 critic 线——独立 value 模型前向读 values（接 advantage 的
 * value_out，GAE 递推）。critic 的训练目标（returns/old_values）同样由 advantage 写回轨迹。
 * 全参另有 weight_average 把训练权重 EMA 进冻结参考（recipe 的 sync_ref_model）；LoRA 的参考
 * 就是禁 adapter 的策略自身，base 冻结即参考，没有 EMA 这一步。
 */
const PPO: PresetDef = {
  key: 'ppo', label: 'wf.presetPpo', desc: 'wf.presetPpoDesc',
  build(t) {
    const ref = referenceChain('p', t, 'p_policy', 'p_score', ['p_adv', 'ref_out']);
    const tail = offlineTail('p', t, 'p_data', 'p_train');
    const nodes = layout({
      chain: [
        { id: 'p_driver', type: 'streaming_driver', params: [P('tokenizer', TOKENIZER), P('template_config', TEMPLATE), P('rl_config', COMPLETION), P('generation_config', SAMPLING), P('async_mode', 'none'), P('max_staleness', '0'), P('num_generations', '4')] },
        { id: 'p_score', type: 'score' },
        { id: 'p_adv', type: 'advantage', params: [P('estimator', 'gae'), P('num_generations', '4'), P('kwargs', '{"gamma": 1.0, "gae_lambda": 0.95, "normalize": false, "kl_coef": 0.05, "kl_kind": "k1"}')] },
        onlineTrain('p_train', '1e-5', [P('temperature', '1.0')]),
        { id: 'p_sync', type: 'weight_sync', portSides: { after: 'right', then: 'left' } },
        ...(t === 'full' ? [{ id: 'p_wavg', type: 'weight_average', params: [P('mode', 'ema'), P('alpha', '0.9')] } as Spec] : []),
      ],
      above: {
        p_score: [{ id: 'p_scor', type: 'scorer', params: [P('kind', 'accuracy')] }],
        p_adv: [ref.refsig, forward('p_vsig', [P('outputs', '["values"]')])],
        p_train: [{ id: 'p_loss', type: 'loss', params: loss('ppo') }, onlineTrain('p_vtrain', '1e-5'), { id: 'p_vloss', type: 'loss', params: loss('ppo_value') }],
      },
      left: [loader('p_loader', 'prompts', '4'), modelNode('p_policy', t)],
      left2: [
        dataset('p_data', MATH_SET), samplerNode('p_sampler'),
        modelNode('p_value', t, [P('model_config', '{"task_type": "seq_cls", "num_labels": 1}')]),
        ...(t === 'full' ? [ref.refModel] : []),
      ],
      after: tail.after,
    });
    const edges: GraphEdge[] = [
      E('p_data', 'data', 'p_loader', 'data'),
      E('p_loader', 'source', 'p_driver', 'prompts'),
      E('p_sampler', 'sampler', 'p_driver', 'engine', 'engine'),
      E('p_scor', 'scorer', 'p_score', 'scorers', 'math'),
      E('p_driver', 'trajectory', 'p_score', 'trajectory'),
      E('p_score', 'trajectory', 'p_adv', 'trajectory'),
      E('p_driver', 'trajectory', 'p_vsig', 'trajectory'),
      E('p_value', 'model', 'p_vsig', 'model'),
      E('p_vsig', 'out', 'p_adv', 'value_out'),
      E('p_adv', 'trajectory', 'p_train', 'batch'),
      E('p_loss', 'loss', 'p_train', 'loss'),
      E('p_policy', 'model', 'p_train', 'model'),
      E('p_train', 'model', 'p_ckpt', 'model'),
      E('p_adv', 'trajectory', 'p_vtrain', 'batch'),
      E('p_vloss', 'loss', 'p_vtrain', 'loss'),
      E('p_value', 'model', 'p_vtrain', 'model'),
      E('p_train', 'then', 'p_sync', 'after'),
      E('p_sync', 'then', 'p_driver', 'after'),
      E('p_sampler', 'sampler', 'p_sync', 'targets', 'targets'),
      E('p_policy', 'model', 'p_sync', 'model'),
      ...(t === 'full' ? [
        E('p_train', 'step', 'p_wavg', 'step'),
        E('p_ref', 'model', 'p_wavg', 'target'),
        E('p_train', 'model', 'p_wavg', 'source'),
      ] : []),
      ...ref.edges, ...tail.edges,
    ];
    const members = ['p_driver', 'p_score', 'p_vsig', 'p_refsig', 'p_adv', 'p_train', 'p_vtrain', 'p_sync'];
    return {
      key: 'ppo', label: PPO.label, desc: PPO.desc, nodes, edges,
      frames: [frameOf('p_loop', 'wf.frameStreamLoop', 'wf.notePpo', nodes, t === 'full' ? [...members, 'p_wavg'] : members)],
    };
  },
};

/**
 * RFT（拒绝采样微调）：generate→score→select（整组 best_of_n）→CE 训练。
 * select 同时切批与对齐信号，不是零方差过滤（那是组规则的事）。
 */
const RFT: PresetDef = {
  key: 'rft', label: 'wf.presetRft', desc: 'wf.presetRftDesc',
  build(t) {
    const tail = offlineTail('r', t, 'r_data', 'r_train');
    const nodes = layout({
      chain: [
        loader('r_loader', 'prompts', '4'),
        { id: 'r_gen', type: 'generate', params: [P('num_generations', '8'), P('generation_config', GEN_ARGS)] },
        { id: 'r_score', type: 'score' },
        { id: 'r_sel', type: 'select', params: [P('select', 'best_of_n'), P('top_k', '1'), P('num_generations', '8')] },
        onlineTrain('r_train', '1e-4'),
        { id: 'r_sync', type: 'weight_sync', portSides: { after: 'right', then: 'left' } },
      ],
      above: {
        r_score: [{ id: 'r_scor', type: 'scorer', params: [P('kind', 'accuracy')] }],
        r_train: [{ id: 'r_loss', type: 'loss', params: loss('cross_entropy') }],
      },
      left: [modelNode('r_policy', t)],
      left2: [dataset('r_data', MATH_SET), samplerNode('r_sampler')],
      after: tail.after,
    });
    const selY = nodes.find((n) => n.id === 'r_sel');
    if (selY) selY.y = 260;
    const edges: GraphEdge[] = [
      E('r_data', 'data', 'r_loader', 'data'),
      E('r_loader', 'batch', 'r_gen', 'prompts'),
      E('r_sampler', 'sampler', 'r_gen', 'engine'),
      E('r_scor', 'scorer', 'r_score', 'scorers', 'math'),
      E('r_gen', 'trajectory', 'r_score', 'trajectory'),
      E('r_score', 'trajectory', 'r_sel', 'batch'),
      E('r_sel', 'batch', 'r_train', 'batch'),
      E('r_loss', 'loss', 'r_train', 'loss'),
      E('r_policy', 'model', 'r_train', 'model'),
      E('r_train', 'then', 'r_sync', 'after'),
      E('r_policy', 'model', 'r_sync', 'model'),
      E('r_sampler', 'sampler', 'r_sync', 'targets', 'targets'),
      E('r_sync', 'then', 'r_loader', 'after'),
      ...tail.edges,
    ];
    return {
      key: 'rft', label: RFT.label, desc: RFT.desc, nodes, edges,
      frames: [frameOf('r_loop', 'wf.frameTrainLoop', 'wf.noteRft', nodes, ['r_loader', 'r_gen', 'r_score', 'r_sel', 'r_train', 'r_sync'])],
    };
  },
};

/**
 * OPSD（单教师在线蒸馏）：学生生成的轨迹先经 privileged_view 按行内 teacher_prompt 列重编
 * 出教师视图，再由教师前向读 logps 接 train_step.teacher。教师是谁由连线决定：LoRA 下是
 * 策略自身禁 adapter（disable-adapter self-teacher），全参下是独立冻结模型（--teacher_model）；
 * 把 disable_lora 关掉就是 dynamic self-teacher。数据集是插件集（opsd_numina，带 teacher_prompt 列）。
 */
const OPSD: PresetDef = {
  key: 'opsd', label: 'wf.presetOpsd', desc: 'wf.presetOpsdDesc',
  build(t) {
    const tail = offlineTail('o', t, 'o_data', 'o_train');
    const teacherFwd = refForward('o_tsig', t === 'lora');
    const nodes = layout({
      chain: [
        loader('o_loader', 'prompts', '4'),
        { id: 'o_gen', type: 'generate', params: [P('num_generations', '4'), P('generation_config', GEN_ARGS)] },
        { id: 'o_priv', type: 'privileged_view', params: [P('tokenizer', TOKENIZER), P('template_config', TEMPLATE)] },
        onlineTrain('o_train', '1e-4'),
      ],
      above: { o_train: [{ id: 'o_loss', type: 'loss', params: loss('opsd') }, teacherFwd] },
      left: [modelNode('o_policy', t)],
      left2: [
        dataset('o_data', '["opsd_numina#16"]', [P('external_plugins', '["examples/v5/rl/opsd/opsd_plugin.py"]')]),
        samplerNode('o_sampler'),
        ...(t === 'full' ? [{ id: 'o_teach', type: 'model', params: [P('model', TOKENIZER), P('train_type', 'full'), P('freeze', 'true')] } as Spec] : []),
      ],
      after: tail.after,
    });
    const edges: GraphEdge[] = [
      E('o_data', 'data', 'o_loader', 'data'),
      E('o_loader', 'batch', 'o_gen', 'prompts'),
      E('o_sampler', 'sampler', 'o_gen', 'engine'),
      E('o_gen', 'trajectory', 'o_priv', 'trajectory'),
      E('o_priv', 'trajectory', 'o_tsig', 'trajectory'),
      E(t === 'lora' ? 'o_policy' : 'o_teach', 'model', 'o_tsig', 'model'),
      E('o_tsig', 'out', 'o_train', 'teacher'),
      E('o_gen', 'trajectory', 'o_train', 'batch'),
      E('o_loss', 'loss', 'o_train', 'loss'),
      E('o_policy', 'model', 'o_train', 'model'),
      ...(t === 'full' ? [E('o_train', 'model', 'o_ckpt', 'model')] : []),
      E('o_train', 'then', 'o_loader', 'after'),
      ...tail.edges,
    ];
    return {
      key: 'opsd', label: OPSD.label, desc: OPSD.desc, nodes, edges,
      frames: [frameOf('o_loop', 'wf.frameTrainLoop', 'wf.noteOpsd', nodes, ['o_loader', 'o_gen', 'o_priv', 'o_tsig', 'o_train'])],
    };
  },
};

/**
 * RSI（研究迭代）：多轮 agentic 主链——rollout 引擎在沙箱里跑 tool-calling episodes
 * （工具集声明、环境 lease），generate 的 episode 口替换裸采样；判官是 score 的评分函数参数。
 */
const RSI: PresetDef = {
  key: 'rsi', label: 'wf.presetRsi', desc: 'wf.presetRsiDesc',
  build(t) {
    const tail = offlineTail('i', t, 'i_data', 'i_train');
    const nodes = layout({
      chain: [
        loader('i_loader', 'prompts', '4'),
        { id: 'i_gen', type: 'generate', params: [P('num_generations', '4'), P('generation_config', GEN_ARGS)] },
        { id: 'i_score', type: 'score' },
        { id: 'i_adv', type: 'advantage', params: [P('estimator', 'grpo'), P('num_generations', '4')] },
        onlineTrain('i_train', '1e-4', [P('temperature', '1.0')]),
        { id: 'i_sync', type: 'weight_sync', portSides: { after: 'right', then: 'left' } },
      ],
      above: {
        i_gen: [{ id: 'i_roll', type: 'rollout', params: [P('tokenizer', TOKENIZER), P('template_config', TEMPLATE), P('max_turns', '6')] }],
        i_score: [{ id: 'i_scor', type: 'scorer', params: [P('kind', 'accuracy')] }],
        i_train: [{ id: 'i_loss', type: 'loss', params: loss('grpo') }],
      },
      left: [modelNode('i_policy', t), { id: 'i_tool', type: 'toolset', params: [P('plugins', '[]')] } as Spec, { id: 'i_env', type: 'sandbox_env' } as Spec],
      left2: [dataset('i_data', MATH_SET), samplerNode('i_sampler')],
      after: tail.after,
    });
    const advY = nodes.find((n) => n.id === 'i_adv');
    if (advY) advY.y = 260;
    const edges: GraphEdge[] = [
      E('i_data', 'data', 'i_loader', 'data'),
      E('i_loader', 'batch', 'i_gen', 'prompts'),
      E('i_sampler', 'sampler', 'i_roll', 'sampler'),
      E('i_tool', 'tools', 'i_roll', 'tools'),
      E('i_env', 'env', 'i_roll', 'env'),
      E('i_roll', 'rollout', 'i_gen', 'episode'),
      E('i_scor', 'scorer', 'i_score', 'scorers', 'math'),
      E('i_gen', 'trajectory', 'i_score', 'trajectory'),
      E('i_score', 'trajectory', 'i_adv', 'trajectory'),
      E('i_adv', 'trajectory', 'i_train', 'batch'),
      E('i_loss', 'loss', 'i_train', 'loss'),
      E('i_policy', 'model', 'i_train', 'model'),
      E('i_train', 'then', 'i_sync', 'after'),
      E('i_policy', 'model', 'i_sync', 'model'),
      E('i_sampler', 'sampler', 'i_sync', 'targets', 'targets'),
      E('i_sync', 'then', 'i_loader', 'after'),
      ...tail.edges,
    ];
    return {
      key: 'rsi', label: RSI.label, desc: RSI.desc, nodes, edges,
      frames: [frameOf('i_loop', 'wf.frameEpisodeLoop', 'wf.noteRsi', nodes, ['i_loader', 'i_gen', 'i_score', 'i_adv', 'i_train', 'i_sync'])],
    };
  },
};

/**
 * SFT（监督微调）：dataset→dataloader(rows)→encode(conversation)→train_step。编码在 encode
 * 节点按 tokenizer 参数完成（labels shift 按离线规则）；训练帧成员只有迭代器、编码与训练步。
 */
const SFT: PresetDef = {
  key: 'sft', label: 'wf.presetSft', desc: 'wf.presetSftDesc',
  build(t) {
    const tail = offlineTail('s', t, 's_data', 's_train');
    const nodes = layout({
      chain: [loader('s_loader', 'rows', '8'), offlineEncode('s_enc', 'conversation', '{}'), offlineTrain('s_train', t === 'lora' ? '1e-4' : '1e-5', '{}', [P('micro_batch_size', '4')])],
      above: { s_train: [{ id: 's_loss', type: 'loss', params: loss('cross_entropy') }] },
      left: [modelNode('s_policy', t), dataset('s_data', '["AI-ModelScope/alpaca-gpt4-data-en"]')],
      after: tail.after,
    });
    const edges: GraphEdge[] = [
      E('s_data', 'data', 's_loader', 'data'),
      E('s_loader', 'batch', 's_enc', 'batch'),
      E('s_enc', 'features', 's_train', 'batch'),
      E('s_loss', 'loss', 's_train', 'loss'),
      E('s_policy', 'model', 's_train', 'model'),
      E('s_train', 'then', 's_loader', 'after'),
      ...tail.edges,
    ];
    return {
      key: 'sft', label: SFT.label, desc: SFT.desc, nodes, edges,
      frames: [frameOf('s_loop', 'wf.frameTrainLoop', 'wf.noteSft', nodes, ['s_loader', 's_enc', 's_train'])],
    };
  },
};

/**
 * DPO（偏好对）：encode(format=preference_pairs) 把配对行编成 chosen/rejected 交错批，同一份
 * features 喂训练步与参考前向；参考 logps 接 train_step.reference。参考是谁由连线决定（LoRA：
 * 策略自身禁 adapter；全参：独立冻结模型）。数据集必须是配对格式。
 */
const DPO: PresetDef = {
  key: 'dpo', label: 'wf.presetDpo', desc: 'wf.presetDpoDesc',
  build(t) {
    const tail = offlineTail('d', t, 'd_data', 'd_train');
    const nodes = layout({
      chain: [loader('d_loader', 'rows', '4'), offlineEncode('d_enc', 'preference_pairs', '{}'), offlineTrain('d_train', t === 'lora' ? '5e-6' : '1e-6', '{}', [P('micro_batch_size', '4'), P('metrics', '["DPOMetric"]')])],
      above: { d_train: [{ id: 'd_loss', type: 'loss', params: loss('dpo') }, refForward('d_rsig', t === 'lora')] },
      left: [modelNode('d_policy', t), ...(t === 'full' ? [{ id: 'd_ref', type: 'model', params: [P('model', TOKENIZER), P('train_type', 'full'), P('freeze', 'true')] } as Spec] : []), dataset('d_data', '["hjh0119/shareAI-Llama3-DPO-zh-en-emoji#10000"]')],
      after: tail.after,
    });
    const edges: GraphEdge[] = [
      E('d_data', 'data', 'd_loader', 'data'),
      E('d_loader', 'batch', 'd_enc', 'batch'),
      E('d_enc', 'features', 'd_rsig', 'trajectory'),
      E('d_enc', 'features', 'd_train', 'batch'),
      E(t === 'lora' ? 'd_policy' : 'd_ref', 'model', 'd_rsig', 'model'),
      E('d_rsig', 'out', 'd_train', 'reference'),
      E('d_loss', 'loss', 'd_train', 'loss'),
      E('d_policy', 'model', 'd_train', 'model'),
      ...(t === 'full' ? [E('d_train', 'model', 'd_ckpt', 'model')] : []),
      E('d_train', 'then', 'd_loader', 'after'),
      ...tail.edges,
    ];
    return {
      key: 'dpo', label: DPO.label, desc: DPO.desc, nodes, edges,
      frames: [frameOf('d_loop', 'wf.frameTrainLoop', 'wf.noteDpo', nodes, ['d_loader', 'd_enc', 'd_rsig', 'd_train'])],
    };
  },
};

/**
 * KTO：encode(format=kto) 出三路——completion 批（features）、mismatched KL 批（kl_features）、
 * 逐行 label。参考前向读 features 的 logps 接 reference；KL 批分别过策略前向与参考前向，
 * kl_estimate 把两组序列 logp 相减取均值 clamp 成 z_kl，与 label 一起经 lanes 进训练步
 * （KTOLoss 的 label / z_kl 形参）。不接 z_kl 即 calculate_KL=false。
 */
const KTO: PresetDef = {
  key: 'kto', label: 'wf.presetKto', desc: 'wf.presetKtoDesc',
  build(t) {
    const tail = offlineTail('k', t, 'k_data', 'k_train');
    const refId = t === 'lora' ? 'k_policy' : 'k_ref';
    const nodes = layout({
      chain: [loader('k_loader', 'rows', '4'), offlineEncode('k_enc', 'kto', '{}'), offlineTrain('k_train', '5e-6', '{}', [P('micro_batch_size', '4')])],
      above: {
        k_enc: [{ id: 'k_zkl', type: 'kl_estimate' } as Spec, refForward('k_rsig', t === 'lora')],
        k_train: [
          { id: 'k_loss', type: 'loss', params: loss('kto') },
          forward('k_klpol', [P('outputs', '["logps"]')]),
          refForward('k_klref', t === 'lora'),
        ],
      },
      left: [modelNode('k_policy', t), ...(t === 'full' ? [{ id: 'k_ref', type: 'model', params: [P('model', TOKENIZER), P('train_type', 'full'), P('freeze', 'true')] } as Spec] : []), dataset('k_data', '["AI-ModelScope/ultrafeedback-binarized-preferences-cleaned-kto#10000"]')],
      after: tail.after,
    });
    const edges: GraphEdge[] = [
      E('k_data', 'data', 'k_loader', 'data'),
      E('k_loader', 'batch', 'k_enc', 'batch'),
      E('k_enc', 'features', 'k_rsig', 'trajectory'),
      E('k_enc', 'features', 'k_train', 'batch'),
      E(refId, 'model', 'k_rsig', 'model'),
      E('k_rsig', 'out', 'k_train', 'reference'),
      E('k_enc', 'kl_features', 'k_klref', 'trajectory'),
      E('k_enc', 'kl_features', 'k_klpol', 'trajectory'),
      E(refId, 'model', 'k_klref', 'model'),
      E('k_policy', 'model', 'k_klpol', 'model'),
      E('k_klpol', 'out', 'k_zkl', 'policy'),
      E('k_klref', 'out', 'k_zkl', 'reference'),
      E('k_enc', 'kl_features', 'k_zkl', 'batch'),
      E('k_zkl', 'z_kl', 'k_train', 'lanes', 'z_kl'),
      E('k_enc', 'label', 'k_train', 'lanes', 'label'),
      E('k_loss', 'loss', 'k_train', 'loss'),
      E('k_policy', 'model', 'k_train', 'model'),
      ...(t === 'full' ? [E('k_train', 'model', 'k_ckpt', 'model')] : []),
      E('k_train', 'then', 'k_loader', 'after'),
      ...tail.edges,
    ];
    return {
      key: 'kto', label: KTO.label, desc: KTO.desc, nodes, edges,
      frames: [frameOf('k_loop', 'wf.frameTrainLoop', 'wf.noteKto', nodes, ['k_loader', 'k_enc', 'k_klref', 'k_klpol', 'k_rsig', 'k_zkl', 'k_train'])],
    };
  },
};

/** 任务专用头的离线预设公共骨架：dataset→dataloader(rows)→encode(format)→train_step。 */
function supervised(key: string, label: MessageKey, desc: MessageKey, note: MessageKey, opts: {
  dataset: string; model: string; modelConfig: string; format: string; loss: Params; lr: string; metrics?: string; batchSize?: string;
}): PresetDef {
  return {
    key, label, desc,
    build(t) {
      const tail = offlineTail('t', t, 't_data', 't_train');
      const nodes = layout({
        chain: [
          loader('t_loader', 'rows', opts.batchSize ?? '4'),
          offlineEncode('t_enc', opts.format, opts.modelConfig),
          offlineTrain('t_train', opts.lr, opts.modelConfig, [
            P('micro_batch_size', opts.batchSize ?? '4'), ...(opts.metrics ? [P('metrics', opts.metrics)] : []),
          ]),
        ],
        left: [{ id: 't_policy', type: 'model', params: [P('model', opts.model), P('train_type', t), P('model_config', opts.modelConfig)] } as Spec, dataset('t_data', opts.dataset)],
        above: { t_train: [{ id: 't_loss', type: 'loss', params: opts.loss }] },
        after: tail.after,
      });
      const edges: GraphEdge[] = [
        E('t_data', 'data', 't_loader', 'data'),
        E('t_loader', 'batch', 't_enc', 'batch'),
        E('t_enc', 'features', 't_train', 'batch'),
        E('t_loss', 'loss', 't_train', 'loss'),
        E('t_policy', 'model', 't_train', 'model'),
        ...(t === 'full' ? [E('t_train', 'model', 't_ckpt', 'model')] : []),
        E('t_train', 'then', 't_loader', 'after'),
        ...tail.edges,
      ];
      return {
        key, label, desc, nodes, edges,
        frames: [frameOf('t_loop', 'wf.frameTrainLoop', note, nodes, ['t_loader', 't_enc', 't_train'])],
      };
    },
  };
}

const EMBEDDING = supervised('embedding', 'wf.presetEmbedding', 'wf.presetEmbeddingDesc', 'wf.noteEmbedding', {
  dataset: '["sentence-transformers/stsb:positive#2000"]', model: TOKENIZER, modelConfig: '{"task_type": "embedding"}',
  format: 'embedding', loss: loss('infonce'), lr: '5e-5', metrics: '["EmbeddingMetric"]', batchSize: '8',
});
const RERANKER = supervised('reranker', 'wf.presetReranker', 'wf.presetRerankerDesc', 'wf.noteReranker', {
  dataset: '["MTEB/scidocs-reranking#2000"]', model: TOKENIZER, modelConfig: '{"task_type": "reranker"}',
  format: 'reranker', loss: loss('pointwise_reranker'), lr: '1e-5', batchSize: '2',
});
const SEQ_CLS = supervised('seq_cls', 'wf.presetSeqCls', 'wf.presetSeqClsDesc', 'wf.noteSeqCls', {
  dataset: '["hc3-zh:finance_cls#2000"]', model: TOKENIZER,
  modelConfig: '{"task_type": "seq_cls", "num_labels": 2, "problem_type": "single_label_classification"}',
  format: 'seq_cls', loss: loss('seq_cls', [P('loss_kwargs', '{"problem_type": "single_label_classification", "num_labels": 2}')]),
  lr: '1e-5', batchSize: '2',
});

/**
 * Decision（JEV 决策打分）：kev 的 decision 头按 task_type=decision 编码（行带 target_probs），
 * scoring 损失，DecisionScoringMetric；训练完先在评测集上做温度校准（独立任务，写回 head），
 * 再保存 checkpoint（head sidecar 随 checkpoint 一起落盘）。
 */
const DECISION: PresetDef = {
  key: 'decision', label: 'wf.presetDecision', desc: 'wf.presetDecisionDesc',
  build(t) {
    const modelConfig = '{"task_type": "decision"}';
    const nodes = layout({
      chain: [
        loader('t_loader', 'rows', '4'),
        offlineEncode('t_enc', 'decision', modelConfig),
        offlineTrain('t_train', '1e-5', modelConfig, [P('metrics', '["DecisionScoringMetric"]')]),
      ],
      // 校准集是独立的数据集节点（recipe 在 eval 集上拟合温度）：val_dataset 命名留出集，与训练集分开
      left: [
        { id: 't_policy', type: 'model', params: [P('model', 'jaredpalmer/kev-0.8b'), P('train_type', t), P('model_config', modelConfig)] } as Spec,
        dataset('t_data', '["ZefanCai/Open-Jev#200"]'),
        dataset('t_cdata', '[]', [P('dataset_config', '{"val_dataset": ["ZefanCai/Open-Jev-v1.1#100"]}')]),
      ],
      above: { t_train: [{ id: 't_loss', type: 'loss', params: loss('scoring') }] },
      after: [
        { id: 't_calib', type: 'temperature_calibration', params: [P('tokenizer', 'jaredpalmer/kev-0.8b'), P('model_config', modelConfig)] },
        ckpt('t_ckpt'), ...(t === 'lora' ? [merge('t_merge')] : []), infer('t_infer'),
      ],
    });
    const edges: GraphEdge[] = [
      E('t_data', 'data', 't_loader', 'data'),
      E('t_loader', 'batch', 't_enc', 'batch'),
      E('t_enc', 'features', 't_train', 'batch'),
      E('t_loss', 'loss', 't_train', 'loss'),
      E('t_policy', 'model', 't_train', 'model'),
      E('t_train', 'model', 't_calib', 'model'),
      E('t_cdata', 'data', 't_calib', 'data'),
      E('t_calib', 'model', 't_ckpt', 'model'),
      E('t_train', 'step', 't_ckpt', 'step'),
      ...(t === 'lora'
        ? [E('t_ckpt', 'artifact', 't_merge', 'artifact'), E('t_merge', 'model', 't_infer', 'artifact')]
        : [E('t_ckpt', 'artifact', 't_infer', 'artifact')]),
      E('t_data', 'data', 't_infer', 'data'),
      E('t_train', 'then', 't_loader', 'after'),
    ];
    return {
      key: 'decision', label: DECISION.label, desc: DECISION.desc, nodes, edges,
      frames: [frameOf('t_loop', 'wf.frameTrainLoop', 'wf.noteDecision', nodes, ['t_loader', 't_enc', 't_train'])],
    };
  },
};

/** 深拷贝一张预设图并把节点状态复位——编辑页载入示例/切换示例用。 */
export const clonePreset = (p: Preset): Preset => ({
  ...p,
  nodes: p.nodes.map((n) => ({ ...n, status: 'idle', params: n.params?.map((x) => ({ ...x })) })),
  edges: p.edges.map((e) => ({ ...e })),
  frames: (p.frames ?? []).map((f) => ({ ...f, memberIds: f.memberIds ? [...f.memberIds] : undefined })),
});

export const PRESET_DEFS: PresetDef[] = [GRPO, PPO, RFT, OPSD, SFT, DPO, KTO, EMBEDDING, RERANKER, SEQ_CLS, DECISION, RSI];

export const presetDefOf = (key: string): PresetDef | undefined => PRESET_DEFS.find((d) => d.key === key);

export const buildPreset = (key: string, trainType: TrainType): Preset => {
  const def = presetDefOf(key);
  if (!def) throw new Error(`unknown preset ${key}`);
  return def.build(trainType);
};

/** 卡片与下拉用的定义列表；图本身按训练类型现建（见 buildPreset）。 */
export const PRESETS: Preset[] = PRESET_DEFS.map((d) => d.build('lora'));

export const DEFAULT_PRESET = PRESETS[0];
