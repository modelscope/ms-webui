// Copyright (c) ModelScope Contributors. All rights reserved.

import {
  createResearch,
  getResearch,
  updateResearch,
  type ResearchIteration,
  type ResearchTrainConfig,
} from '../api/research';
import { installChallenger, listChallengers } from '../api/challenger';
import { startDeploy } from '../api/deploy';
import { startExport } from '../api/export';
import { pruneCheckpoints, startTrain } from '../api/train';
import { defineTool, type AgentTool } from './tools';
import { apiBase } from '../api/base';

/* Flags owned by the training executor (output_dir/model/dataset/tuner etc.): TrainBench composes these CLI keys itself when starting a task; same-named keys in params produce duplicated argv that the parser rejects as a conflict. start_train strips them when merging the snapshot and call args - legacy dirty snapshots self-heal at this layer too. */
const TRAIN_OWNED_KEYS = new Set([
  /* Must be updated in sync with the same-named set in vite.config.ts (front/back cannot share imports; missing either side silently disables the owned-key defense) */
  'model', 'dataset', 'val_dataset', 'tuner', 'external_plugins', 'nproc_per_node', 'output_dir',
]);

/** Research agent tool surface: interview convergence (create_research), record maintenance (update_research), checkpoint query (list_checkpoints), in-loop training start (start_train, with approval), Challenger component library (list/install). RESEARCH_GUIDE, a peer of WORKBENCH_GUIDE, is exported below and injected by ChatPage in Auto Research mode. The execution plane all goes through vite middleware; the watcher handles state transitions and events. */

/* Research behavior guide (standing injection in Auto Research mode). Four interview steps + guardrails - metrics are unrestricted but must be mechanically executable (frozen data + scoring method + threshold + direction); evaluation cost is a design obligation; Challenger components first, inheritance second, writing from scratch last. */
export const RESEARCH_GUIDE = [
  '## Auto Research 指引',
  '- 访谈四步收敛：①目标与数据现状（原始数据在哪、什么格式）②达标标准量化为 metric——必须机械可执行：冻结的 held-out 评测数据 + 判分方式（evalscope 基准或自定义判分脚本）+ 阈值 + 方向；主观标准就提议 rubric 让用户确认。评测耗时是设计义务：样本量（limit）、评测时机、基准大小都要权衡，宁可小而快。③评测时机三选一：during=训练自带评测省一次起卡（数据量小时）；parallel=有空卡时边训边评看中期趋势；checkpoint=训完对最新 ckpt 评（默认）。④预算（迭代轮数上限）与决策规则：达标收工 / 未达标 Challenger 迭代 / 预算耗尽或平台期上报用户。',
  '- 访谈完成后用 create_research 落Auto Research 会话（此后训练期间挂起，事件会自动唤醒你），然后准备第一版数据（预处理脚本 run_script / Challenger 组件），数据就绪后 start_train 首轮训练（会弹一次启动审批）。',
  '- 任务启动形态分界：Auto Research 循环内的迭代训练用 start_train（审批后启动，事件自动接续）；但用户不在Auto Research 循环里发的普通请求（闲聊、问询、让建一次性任务）一律走 create_* —— 出"前往查看"按钮由用户自己跳转后点启动，不要代替用户启动，也不要绕到后台脚本直跑。只有用户明确说"直接启动/不用等我确认"才升级为自动执行。',
  '- 训练方式在访谈时与用户对齐，例如 SFT 或偏好对训练（start_train 的 task_type=rl 配 dpo 等，从轨迹或同题多次尝试构造 chosen/rejected）与在线 RL（grpo 等，需 reward 进训练环——orm 通道或 verifier，与Auto Research metric 是两回事）都在方案空间；Auto Research 评测始终训后对 checkpoint 离线做，不要求嵌进训练环。要代码而非命令行时用 swift.dev.recipe 的 run_* 入口（read_skill recipe-guide.md）。',
  '- 回合结束前必须处于三态之一，否则Auto Research 会停摆且无人唤醒你：①有后台任务在飞（run_script 脚本 / start_train 训练，终态事件会自动叫醒你）；②审批卡正在等用户点（直接调工具触发，如 start_train——不要用文字说"等用户审批"，那样既不弹卡也不会有任何事件）；③Auto Research 已达终态（done / escalated / stopped）并给出总结。需要用户拍板的决策用提问落进回复内容，但本轮能推进的动作（跑脚本、起训练）一律先挂上。启动后台脚本后回合就自然收尾等唤醒——不要留在回合里反复 read_script_log 盯进度，它只用于中途诊断（怀疑跑偏/失败归因）。',
  '- 每轮迭代用 update_research 记 note（改了什么、为什么）并维护 iterations 数组（index/dataVersion/trainTaskId/score 原样带回再加新条目）。事件文本里带的记录信息以服务端为准，改动前先读最新 session。',
  '- metric 用自建判分（metric_kind=custom）时：训练完成事件会把评测交还给你——对最新 checkpoint 用 run_script 跑自己的判分脚本（脚本完成会自动通知），分数写进该迭代的 score，达标与否由你对照阈值判断；evalscope 基准则由平台自动起评。',
  '- Challenger 数据生成组件优先：list_challengers 看可用组件，install_challenger 装进工作空间后 run_script 跑（带参）；不合适才 read_file 读组件源码、edit_file 继承改写。护栏不可拆：评测集冻结（生成组件绝不读评测数据）；新数据必须落新版本目录；生成数据过行级校验才进训练。',
  '- 控制调研面，别把Auto Research 做成源码考古：swift 的模板/loss/数据管线是框架既有能力，直接信任使用——不 read_swift_source 自证内部行为，数据验证三条即止（可编码、带监督 token、不超 max_length）；评测基准在数据集注册表里就交给平台自动评（evalscope），只有平台没有的指标才自建判分脚本。调研型脚本（探针/审计）累计超过三四个就停下来先推进主线训练。',
  '- 里程碑必须记录：每完成一版数据（构造+验证通过）、每次关键诊断结论，都用 update_research 记进 iterations（可只填 index/dataVersion/note）再继续下一步——Auto Research 页的进展可见性、停摆后的断点恢复、stall 唤醒的定位全部依赖这份记录，埋头干活不记录等于把进度藏起来。',
  '- 踩坑与结论沉淀进 workspace/EXPERIMENTS.md：排障确认根因后把"现象/根因/修法"三行 prepend 到文件头（先读再整写或 edit_file 顶部插入），Auto Research 收口时把实验结论（数据版本×分数×取舍）也补记——该文件头部会常驻注入你的上下文、跨Auto Research 跨会话生效，开新迭代前先看它避免重蹈已修过的坑。',
  '- 训练失败/失联先 list_checkpoints 查断点，倾向 --resume_from_checkpoint 续跑（start_train 的 params 里传 resume_from_checkpoint=<ckpt 绝对路径>）；事件里嵌的日志尾不够用时 read_task_log 深读归因；连续失败或无断点停止并上报。',
  '- 上报与收工同样走对话：达标总结（最终 checkpoint 路径、各轮分数、数据版本谱系），并可用 deploy_checkpoint 把最佳 checkpoint 直接部署成可对话服务（LoRA 免合并，就绪后对话页即可与它对话）或 export_checkpoint 固化/推 Hub；预算耗尽给出判断（数据问题还是方案上限）。Auto Research 随时可在"Auto Research"页停止。',
].join('\n');

/** Research toolset (mounted by the home page in Auto Research mode; conv/model come from the current conversation and selected model column) */
export function researchTools(conv: string, model: string): AgentTool[] {
  const str = (v: unknown): string => String(v ?? '').trim();

  const create = defineTool(
    {
      type: 'function',
      function: {
        name: 'create_research',
        description:
          '访谈收敛后创建Auto Research 会话：此后训练期间会话挂起，训练/评测的状态跃迁会以事件自动唤醒你继续决策。' +
          'Auto Research 短名（name）与评测要素齐备再调（详见指引）：量化 metric、评测时机、阈值方向、预算。短名是列表标题，要一目了然',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Auto Research 短名（2~16 字、一目了然，如"数学推理蒸馏对比"）——Auto Research 列表的标题；完整目标写 goal' },
            goal: { type: 'string', description: 'Auto Research 目标（一句话，Auto Research 页与事件里引用）' },
            base_model: { type: 'string', description: '被训练的底座模型（hub id 或本地路径）' },
            eval_mode: {
              type: 'string',
              enum: ['during', 'checkpoint', 'parallel'],
              description: '评测时机：during=训练自带评测；checkpoint=训完评最新 ckpt（默认）；parallel=有空卡时边训边评',
            },
            eval_dataset: {
              type: 'string',
              description:
                '评测数据。evalscope 通道必须填注册表精确名（全名单用 env_info 工具查"可用基准"一' +
                '节，选定后 env_info {"benchmark":"名"} 查该基准的 subset 值域，小写下划线形，如 live_code_bench / humaneval / mbpp / gsm8k）——limit 走单独' +
                '参数；需要特定版本/subset 时写成"精确名 (subset)"注记（如 live_code_bench (release_v6)），' +
                '平台会拆成注册名 + subset_list 经 --eval_dataset_args 透传，不会丢语义。自定义 held-out 数据集' +
                '走 custom 判分通道。',
              },
metric_name: {
              type: 'string',
              description: '判分指标名：evalscope 报告里的 metric 名（如 mean_acc / acc）；自定义判分时填判分输出的指标名',
            },
            metric_kind: { type: 'string', enum: ['evalscope', 'custom'], description: '默认 evalscope；custom=用 judge 组件等自定义判分' },
            threshold: { type: 'number', description: '达标阈值' },
            direction: { type: 'string', enum: ['higher', 'lower'], description: '分数越高越好（默认）还是越低越好' },
            eval_limit: { type: 'integer', description: '评测样本量上限（耗时权衡；不传=全量）' },
            max_iterations: { type: 'integer', description: '预算：最大迭代轮数（默认 3）' },
            train_config: {
              type: 'object',
              description:
                '首轮训练配置（可选；不填则从用户在训练页手动启动的首轮任务自动快照）：' +
                '{ task_type, tuner, params: {flag: value}, gpus?: [卡号], gpu_count?, ray_address?, plugins? }',
              properties: {
                task_type: { type: 'string', enum: ['sft', 'pt', 'rl'] },
                tuner: { type: 'string', enum: ['full', 'lora', 'trainable_tokens'] },
                params: { type: 'object', description: '训练旋钮，key = CLI flag 名' },
                gpus: { type: 'array', items: { type: 'integer' }, description: '本机卡号列表' },
                gpu_count: { type: 'integer', description: '声明卡数（不挑具体卡，与 gpus 互斥）' },
                ray_address: { type: 'string', description: 'Ray 集群地址（params.mode=ray 时生效）：连接已有集群，留空 = 本机集群 auto' },
                plugins: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          required: ['name', 'goal', 'base_model', 'eval_dataset', 'metric_name', 'threshold'],
        },
      },
    },
    async (args) => {
      try {
        const tc = (args.train_config ?? {}) as Record<string, unknown>;
        const params: Record<string, string | number | boolean> = {};
        for (const [k, v] of Object.entries((tc.params ?? {}) as Record<string, unknown>)) {
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[k] = v;
        }
        const session = await createResearch({
          convId: conv,
          modelId: model,
          /* Short name is required (schema required): without pass-through the model's chosen name is silently dropped and the list falls back to the long goal */
          name: str(args.name),
          goal: str(args.goal),
          baseModel: str(args.base_model),
          evalPlan: {
            mode: (args.eval_mode === 'during' || args.eval_mode === 'parallel' ? args.eval_mode : 'checkpoint') as
              | 'during'
              | 'checkpoint'
              | 'parallel',
            metric: {
              kind: args.metric_kind === 'custom' ? 'custom' : 'evalscope',
              dataset: str(args.eval_dataset),
              metricName: str(args.metric_name),
              ...(Number.isInteger(args.eval_limit) && Number(args.eval_limit) > 0
                ? { limit: Number(args.eval_limit) }
                : {}),
            },
            threshold: Number(args.threshold),
            direction: args.direction === 'lower' ? 'lower' : 'higher',
          },
          budget: {
            maxIterations:
              Number.isInteger(args.max_iterations) && Number(args.max_iterations) > 0 ? Number(args.max_iterations) : 3,
          },
          ...(str(tc.task_type) || Object.keys(params).length || Array.isArray(tc.gpus)
            ? {
                trainConfig: {
                  taskType: tc.task_type === 'pt' || tc.task_type === 'rl' ? tc.task_type : 'sft',
                  tuner: tc.tuner === 'full' || tc.tuner === 'trainable_tokens' ? tc.tuner : 'lora',
                  params,
                  ...(Array.isArray(tc.gpus)
                    ? { gpus: tc.gpus.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0) }
                    : {}),
                  ...(Number.isInteger(tc.gpu_count) && Number(tc.gpu_count) > 0 ? { gpuCount: Number(tc.gpu_count) } : {}),
                  ...(typeof tc.ray_address === 'string' && tc.ray_address.trim() ? { rayAddress: tc.ray_address.trim() } : {}),
                  ...(Array.isArray(tc.plugins) ? { plugins: tc.plugins.map(String).filter(Boolean) } : {}),
                } satisfies ResearchTrainConfig,
              }
            : {}),
        });
        return [
          `Auto Research 会话已创建：${session.id}（状态 preparing）。"Auto Research"页可见。`,
          `接下来：准备第一版数据 → start_train 首轮（会弹一次启动审批）→ update_research 挂接 iterations[{index:0, train_task_id, data_version}] 并置 training。`,
          `训练期间你会被事件自动唤醒（完成→自动评测；失败/失联→附日志）；事件驱动的决策都回这个会话。`,
        ].join('\n');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const update = defineTool(
    {
      type: 'function',
      function: {
        name: 'update_research',
        description:
          '维护Auto Research 会话：追加/更新迭代条目（iterations 整组回传，先读最新再改）、置状态、更新训练配置或预算。' +
          '每轮迭代必须记 note（改了什么、为什么）',
        parameters: {
          type: 'object',
          properties: {
            session_id: { type: 'string', description: 'Auto Research 会话 id' },
            name: { type: 'string', description: 'Auto Research 短名（用户要求改Auto Research 名时传；2~16 字、一目了然）' },
            status: {
              type: 'string',
              enum: ['preparing', 'training', 'evaluating', 'deciding', 'done', 'escalated', 'stopped'],
              description: '新状态（事件决策后置：启动训练→training；收工→done；预算耗尽→escalated）',
            },
            iterations: {
              type: 'array',
              description: 'Auto Research 记录整组（把服务端已有的原样带回 + 新条目/修改）；index 必填',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer' },
                  data_version: { type: 'string', description: '本轮数据版本（工作空间路径）' },
                  train_task_id: { type: 'string' },
                  eval_task_id: { type: 'string' },
                  score: { type: 'number' },
                  note: { type: 'string', description: '这轮改了什么、为什么' },
                  evaluated_ckpt: { type: 'string', description: '服务端回读的原样带回（watcher 防重字段，不要自己编）' },
                  last_eval_step: { type: 'integer', description: '服务端回读的原样带回（watcher 防重字段，不要自己编）' },
                },
                required: ['index'],
              },
            },
            train_config: { type: 'object', description: '训练配置快照（与 create_research 同形态，start_train 复用它）' },
            max_iterations: { type: 'integer', description: '调整预算上限' },
          },
          required: ['session_id'],
        },
      },
    },
    async (args) => {
      try {
        const id = str(args.session_id);
        const current = await getResearch(id);
        const tc = (args.train_config ?? null) as Record<string, unknown> | null;
        const params: Record<string, string | number | boolean> = {};
        if (tc) {
          for (const [k, v] of Object.entries((tc.params ?? {}) as Record<string, unknown>)) {
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[k] = v;
          }
        }
        const iterations: ResearchIteration[] = Array.isArray(args.iterations)
          ? args.iterations
              .filter((x: Record<string, unknown>) => x && Number.isInteger(x.index))
              .map((x: Record<string, unknown>) => ({
                index: Number(x.index),
                ...(str(x.data_version) ? { dataVersion: str(x.data_version) } : {}),
                ...(str(x.train_task_id) ? { trainTaskId: str(x.train_task_id) } : {}),
                ...(str(x.eval_task_id) ? { evalTaskId: str(x.eval_task_id) } : {}),
                ...(Number.isFinite(Number(x.score)) ? { score: Number(x.score) } : {}),
                ...(str(x.note) ? { note: str(x.note) } : {}),
                /* Watcher dedup field pass-through: a lost watcher would start duplicate evaluations for the same ckpt/step */
                ...(str(x.evaluated_ckpt) ? { evaluatedCkpt: str(x.evaluated_ckpt) } : {}),
                ...(Number.isInteger(x.last_eval_step) ? { lastEvalStep: Number(x.last_eval_step) } : {}),
              }))
          : current.iterations;
        /* Terminal-state save reminder: the server returns it in the response when entering a terminal state with a linked script (the only delivery channel for self-driven research); spliced into the receipt so the model's reply carries the script page link in the same turn */
        let saveHint = '';
        const s = await updateResearch(id, {
          /* Binding follows maintenance actions: this tool is attached to the current conversation/column; rebinding routes training/script completion events here (when the user switches conversations, wakeups no longer go to the old one) */
          convId: conv,
          modelId: model,
          ...(typeof args.status === 'string' ? { status: args.status as never } : {}),
          ...(str(args.name) ? { name: str(args.name) } : {}),
          iterations,
          ...(Number.isInteger(args.max_iterations) && Number(args.max_iterations) > 0
            ? { budget: { maxIterations: Number(args.max_iterations) } }
            : {}),
          ...(tc
            ? {
                trainConfig: {
                  taskType: tc.task_type === 'pt' || tc.task_type === 'rl' ? tc.task_type : 'sft',
                  tuner: tc.tuner === 'full' || tc.tuner === 'trainable_tokens' ? tc.tuner : 'lora',
                  params,
                  ...(Array.isArray(tc.gpus)
                    ? { gpus: tc.gpus.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0) }
                    : {}),
                  ...(Number.isInteger(tc.gpu_count) && Number(tc.gpu_count) > 0 ? { gpuCount: Number(tc.gpu_count) } : {}),
                  ...(typeof tc.ray_address === 'string' && tc.ray_address.trim() ? { rayAddress: tc.ray_address.trim() } : {}),
                  ...(Array.isArray(tc.plugins) ? { plugins: tc.plugins.map(String).filter(Boolean) } : {}),
                } satisfies ResearchTrainConfig,
              }
            : {}),
        }, {
          onScriptSaveHint: (h) => {
            saveHint = h;
          },
        });
        return [`已更新：${s.id} 状态 ${s.status}，迭代 ${s.iterations.length} 条。`, saveHint]
          .filter(Boolean)
          .join('\n');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const checkpoints = defineTool(
    {
      type: 'function',
      function: {
        name: 'list_checkpoints',
        description:
          '列出一个训练任务已产出的 checkpoint（v5 形态 v<N>-<时间戳>，最新在前）。' +
          'resume 续跑（--resume_from_checkpoint）与判断训练进度都用它',
        parameters: {
          type: 'object',
          properties: { train_task_id: { type: 'string', description: '训练任务 id' } },
          required: ['train_task_id'],
        },
      },
    },
    async (args) => {
      try {
        /* The engine (node) side uses this tool too: relative paths are not resolvable in node fetch, so apiBase is mandatory */
        const res = await fetch(
          `${apiBase()}/api/train/${encodeURIComponent(str(args.train_task_id))}/checkpoints`,
        );
        if (!res.ok) return `读取失败: ${(await res.json().catch(() => ({}))).error ?? res.status}`;
        const { checkpoints, resumeFrom, remote, warning } = (await res.json()) as {
          checkpoints: Array<{ name: string; path: string; mtimeMs: number }>;
          resumeFrom?: string;
          remote?: boolean;
          warning?: string;
        };
        if (remote && !checkpoints.length) {
          return warning ?? '远端形态训练：checkpoint 在 server 侧，本机不可枚举。';
        }
        if (!checkpoints.length) {
          return '（还没有 checkpoint——检查 save_steps/save_strategy 配置或训练是否已跑到保存点）';
        }
        /* Facts + suggested action in one return: the list carries paths and ages, with a copy-paste resume template at the end */
        const now = Date.now();
        const lines = checkpoints.map((c) => {
          const days = (now - c.mtimeMs) / 86_400_000;
          const age = days >= 1 ? `（${Math.floor(days)} 天前）` : '';
          return `- ${c.name}  ${c.path}${age}`;
        });
        const hint = resumeFrom
          ? `\n最新断点可直接续跑：start_train 的 params 里传 resume_from_checkpoint=${resumeFrom}` +
            '（或 CLI --resume_from_checkpoint 同值）。'
          : '';
        return `${lines.join('\n')}${hint}${remote ? `\n${warning ?? ''}` : ''}`;
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const pruneCheckpointsTool = defineTool(
    {
      type: 'function',
      function: {
        name: 'prune_checkpoints',
        description:
          '清理一个训练任务的旧 checkpoint（保留最新 N 个，其余删除）——磁盘吃紧时的出口。' +
          '删掉的不可恢复；续跑只需要最新断点，旧断点通常可安全清理',
        parameters: {
          type: 'object',
          properties: {
            train_task_id: { type: 'string', description: '训练任务 id' },
            keep: { type: 'integer', description: '保留最新几个（默认 1）' },
          },
          required: ['train_task_id'],
        },
      },
    },
    async (args) => {
      try {
        const { pruned, kept } = await pruneCheckpoints(str(args.train_task_id), Number(args.keep) || 1);
        return pruned.length
          ? `已删除 ${pruned.length} 个旧断点：${pruned.join('、')}。保留：${kept.join('、') ?? '（无）'}`
          : '没有可清理的断点（数量不超过保留数）。';
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const startTrainTool = defineTool(
    {
      type: 'function',
      function: {
        name: 'start_train',
        description:
          '启动一轮Auto Research 训练（Auto Research 循环内的迭代）。首次调用会弹用户审批' +
          '（勾"会话内总是允许"后循环内全自动）。启动成功后记得用 update_research ' +
          '把 iterations 加上 {index, train_task_id, data_version} 并置 training',
        parameters: {
          type: 'object',
          properties: {
            session_id: { type: 'string', description: 'Auto Research 会话 id（挂接Auto Research 记录）' },
            data_version: { type: 'string', description: '本轮数据版本（工作空间路径，记进Auto Research 记录）' },
            iteration_index: { type: 'integer', description: '迭代序号（从 0 起）' },
            model: { type: 'string', description: '底座模型；缺省用会话的 base_model' },
            datasets: { type: 'array', items: { type: 'string' }, description: '训练数据（本轮数据版本路径）' },
            params: { type: 'object', description: '训练旋钮 key=flag 名（如 max_steps/learning_rate/resume_from_checkpoint）；缺省用会话快照。output_dir/model/dataset/tuner 等执行器属地键不可配（传了会被忽略——目录由任务执行器分配）' },
            gpus: { type: 'array', items: { type: 'integer' }, description: '本机卡号；缺省用会话快照' },
            gpu_count: { type: 'integer', description: '声明卡数（不挑具体卡，与 gpus 互斥）' },
            ray_address: { type: 'string', description: 'Ray 集群地址（params.mode=ray 时生效）：留空用会话快照（缺省本机集群 auto）' },
            note: { type: 'string', description: '本轮注记（改了什么）' },
          },
          required: ['session_id'],
        },
      },
    },
    async (args, ctx) => {
      try {
        const sessionId = str(args.session_id);
        const session = await getResearch(sessionId);
        const tc = session.trainConfig;
        /* Strip owned keys after merging snapshot + call args: the executor composes these flags itself, so params carrying them yields duplicated argv */
        const params: Record<string, string | number | boolean> = {};
        for (const [k, v] of Object.entries({ ...(tc?.params ?? {}) })) {
          if (TRAIN_OWNED_KEYS.has(k)) continue;
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[k] = v;
        }
        if (args.params && typeof args.params === 'object') {
          for (const [k, v] of Object.entries(args.params as Record<string, unknown>)) {
            if (TRAIN_OWNED_KEYS.has(k)) continue;
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[k] = v;
          }
        }
        const model = str(args.model) || session.baseModel;
        const datasets = Array.isArray(args.datasets)
          ? args.datasets.map(String).filter(Boolean)
          : [];
        if (!datasets.length) return '缺 datasets（本轮训练数据路径）。';
        const gpus = Array.isArray(args.gpus)
          ? args.gpus.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0)
          : tc?.gpus;
        const gpuCount = Number.isInteger(args.gpu_count) ? Number(args.gpu_count) : tc?.gpuCount;
        const rayAddress = str(args.ray_address) || tc?.rayAddress;
        const iterationIndex = Number.isInteger(args.iteration_index) ? Number(args.iteration_index) : session.iterations.length;
        const dataVersion = str(args.data_version) || datasets[0];

        /* Authorization: approval card (command=start_train; 'always allow' skips approval inside the loop) */
        const command = 'start_train';
        if (!ctx.allowedCommands?.has(command)) {
          const ok = await ctx.requestApproval(
            `启动Auto Research 迭代 ${iterationIndex} 的训练`,
            `${model} · ${datasets.join(' ')}${Object.keys(params).length ? ` · ${Object.keys(params).slice(0, 5).join(' ')}…` : ''}`,
            command,
          );
          if (!ok) {
            return '用户拒绝了这次训练启动。向用户确认原因（预算？数据有疑虑？），不要擅自改参数重试。';
          }
        }

        const trainId = await startTrain({
          model,
          datasets,
          taskType: tc?.taskType ?? 'sft',
          tuner: tc?.tuner ?? 'lora',
          params,
          ...(gpus?.length ? { gpus } : {}),
          ...(gpuCount ? { gpuCount } : {}),
          ...(rayAddress ? { rayAddress } : {}),
          ...(tc?.plugins?.length ? { plugins: tc.plugins } : {}),
        });
        /* Attached to the Auto Research record: existing entries returned as-is + this one */
        const iterations = [
          ...session.iterations.filter((x) => x.index !== iterationIndex),
          {
            index: iterationIndex,
            dataVersion,
            trainTaskId: trainId,
            ...(str(args.note) ? { note: str(args.note) } : {}),
          },
        ].sort((a, b) => a.index - b.index);
        await updateResearch(sessionId, { iterations, status: 'training' });
        return [
          `训练任务 ${trainId} 已启动，迭代 ${iterationIndex} 已挂接，会话置 training。`,
          '训练完成会自动评测并唤醒你；失败/失联也会带日志唤醒。现在可以收尾本轮回复了。',
        ].join('\n');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const listChallengerTool = defineTool(
    {
      type: 'function',
      function: {
        name: 'list_challengers',
        description: '列出可用的 Challenger 数据生成组件模板（失败案例增强 / 原始数据再加工 / 判分）。数据迭代优先用它们',
        parameters: { type: 'object', properties: {} },
      },
    },
    async () => {
      try {
        const list = await listChallengers();
        return list.length
          ? list.map((c) => `- ${c.name}：${c.desc}\n  用法 ${c.usage}\n  护栏 ${c.guards}`).join('\n')
          : '（模板库为空——服务端 challenger-templates/ 目录没有组件）';
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const installChallengerTool = defineTool(
    {
      type: 'function',
      function: {
        name: 'install_challenger',
        description:
          '把一个 Challenger 组件模板装进工作空间（workspace/challenger/<name>.py），之后 run_script 跑它、' +
          'read_file/edit_file 可见可继承。已存在说明装过（可能是改过的继承版）',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string', description: '组件名（list_challengers 里的名字）' } },
          required: ['name'],
        },
      },
    },
    async (args) => {
      try {
        const path = await installChallenger(str(args.name));
        return `已安装到工作空间 ${path}。先 read_file 读一遍参数，然后 run_script 执行（带参）；要改就 edit_file。`;
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  /* Auto Research wrap-up tools (after the target is met): deploy turns the best checkpoint directly into a chat-capable service (LoRA mounted as adapter, no merge), export solidifies it into a complete model (merge / quantize / push to Hub). Same approval gate as start_train ('always allow' skips approval). */
  const deployCheckpoint = defineTool(
    {
      type: 'function',
      function: {
        name: 'deploy_checkpoint',
        description:
          '把训练产出的 checkpoint 部署成可对话的服务：LoRA checkpoint 直接以 adapter 挂载（免合并），' +
          'full checkpoint 直接作为模型加载。就绪后 endpoint 自动登记进模型配置，对话页立即可与它对话（质化抽查也由此做）。' +
          '执行前需用户审批',
        parameters: {
          type: 'object',
          properties: {
            checkpoint: { type: 'string', description: 'checkpoint 目录的绝对路径（list_checkpoints 给出的）' },
            session_id: { type: 'string', description: 'Auto Research 会话 id（取底座模型与 tuner 形态；Auto Research 收口部署用它）' },
            model: { type: 'string', description: '底座模型（LoRA adapter 的母模型）；缺省用会话 base_model' },
            served_name: { type: 'string', description: '部署模型名（可选，留空自动取 checkpoint 目录名）——就绪后对话页/评测按它请求' },
            engine: { type: 'string', enum: ['vllm', 'sglang'], description: '推理引擎（默认 vllm）' },
            gpus: { type: 'array', items: { type: 'integer' }, description: '本机卡号；不传不限制' },
          },
          required: ['checkpoint'],
        },
      },
    },
    async (args, ctx) => {
      try {
        const ckpt = str(args.checkpoint);
        if (!ckpt) return '缺 checkpoint 路径（list_checkpoints 给出）。';
        let base = str(args.model);
        let isFull = false;
        const sessionId = str(args.session_id);
        if (sessionId) {
          const s = await getResearch(sessionId);
          base = base || s.baseModel;
          isFull = s.trainConfig?.tuner === 'full';
        }
        if (!isFull && !base) return 'LoRA checkpoint 部署需要底座模型：传 model 或 session_id。';
        /* Optional deployment name: passed to the deployment side with the task and registered in models.json under it (empty = checkpoint directory name) */
        const servedName = str(args.served_name);
        const command = 'deploy_checkpoint';
        if (!ctx.allowedCommands?.has(command)) {
          const ok = await ctx.requestApproval(
            '部署 checkpoint 为可对话服务',
            `${isFull ? ckpt : `${base} + adapter ${ckpt}`} · ${servedName || '默认名（checkpoint 目录名）'} · ${args.engine === 'sglang' ? 'sglang' : 'vllm'}`,
            command,
          );
          if (!ok) return '用户拒绝了这次部署。确认顾虑（占卡？）后再试或放弃。';
        }
        const id = await startDeploy({
          ...(isFull ? { model: ckpt } : { model: base, adapters: [ckpt] }),
          ...(servedName ? { servedName } : {}),
          engine: args.engine === 'sglang' ? 'sglang' : 'vllm',
          ...(Array.isArray(args.gpus)
            ? { gpus: args.gpus.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0) }
            : {}),
        });
        return [
          `部署任务 ${id} 已启动。就绪后 endpoint 自动登记进模型配置，对话页直接可与它对话。`,
          `启动有过程：read_task_log(type='deploy', id='${id}') 看就绪进度，list_tasks(type='deploy') 看状态。`,
        ].join('\n');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  const exportCheckpoint = defineTool(
    {
      type: 'function',
      function: {
        name: 'export_checkpoint',
        description:
          '把Auto Research 产出的 checkpoint 固化成完整模型：LoRA 合并进底座（merge），full 训练直接整理导出；' +
          '可选量化与推送 ModelScope Hub。Auto Research 收口的可分享交付物。执行前需用户审批',
        parameters: {
          type: 'object',
          properties: {
            checkpoint: { type: 'string', description: 'checkpoint 目录的绝对路径（list_checkpoints 给出的）' },
            session_id: { type: 'string', description: 'Auto Research 会话 id（取底座模型与 tuner 形态）' },
            model: { type: 'string', description: '底座模型（LoRA 合并的母模型）；缺省用会话 base_model' },
            quant_method: { type: 'string', enum: ['awq', 'gptq', 'bnb'], description: '量化方式（不传=不量化）' },
            push_to_hub: { type: 'boolean', description: '完成后推送 ModelScope Hub（需 hub_model_id）' },
            hub_model_id: { type: 'string', description: '推送目标 repo id' },
            gpus: { type: 'array', items: { type: 'integer' }, description: '本机卡号（合并/量化是 GPU 作业）；不传不限制' },
          },
          required: ['checkpoint'],
        },
      },
    },
    async (args, ctx) => {
      try {
        const ckpt = str(args.checkpoint);
        if (!ckpt) return '缺 checkpoint 路径（list_checkpoints 给出）。';
        let base = str(args.model);
        let isFull = false;
        const sessionId = str(args.session_id);
        if (sessionId) {
          const s = await getResearch(sessionId);
          base = base || s.baseModel;
          isFull = s.trainConfig?.tuner === 'full';
        }
        if (!isFull && !base) return 'LoRA 合并需要底座模型：传 model 或 session_id。';
        const pushToHub = args.push_to_hub === true;
        const hubModelId = str(args.hub_model_id);
        if (pushToHub && !hubModelId) return '勾了 push_to_hub 但缺 hub_model_id。';
        const command = 'export_checkpoint';
        if (!ctx.allowedCommands?.has(command)) {
          const ok = await ctx.requestApproval(
            '导出 checkpoint 为完整模型',
            `${isFull ? `full 权重整理：${ckpt}` : `合并 LoRA：${base} + ${ckpt}`}` +
              `${args.quant_method ? ` · 量化 ${args.quant_method}` : ''}${pushToHub ? ` · 推送 ${hubModelId}` : ''}`,
            command,
          );
          if (!ok) return '用户拒绝了这次导出。确认顾虑（磁盘？repo 名？）后再试或放弃。';
        }
        const id = await startExport({
          model: isFull ? ckpt : base,
          ...(isFull ? {} : { adapters: ckpt }),
          mergeLora: !isFull,
          ...(args.quant_method === 'awq' || args.quant_method === 'gptq' || args.quant_method === 'bnb'
            ? { quantMethod: args.quant_method }
            : {}),
          pushToHub,
          ...(hubModelId ? { hubModelId } : {}),
          ...(Array.isArray(args.gpus)
            ? { gpus: args.gpus.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0) }
            : {}),
        });
        return [
          `导出任务 ${id} 已启动${isFull ? '（full 权重整理）' : '（LoRA 合并）'}。`,
          '完成后产物在导出页可见（list_tasks(type=export) 看状态）；失败用 read_task_log(type=export) 深读原因。',
        ].join('\n');
      } catch (e) {
        return String(e instanceof Error ? e.message : e);
      }
    },
  );

  return [
    create,
    update,
    checkpoints,
    pruneCheckpointsTool,
    startTrainTool,
    listChallengerTool,
    installChallengerTool,
    deployCheckpoint,
    exportCheckpoint,
  ];
}
