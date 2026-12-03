/**
 * server 侧回合引擎（单写者架构）：对话回合的执行体——读桶、压缩历史、
 * 组装上下文、跑 agent 循环、落盘——全部在本模块，是 convs.json 的 turns
 * 桶唯一写入方。浏览器只做两件事：POST 提交回合、SSE 订阅观看增量；关闭
 * 或刷新页面只是不看了，回合照跑到底。
 *
 * 回合的两个入口形态：
 * - 页面回合（submitTurn）：页面组装好 system 块与工具名清单提交；
 * - 唤醒回合（runWakeupTurn）：研究/脚本事件的合成消息（原 headless 驱动
 *   器的组装逻辑），事件由 vite 侧 tick 消费后调这里。
 *
 * agent 层（runAgentLoop + 工具集）是浏览器/node 共享的前端源码模块——
 * 工具执行体经 apiBase() 自调用本机 HTTP，与浏览器完全同一执行面。审批
 * 沿用落盘审批面（approvals.json 的白名单与 pending，浏览器审批卡共用）。
 *
 * 实例代数：vite 热重启会在同进程内重跑 configureServer——新实例创建时
 * 旧实例正在跑的回合（async 循环）不会停，换代后在每个 await 边界发现
 * epoch 落后即自行终止，避免新旧两个回合并发写同一个 turns 桶。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentTool, ToolContext } from '../src/agent/tools';
import type { ChatMessage, ToolCall } from '../src/api/models';
import { runAgentLoop } from '../src/agent/runAgentLoop';
import { compressHistory, estimateTokens, setSummaryStorage, type SummaryStorage } from '../src/agent/history';
import {
  WORKBENCH_GUIDE,
  envInfoTool,
  listCatalogTool,
  readSkillDocTool,
  readSwiftSourceTool,
  searchModelsTool,
  workspaceTools,
} from '../src/agent/builtin';
import { webSearchTool } from '../src/agent/builtin';
import { RESEARCH_GUIDE, researchTools } from '../src/agent/researchTools';
import { HOME_SYSTEM, homeTools, moduleTaskTools, type CreatedLink } from '../src/agent/taskTools';
import { listSkills, buildSkillsSystem } from '../src/api/skills';
import { replyLanguageSystem } from '../src/i18n/static';

/** vite.config.ts 注入的执行面依赖（避免本模块反向 import 配置文件） */
export interface TurnEngineDeps {
  /**
   * convs.json 的 turns 桶读（无桶时空数组）。文件读坏返回 null：调用方必须
   * 显式放弃/失败——把它当空库跑回合或落盘会把整库替换成单回合的桶。
   */
  readTurns(conv: string, model: string): ChatMessage[] | null;
  /** turns 桶追加一条并落盘（读-改-写全量；本引擎是唯一调用方） */
  appendTurn(conv: string, model: string, msg: ChatMessage): void;
  /** 会话元数据建档/上浮（convs.json 的 chats；新建回合带标题时调用） */
  upsertChat(conv: string, title?: string): void;
  /** 模型可用性：models.json 里的自定义远端（baseUrl + apiKey 齐备才无头跑） */
  loadModel(modelId: string): { baseUrl?: string; apiKey?: string } | undefined;
  /** 机器侧全局偏好里的对话采样默认（trainbench-settings.json 的 chatDefaults） */
  chatDefaults(): { temperature?: number; topP?: number; maxTokens?: number };
  /** 机器侧偏好里的界面语言（trainbench-settings.json 的 locale）：唤醒回合的回复语言指令据此生成 */
  uiLocale(): 'zh' | 'en';
  /** workspace/EXPERIMENTS.md 头部（教训常驻注入；无文件空串） */
  readExperimentsHead(): string;
  /** 摘要落盘文件路径（node 侧 SummaryStorage 后端用） */
  summariesFile(): string;
  /** 审批落盘目录（~/.swift/TrainBench） */
  dataDir(): string;
  /*
   * 回合非正常死亡时通知（换代腰斩、上游断流等）：唤醒事件已被回合消费
   * 即丢，调用方把补偿事件推回该会话的事件队列，下一拍（5s）重新唤醒
   * 续轮——否则只能等 30 分钟停摆哨兵。引擎侧带每会话冷却，防上游持续
   * 断流时的补偿风暴。
   */
  onSeveredTurn?(conv: string, model: string): void;
}

/** 页面提交的动态工具定义：schema 随回合携带（表单/画布等页面闭包工具，执行体在页面） */
export interface PageToolSpec {
  name: string;
  description: string;
  /** JSON Schema 形态的参数定义 */
  parameters: Record<string, unknown>;
  /*
   * 重操作元数据（submit_form / flow_control）：引擎先挂起审批（approvals.json，
   * 与任务工具同一张卡），批准才上抛页面段；拒绝直接回喂不进页面。
   */
  approval?: { title: string; reason: string };
}

/** 页面提交的回合材料：system 块与工具名清单由页面按胶囊状态组装 */
export interface TurnSubmit {
  text: string;
  models: string[];
  images?: string[];
  /** 页面组装好的 system 块（persona/研究指引/联网说明等，按序注入） */
  system: string[];
  /** 工具注册表键名清单（buildTools 支持的名字） */
  tools: string[];
  /*
   * 页面动态工具：引擎侧只挂 schema，执行体留在页面（引擎挂起上抛 →
   * 页面执行 → resolvePageTool 回传续轮）。回传面按「列 × callId」索引，
   * 多模型无法路由，仅单模型回合受理。
   */
  pageTools?: PageToolSpec[];
  /** 新会话建档标题（已有会话不传） */
  title?: string;
  /*
   * 助手会话的单流标记：历史存固定桶 '*'（与执行模型无关，模型只是下一
   * 回合的执行者）。首页多模型对比不带——各列仍按模型分桶、上下文独立。
   */
  singleStream?: boolean;
  sampling?: { temperature?: number; topP?: number; maxTokens?: number };
  /** 展览模式的会话 token（MS 默认模型；models.json 无 key 时必带） */
  apiKey?: string;
  /** 页面免审总闸：引擎侧同语义放行该回合的一切审批（唤醒回合不受影响） */
  noApproval?: boolean;
}

/** SSE 推送的回合增量（页面订阅渲染的唯一事件面） */
export interface TurnEvent {
  type: 'turn-start' | 'user' | 'assistant-start' | 'delta' | 'assistant' | 'tool' | 'page-tool' | 'error' | 'turn-done';
  conv: string;
  model: string;
  /** delta：本次增量片段 */
  content?: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  /** assistant/tool/error：刚落盘的完整消息（页面直接替换尾部） */
  message?: ChatMessage;
  /*
   * page-tool：上抛给页面的挂起工具调用（执行体在页面；页面执行后经
   * resolvePageTool 回传结果续轮，刷新后拉 listPendingPageTools 重放）。
   * arguments 是调用参数的 JSON 串（create_link 例外，载荷是跳转意图对象）。
   */
  call?: { id: string; name: string; arguments: string };
  /** page-tool：挂起回合的真实执行模型（单流会话切模型后回传仍按它路由） */
  executor?: string;
  error?: string;
}

export interface TurnApproval {
  id: string;
  conv: string;
  model: string;
  title: string;
  reason: string;
  command?: string;
  createdAt: string;
}

export interface TurnEngineHandle {
  /** 页面提交回合：任一列在跑即整批拒绝（页面按钮本就有流式守卫） */
  submitTurn(conv: string, req: TurnSubmit): { turnId: string } | { error: string };
  /**
   * 唤醒回合（研究/脚本事件）：锁在同步段占用，prepare 在锁内取走事件并合成
   * 消息。返回 false = 该列在跑、事件未被消费（调用方留待下一拍重试）。
   */
  runWakeupTurn(conv: string, model: string, prepare: () => Promise<string>): boolean;
  /** SSE 订阅：返回退订函数 */
  subscribe(conv: string, fn: (ev: TurnEvent) => void): () => void;
  /** 该列在跑（含审批挂起）即 true：提交拒绝与页面按钮态共用 */
  busy(conv: string, model: string): boolean;
  /** 该会话任一列在跑：stall 哨兵的在飞判定用 */
  busyConv(conv: string): boolean;
  /** 该会话在跑的列名（SSE 重连同步用：页面刷新后恢复按钮态） */
  busyModels(conv: string): string[];
  /** 页面停止按钮：中止该列页面提交的回合（唤醒回合不受页面控制） */
  abortTurn(conv: string, model: string): void;
  /**
   * 会话删除：中止该会话全部在跑回合，并屏蔽后续落盘——abort 是异步生效，
   * 回合在下一个 await 边界仍可能 flush 尾部消息，不屏蔽会把已删桶重建出来。
   */
  retire(conv: string): void;
  listPendingApprovals(conv: string): TurnApproval[];
  /** 页面回传挂起工具的执行结果（未知 callId 返回 false；结果即工具回喂文本） */
  resolvePageTool(conv: string, model: string, callId: string, result: string): boolean;
  /** 该列（不给 model 则该会话全部列）挂起中的页面工具调用（页面挂载/重连恢复重放用；executor = 真实执行模型） */
  listPendingPageTools(conv: string, model?: string): { id: string; name: string; arguments: string; executor?: string }[];
  /** 共用白名单（浏览器会话加载时灌进本地允许集，引擎与页面一致放行） */
  listAllowedCommands(): string[];
  /** 浏览器侧决定；approve 且勾了总是允许时把审批自带的命令收进白名单。未知 id 返回 false */
  resolveApproval(id: string, approve: boolean, alwaysAllow?: boolean): boolean;
  /** 浏览器「总是允许」同步白名单（页面侧审批通过时调用） */
  addAllowedCommand(command: string): void;
  /** 会话是否引擎侧免审（approvals.json 持久）：页面开关如实显示的真相源 */
  isBypassed(conv: string): boolean;
  /** 页面开关切换即时同步（不等下一回合提交）：写入/移除 bypassConvs 并落盘 */
  setBypass(conv: string, on: boolean): void;
}

interface ApprovalsFile {
  /** 免审命令白名单（shell 命令名等；浏览器与引擎共用一份） */
  allowed: string[];
  /**
   * 会话级免审开关（conv id 列表）：页面勾「免审」随回合提交同步进来并持久
   * 化——浏览器关闭后的唤醒回合同样免审，不会卡在无人可见的审批上；页面
   * 开关切换经 setBypass 即时增删，回合提交时的同步只是兜底。
   */
  bypassConvs: string[];
  pending: TurnApproval[];
}

/*
 * 工具注册表：页面按名字要工具（工具构建需要 conv/model 等执行面参数）。
 * 'task:<module>' 形态覆盖各业务页助手用的模块任务工具；'search_models' 与
 * 'home' 的创建挂起通道由引擎传入（onPendingCreate 见 createTurnEngine 内
 * hangPageTool）。
 */
function buildTools(
  names: string[],
  conv: string,
  bucket: string,
  model: string,
  userRequest: string,
  onPendingCreate: (link: CreatedLink) => Promise<string>,
): AgentTool[] {
  const out: AgentTool[] = [];
  for (const name of names) {
    if (name === 'read_skill') out.push(readSkillDocTool());
    else if (name === 'list_catalog') out.push(listCatalogTool());
    else if (name === 'search_models') out.push(searchModelsTool());
    else if (name === 'env_info') out.push(envInfoTool());
    else if (name === 'read_swift_source') out.push(readSwiftSourceTool());
    else if (name === 'workspace') out.push(...workspaceTools(conv, bucket));
    else if (name === 'research') out.push(...researchTools(conv, bucket));
    else if (name === 'web') out.push(webSearchTool());
    else if (name === 'home') out.push(...homeTools({ userRequest, conv, model: bucket, onPendingCreate }));
    else if (name.startsWith('task:')) out.push(...moduleTaskTools(name.slice(5) as 'train' | 'eval' | 'export' | 'deploy' | 'script'));
  }
  return out;
}

let currentEpoch = 0;

/** 助手会话的固定桶键：历史与模型无关（单流），模型只是回合执行者 */
const SINGLE_STREAM_BUCKET = '*';

export function createTurnEngine(deps: TurnEngineDeps): TurnEngineHandle {
  const epoch = ++currentEpoch;
  const isCurrent = (): boolean => epoch === currentEpoch;
  /*
   * 桶键解析：只凭提交标记——单流（助手）存 '*'，否则按模型分桶（首页
   * 对比）。不做「'*' 桶存在即单流」的自动推断：首页打开已迁移的助手
   * 会话时对比模式仍各列独立，不会误写同一桶。busy/abort/回传不靠推断，
   * 按实际占锁/挂起条目匹配（见各方法）。存储/锁/审批/page-tool/摘要全
   * 按桶键；SSE 与模型调用仍用真实模型。
   */
  const bucketKeyOf = (model: string, singleStream?: boolean): string =>
    singleStream ? SINGLE_STREAM_BUCKET : model;
  /*
   * 回合非正常死亡的补偿通知（带每会话 5 分钟冷却）：换代腰斩与同代断流
   * 共用——补偿事件的语义是「续轮」，不是「重跑」，风暴窗口内静默丢弃
   * （stall 哨兵仍是最终兜底）。
   */
  const severedAt = new Map<string, number>();
  const notifySevered = (conv: string, model: string): void => {
    const key = `${conv}\u0000${model}`;
    const now = Date.now();
    if (now - (severedAt.get(key) ?? 0) < 5 * 60_000) return;
    severedAt.set(key, now);
    deps.onSeveredTurn?.(conv, model);
  };
  /* 摘要存储换 node 后端（文件全表读写，与 localStorage 同语义） */
  setSummaryStorage({
    load: () => {
      try {
        const parsed = JSON.parse(readFileSync(deps.summariesFile(), 'utf-8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    },
    save: (all) => {
      try {
        const dir = deps.dataDir();
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        const tmp = `${deps.summariesFile()}.tmp`;
        writeFileSync(tmp, JSON.stringify(all));
        renameSync(tmp, deps.summariesFile());
      } catch {
        /* 写失败与浏览器超配额同语义：下次重新摘 */
      }
    },
  } satisfies SummaryStorage);

  /** 已删除会话：屏蔽其一切后续落盘（见 retire） */
  const retired = new Set<string>();
  /** appendTurn 的删除屏蔽版（本引擎全程经此落盘） */
  const appendTurn: TurnEngineDeps['appendTurn'] = (conv, model, msg) => {
    if (retired.has(conv)) return;
    deps.appendTurn(conv, model, msg);
  };
  /** 回合锁：conv\u0000桶键 → { turnId, bucket }（在跑即占用，含审批挂起；bucket 供 busy/abort 按真实桶匹配） */
  const running = new Map<string, { turnId: string; bucket: string }>();
  /** 页面回合的中止通道（唤醒回合不受页面控制，不入此表） */
  const aborters = new Map<string, AbortController>();
  /** SSE 订阅者：conv → 监听集合 */
  const listeners = new Map<string, Set<(ev: TurnEvent) => void>>();
  let approvals: ApprovalsFile = { allowed: [], bypassConvs: [], pending: [] };

  const approvalsFile = () => join(deps.dataDir(), 'approvals.json');
  const saveApprovals = (): void => {
    try {
      const dir = deps.dataDir();
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const tmp = `${approvalsFile()}.tmp`;
      writeFileSync(tmp, JSON.stringify(approvals));
      renameSync(tmp, approvalsFile());
    } catch {
      /* 落盘失败：白名单退化为本次进程内有效 */
    }
  };
  /* 启动恢复：白名单与在途审批跨重启续用（换代前的回合已终止，pending 由用户清） */
  try {
    const a = JSON.parse(readFileSync(approvalsFile(), 'utf-8')) as ApprovalsFile;
    if (a && typeof a === 'object') {
      approvals = {
          allowed: Array.isArray(a.allowed) ? a.allowed : [],
          bypassConvs: Array.isArray(a.bypassConvs) ? a.bypassConvs : [],
          pending: Array.isArray(a.pending) ? a.pending : [],
        };
    }
  } catch {
    /* 无文件 */
  }

  const broadcast = (ev: TurnEvent): void => {
    const set = listeners.get(ev.conv);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(ev);
      } catch {
        /* 订阅者异常不拖垮回合 */
      }
    }
  };

  /*
   * 页面工具挂起面（与审批挂起同构的第三类挂起）：动态工具的执行体在
   * 页面（表单 setter、画布操作、跳转按钮），引擎把调用上抛（SSE page-tool
   * 事件）后挂起回合，等页面执行完经 resolvePageTool 回传结果文本续轮。
   * 无超时、无落盘：页面刷新不杀引擎（重连拉 listPendingPageTools 重放），
   * 服务换代本就腰斩回合，落盘无意义。create_link 走同一通道：载荷是
   * CreatedLink 跳转意图，页面渲染「前往查看」按钮，点击/稍后再说回传。
   */
  const pendingPageTools = new Map<
    string,
    { resolve: (result: string) => void; name: string; arguments: string; executor: string }
  >();
  const hangPageTool = (conv: string, bucket: string, model: string, name: string, payload: unknown): Promise<string> =>
    new Promise((resolve) => {
      const callId = randomUUID();
      const key = `${conv}\u0000${bucket}\u0000${callId}`;
      const argumentsText = JSON.stringify(payload ?? {});
      pendingPageTools.set(key, { resolve, name, arguments: argumentsText, executor: model });
      broadcast({ type: 'page-tool', conv, model, executor: model, call: { id: callId, name, arguments: argumentsText } });
      /* 换代检测与审批同一形态：1s 一拍，旧实例的挂起等不到回传，按中断结算 */
      const poll = setInterval(() => {
        if (!isCurrent()) {
          clearInterval(poll);
          pendingPageTools.delete(key);
          resolve(`页面工具 ${name} 因服务重启被中断，本次操作未完成。`);
          return;
        }
        /* 已被 resolvePageTool/abort 消费：停採样 */
        if (!pendingPageTools.has(key)) clearInterval(poll);
      }, 1000);
    });
  /* 页面提交的工具定义 → 引擎侧 AgentTool：可选审批段在前（拒绝直接回喂），页面执行挂起段在后 */
  const buildPageTools = (specs: PageToolSpec[], conv: string, bucket: string, model: string): AgentTool[] =>
    specs.map((spec) => ({
      schema: {
        type: 'function' as const,
        function: { name: spec.name, description: spec.description, parameters: spec.parameters },
      },
      execute: async (args: Record<string, unknown>, ctx: ToolContext) => {
        if (spec.approval) {
          const ok = await ctx.requestApproval(spec.approval.title, spec.approval.reason);
          if (!ok) return '用户拒绝了本次操作。请继续调整或询问用户意图。';
        }
        return await hangPageTool(conv, bucket, model, spec.name, args);
      },
    }));

  /*
   * 引擎版 requestApproval：免审总闸或白名单命中放行；未命中挂起回合（落盘
   * pending，1s 轮询等浏览器决定——挂起语义，无超时）。同会话旧 pending 未决
   * 时新请求顶掉旧的（一张卡原则，与页面 useApproval 的「前一个未决自动拒绝」
   * 同构）。
   */
  const requestApproval = (conv: string, bucket: string, bypass: boolean) => (title: string, reason: string, command?: string) =>
    new Promise<boolean>((resolve) => {
      if (bypass) {
        resolve(true);
        return;
      }
      if (command && approvals.allowed.includes(command)) {
        resolve(true);
        return;
      }
      approvals.pending = approvals.pending.filter((p) => !(p.conv === conv && p.model === bucket));
      const req: TurnApproval = {
        id: randomUUID(),
        conv,
        model: bucket,
        title,
        reason,
        ...(command ? { command } : {}),
        createdAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
      };
      approvals.pending.push(req);
      saveApprovals();
      console.log(`[turn] 审批挂起（${conv}）：${title}`);
      const poll = setInterval(() => {
        /* 换代（vite 热重启）：pending 已归新实例的内存，本实例等不到决定——按拒绝结算让回合走完 */
        if (!isCurrent()) {
          clearInterval(poll);
          resolve(false);
          return;
        }
        const cur = approvals.pending.find((p) => p.id === req.id);
        if (cur === undefined) {
          clearInterval(poll);
          const decision = resolvedDecisions.get(req.id) ?? false;
          resolvedDecisions.delete(req.id);
          resolve(decision);
        }
      }, 1000);
    });
  /* 决定不落盘（决定即消费）：轮询发现 pending 消失时从这里取结果并清理 */
  const resolvedDecisions = new Map<string, boolean>();

  /*
   * 回合核心：两入口（页面提交 / 事件唤醒）只在「组装材料」上不同，执行与
   * 落盘同一条流。消息落盘策略与渲染解耦——增量在引擎内存聚合，完整消息
   * （含 toolCalls）一次性 append：OpenAI 协议要求 role:'tool' 紧跟带
   * tool_calls 的 assistant，缺失会让下一回合的历史里 tool 结果悬空。
   */
  const runTurnCore = async (
    conv: string,
    model: string,
    opts: {
      userMsg: ChatMessage;
      system: ChatMessage[];
      tools: AgentTool[];
      label: string;
      /** 页面回合带页面旋钮；唤醒回合用机器侧默认 */
      sampling?: { temperature?: number; topP?: number; maxTokens?: number };
      /** 页面提交的回合可被停止按钮中止；唤醒回合不受页面控制 */
      abortable?: AbortController;
      /** 页面带来的会话 token（MS 默认模型；models.json 无 key 时必带） */
      apiKey?: string;
      /** 页面免审总闸：该回合的一切审批直接放行 */
      bypassApproval?: boolean;
      /** 调用方已在同步段占用的锁 id（唤醒回合的竞态修复）；不传则本函数自己占 */
      ownedTurnId?: string;
      /** 存储/锁/挂起用的桶键（单流会话 '*'）；不传回落模型名（首页分桶） */
      bucketKey?: string;
    },
  ): Promise<void> => {
    const bucket = opts.bucketKey ?? model;
    const key = `${conv}\u0000${bucket}`;
    const turnId = opts.ownedTurnId ?? randomUUID();
    running.set(key, { turnId, bucket });
    if (opts.abortable) aborters.set(key, opts.abortable);
    try {
      broadcast({ type: 'turn-start', conv, model });
      const bucketHistory = deps.readTurns(conv, bucket);
      if (bucketHistory === null) {
        /* convs.json 读坏：放弃本回合（不落盘，事件靠下一次 stall 唤醒补） */
        console.log(`[turn] ${conv} turns 读失败，放弃本回合`);
        broadcast({ type: 'turn-done', conv, model, error: 'turns unreadable' });
        return;
      }
      const dialogue = [...bucketHistory, opts.userMsg];
      const compressed = await compressHistory({
        convId: conv,
        modelId: bucket,
        dialogue,
        ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
        /* 固定 system（指引/skills 文档）与对话共享上下文预算：阈值要扣掉它 */
        reservedTokens: estimateTokens(opts.system),
      });
      if (!isCurrent()) {
        /* 换代腰斩在起步段：唤醒事件已被 prepare 消费，通知补偿 */
        notifySevered(conv, model);
        return;
      }
      const history: ChatMessage[] = [...opts.system, ...compressed];
      appendTurn(conv, bucket, opts.userMsg);
      /* 唤醒回合的合成 user 消息实时进在线页面的视图（页面回合本地已 append，SSE 侧去重） */
      broadcast({ type: 'user', conv, model, message: opts.userMsg });
      let acc = '';
      let accReasoning = '';
      let accToolCalls: ToolCall[] = [];
      let pendingNotice = '';
      const flushAssistant = (): void => {
        if (!acc && !accReasoning && !accToolCalls.length) return;
        const msg: ChatMessage = {
          role: 'assistant',
          content: acc,
          /*
           * 提示走独立字段：只给人看（渲染层照常显示），不进模型请求——
           * 拼进正文会留在历史里被模型复读，复读再落盘，通知越滚越多。
           */
          ...(pendingNotice ? { notice: pendingNotice } : {}),
          ...(accReasoning ? { reasoning: accReasoning } : {}),
          ...(accToolCalls.length ? { toolCalls: accToolCalls } : {}),
        };
        appendTurn(conv, bucket, msg);
        broadcast({ type: 'assistant', conv, model, message: msg });
        acc = '';
        accReasoning = '';
        accToolCalls = [];
        pendingNotice = '';
      };
      await runAgentLoop({
        model,
        history,
        tools: opts.tools,
        ctx: {
          requestApproval: requestApproval(conv, bucket, opts.bypassApproval === true || approvals.bypassConvs.includes(conv)),
          allowedCommands: new Set(approvals.allowed),
        },
        sampling: opts.sampling ?? deps.chatDefaults(),
        ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
        ...(opts.abortable ? { signal: opts.abortable.signal } : {}),
        events: {
          onAssistantStart: () => broadcast({ type: 'assistant-start', conv, model }),
          onDelta: (parts) => {
            acc += parts.content;
            accReasoning += parts.reasoning;
            if (parts.toolCalls?.length) accToolCalls = [...accToolCalls, ...parts.toolCalls];
            broadcast({
              type: 'delta',
              conv,
              model,
              ...(parts.content ? { content: parts.content } : {}),
              ...(parts.reasoning ? { reasoning: parts.reasoning } : {}),
              ...(parts.toolCalls?.length ? { toolCalls: parts.toolCalls } : {}),
            });
          },
          onToolResult: (call, result) => {
            flushAssistant();
            const msg: ChatMessage = { role: 'tool', content: result, toolCallId: call.id };
            appendTurn(conv, bucket, msg);
            broadcast({ type: 'tool', conv, model, message: msg });
          },
          onError: (errorText) => {
            flushAssistant();
            /*
             * 换代（vite 热重启掐断在飞流，典型形态 TypeError: terminated）：
             * 错误源于重启而非模型，写穿历史只会留下毒消息；补偿事件由
             * onSeveredTurn 通知，新实例续轮。
             */
            if (!isCurrent()) return;
            /*
             * 同代的流级中断（上游断流/网络抖动，典型 TypeError: terminated）：
             * 错误照常可见，但唤醒事件已随回合消费即丢——同样推补偿，靠冷却
             * 防上游持续断流时的循环唤醒。
             */
            notifySevered(conv, model);
            const msg: ChatMessage = { role: 'assistant', content: errorText };
            appendTurn(conv, bucket, msg);
            broadcast({ type: 'error', conv, model, message: msg, error: errorText });
          },
          onNotice: (noticeText) => {
            /* 非致命提示（截断等）随下一条 assistant 落盘（独立 notice 字段）：没有内容时也留住 */
            if (noticeText) pendingNotice = pendingNotice ? `${pendingNotice}\n\n${noticeText}` : noticeText;
          },
        },
      });
      if (!isCurrent()) {
        /* 换代腰斩在中途：已消费的唤醒事件补偿，新实例接管续轮 */
        notifySevered(conv, model);
        return;
      }
      flushAssistant();
      console.log(`[turn] 回合完成 ${opts.label}（${conv}/${model}）`);
      broadcast({ type: 'turn-done', conv, model });
    } catch (e) {
      console.log(`[turn] 回合失败 ${opts.label}: ${String(e)}`);
      broadcast({ type: 'turn-done', conv, model, error: String(e) });
    } finally {
      /* 按所有权释放：占锁与释放之间可能换代或被顶替，只清自己持有的锁 */
      if (running.get(key)?.turnId === turnId) running.delete(key);
      aborters.delete(key);
    }
  };

  return {
    submitTurn(conv, req) {
      for (const m of req.models) {
        if (running.has(`${conv}\u0000${bucketKeyOf(m, req.singleStream)}`)) return { error: 'turn in flight' };
      }
      /* 页面工具回传面按「列 × callId」索引，多模型无法路由——单模型才受理 */
      if (req.pageTools?.length && req.models.length !== 1) return { error: 'page tools require a single model' };
      const turnId = randomUUID();
      if (req.title) deps.upsertChat(conv, req.title);
      /* 会话级免审随回合同步并持久化：开着=本会话一切回合（含后台唤醒）免审 */
      const bypassIdx = approvals.bypassConvs.indexOf(conv);
      if (req.noApproval && bypassIdx < 0) {
        approvals.bypassConvs.push(conv);
        saveApprovals();
      } else if (!req.noApproval && bypassIdx >= 0) {
        approvals.bypassConvs.splice(bypassIdx, 1);
        saveApprovals();
      }
      for (const m of req.models) {
        const bucket = bucketKeyOf(m, req.singleStream);
        const abortable = new AbortController();
        void runTurnCore(conv, m, {
          userMsg: { role: 'user', content: req.text, ...(req.images?.length ? { images: req.images } : {}) },
          system: req.system.map((content) => ({ role: 'system' as const, content })),
          tools: [
            ...buildTools(req.tools, conv, bucket, m, req.text, (link) => hangPageTool(conv, bucket, m, 'create_link', link)),
            ...(req.pageTools?.length ? buildPageTools(req.pageTools, conv, bucket, m) : []),
          ],
          label: 'page',
          sampling: req.sampling,
          abortable,
          bucketKey: bucket,
          ...(req.apiKey ? { apiKey: req.apiKey } : {}),
          ...(req.noApproval ? { bypassApproval: true } : {}),
        });
      }
      return { turnId };
    },
    runWakeupTurn(conv, model, prepare) {
      /*
       * 锁在同步段占用：事件取走（prepare 内有 await）与 skills 组装都发生在
       * 占锁之后——组装窗口里页面提交会被 running 拒绝，不会出现「检查时
       * 空闲、执行时双写」。prepare 只在占锁成功后调用：返回 false 时事件
       * 未被取走（调用方留待下一拍），唤醒事件零丢失。
       */
      /* 唤醒回合无提交标记：会话已有 '*' 桶（助手单流）则续进该桶，不分裂新桶 */
      const singleBucket = deps.readTurns(conv, SINGLE_STREAM_BUCKET);
      const bucket = singleBucket !== null && singleBucket.length ? SINGLE_STREAM_BUCKET : model;
      const key = `${conv}\u0000${bucket}`;
      if (running.has(key)) return false;
      const turnId = randomUUID();
      running.set(key, { turnId, bucket });
      void (async () => {
        let text = '';
        try {
          text = (await prepare()).trim();
        } catch (e) {
          console.log(`[turn] 唤醒事件取走失败（${conv}/${model}）: ${String(e)}`);
        }
        if (!text) {
          /* 事件被并发取走或取走失败：释放锁退出（事件源头自行兜底重放） */
          if (running.get(key)?.turnId === turnId) running.delete(key);
          return;
        }
        /*
         * 唤醒回合的组装（与 headless 时代同一套 system 块）：研究指引 + 教训
         * 文件 + 任务/行动指引 + 技能索引（一行用途 + read_skill 按需展开正文）。
         * 工具集 = 研究会话的全套（workspace +
         * research + home + 常驻查询件）。
         */
        const experimentsHead = deps.readExperimentsHead();
        const lessonsSystem = experimentsHead
          ? `## 过往实验与踩坑记录（workspace/EXPERIMENTS.md 头部，最新在前；更早的条目用 read_file 读全文件）\n${experimentsHead}`
          : '';
        let skillsSystem = '';
        try {
          skillsSystem = buildSkillsSystem(await listSkills());
        } catch {
          /* 技能面不可达：不注入，工具仍可 read_skill */
        }
        if (!isCurrent()) return; /* 换代：锁随旧实例闭包一起废弃，新实例 Map 独立 */
        await runTurnCore(conv, model, {
          userMsg: { role: 'user', content: text },
          system: [
            /* 回复语言跟随界面语言（机器侧偏好现读）；唤醒回合无页面侧组装，指令在这里补 */
            { role: 'system', content: replyLanguageSystem(deps.uiLocale()) },
            { role: 'system', content: RESEARCH_GUIDE },
            ...(lessonsSystem ? [{ role: 'system' as const, content: lessonsSystem }] : []),
            { role: 'system', content: HOME_SYSTEM },
            { role: 'system', content: WORKBENCH_GUIDE },
            ...(skillsSystem ? [{ role: 'system' as const, content: skillsSystem }] : []),
          ],
          tools: buildTools(
            ['read_skill', 'list_catalog', 'env_info', 'read_swift_source', 'workspace', 'research', 'home'],
            conv,
            bucket,
            model,
            text,
            /* 唤醒回合的 create_* 同样走挂起：页面回来后重放按钮，模型能等到用户决定 */
            (link) => hangPageTool(conv, bucket, model, 'create_link', link),
          ),
          label: 'wakeup',
          ownedTurnId: turnId,
          bucketKey: bucket,
        });
      })();
      return true;
    },
    subscribe(conv, fn) {
      const set = listeners.get(conv) ?? new Set();
      set.add(fn);
      listeners.set(conv, set);
      return () => {
        set.delete(fn);
        if (!set.size) listeners.delete(conv);
      };
    },
    busy(conv, model) {
      /* 按真实占锁桶匹配：单流回合（'*'）对任何模型的查询都算在跑 */
      for (const [key, entry] of running) {
        if (key.startsWith(`${conv}\u0000`) && (entry.bucket === model || entry.bucket === SINGLE_STREAM_BUCKET)) return true;
      }
      return false;
    },
    busyConv(conv) {
      for (const key of running.keys()) if (key.startsWith(`${conv}\u0000`)) return true;
      return false;
    },
    busyModels(conv) {
      const out: string[] = [];
      for (const key of running.keys()) {
        if (key.startsWith(`${conv}\u0000`)) out.push(key.slice(conv.length + 1));
      }
      return out;
    },
    abortTurn(conv, model) {
      /* 中止该会话里匹配的全部在跑列：同模型桶 + 单流 '*' 桶（停止按钮不关心执行者是谁） */
      const buckets = new Set<string>();
      for (const [key, entry] of running) {
        if (key.startsWith(`${conv}\u0000`) && (entry.bucket === model || entry.bucket === SINGLE_STREAM_BUCKET)) {
          aborters.get(key)?.abort();
          buckets.add(entry.bucket);
        }
      }
      /* 停止连带结算挂起的审批：pending 消失即引擎轮询按拒绝收尾，未开始的工具不再执行 */
      const before = approvals.pending.length;
      approvals.pending = approvals.pending.filter((p) => !(p.conv === conv && buckets.has(p.model)));
      if (approvals.pending.length !== before) saveApprovals();
      /* 页面工具挂起同样结算：不结算则回合永远挂在 await 上，按钮/卡片永不消失 */
      for (const [key, entry] of [...pendingPageTools]) {
        if (!key.startsWith(`${conv}\u0000`)) continue;
        const bucket = key.slice(conv.length + 1).split('\u0000')[0];
        if (buckets.has(bucket)) {
          pendingPageTools.delete(key);
          entry.resolve(`用户停止了回合，页面工具 ${entry.name} 未执行。`);
        }
      }
    },
    retire(conv) {
      retired.add(conv);
      for (const model of this.busyModels(conv)) this.abortTurn(conv, model);
    },
    listPendingApprovals(conv: string) {
      return approvals.pending.filter((p) => p.conv === conv);
    },
    resolvePageTool(conv, model, callId, result) {
      /* callId 是 UUID 全局唯一：按 conv + callId 定位，不依赖桶键推断（切模型后仍可结算） */
      const suffix = `\u0000${callId}`;
      for (const [key, entry] of pendingPageTools) {
        if (key.startsWith(`${conv}\u0000`) && key.endsWith(suffix)) {
          pendingPageTools.delete(key);
          entry.resolve(result);
          return true;
        }
      }
      return false;
    },
    listPendingPageTools(conv, model) {
      /* 不给 model 返回该会话全部挂起；给了则按真实执行模型过滤（executor 随条目返回） */
      const out: { id: string; name: string; arguments: string; executor?: string }[] = [];
      for (const [key, entry] of pendingPageTools) {
        if (!key.startsWith(`${conv}\u0000`)) continue;
        if (model && entry.executor !== model) continue;
        out.push({ id: key.split('\u0000')[2], name: entry.name, arguments: entry.arguments, executor: entry.executor });
      }
      return out;
    },
    listAllowedCommands() {
      return [...approvals.allowed];
    },
    resolveApproval(id, approve, alwaysAllow) {
      const idx = approvals.pending.findIndex((p) => p.id === id);
      if (idx < 0) return false;
      const [req] = approvals.pending.splice(idx, 1);
      resolvedDecisions.set(id, approve);
      if (approve && alwaysAllow && req.command) {
        if (!approvals.allowed.includes(req.command)) approvals.allowed.push(req.command);
      }
      saveApprovals();
      return true;
    },
    addAllowedCommand(command) {
      if (!approvals.allowed.includes(command)) {
        approvals.allowed.push(command);
        saveApprovals();
      }
    },
    isBypassed(conv) {
      return approvals.bypassConvs.includes(conv);
    },
    setBypass(conv, on) {
      const idx = approvals.bypassConvs.indexOf(conv);
      if (on && idx < 0) {
        approvals.bypassConvs.push(conv);
        saveApprovals();
      } else if (!on && idx >= 0) {
        approvals.bypassConvs.splice(idx, 1);
        saveApprovals();
      }
    },
  };
}
