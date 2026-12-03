/**
 * Research 研究会话的 TrainBench 后端客户端。
 *
 * 后端是 vite 中间件（~/.trainbench/research.json 持久化 + watcher 状态跃迁 +
 * 事件队列）。事件「取走即删」：对话页轮询 consume=1，拿到即注入合成消息
 * 唤醒主模型；页面关闭期间事件积压在服务端，回来时一次交付。
 */

import { apiBase } from './base';
import type { MessageKey } from '../i18n/static';
import { tStatic } from '../i18n/static';

export interface ResearchMetric {
  kind: 'evalscope' | 'custom';
  dataset: string;
  metricName: string;
  limit?: number;
  judge?: string;
}

export interface ResearchTrainConfig {
  taskType: 'sft' | 'pt' | 'rl';
  tuner: 'full' | 'lora' | 'trainable_tokens';
  params: Record<string, string | number | boolean>;
  gpus?: number[];
  gpuCount?: number;
  /** Ray 集群地址（params.mode='ray' 时生效）：留空 = 本机集群 (auto) */
  rayAddress?: string;
  plugins?: string[];
}

export interface ResearchIteration {
  index: number;
  dataVersion?: string;
  trainTaskId?: string;
  evalTaskId?: string;
  score?: number;
  note?: string;
  /** watcher 防重字段：parallel 模式已评过的 checkpoint 名（整组回传时原样带回） */
  evaluatedCkpt?: string;
  /** watcher 防重字段：during 模式已记账的最后一个评测 step */
  lastEvalStep?: number;
}

export type ResearchStatus =
  | 'preparing'
  | 'training'
  | 'evaluating'
  | 'deciding'
  | 'done'
  | 'escalated'
  | 'stopped';

/** 状态徽标文案（研究页列表与对话侧绑定徽标共用）：i18n key，渲染处 t() */
export const RESEARCH_STATUS_LABELS: Record<ResearchStatus, MessageKey> = {
  preparing: 'rs.preparing',
  training: 'rs.training',
  evaluating: 'rs.evaluating',
  deciding: 'rs.deciding',
  done: 'rs.done',
  escalated: 'rs.escalated',
  stopped: 'rs.stopped',
};

export interface ResearchSession {
  id: string;
  convId: string;
  modelId: string;
  /** 研究短名（AI 在 create_research 时取）；缺省回落 goal 展示 */
  name?: string;
  /** 短名来源：ai=AI 初始取名（翻译）；user=改名（UI 或 AI 代改，豁免翻译） */
  nameBy?: 'ai' | 'user';
  goal: string;
  baseModel: string;
  dataDir: string;
  evalPlan: {
    mode: 'during' | 'checkpoint' | 'parallel';
    metric: ResearchMetric;
    threshold: number;
    direction: 'higher' | 'lower';
  };
  budget: { maxIterations: number };
  trainConfig?: ResearchTrainConfig;
  status: ResearchStatus;
  iterations: ResearchIteration[];
  /** 唤醒事件队列：对话页轮询取走即删 */
  events: Array<{ at: string; kind: string; text: string }>;
  /** 事件历史（只增不删）：研究页事件流的展示源 */
  eventLog: Array<{ at: string; kind: string; text: string }>;
  /**
   * 停摆哨兵记账（server 2s 维护）：stallSince 在场 = 无在飞任务且非终态
   * （有训练/评测/脚本/headless 回合在跑即清零）；lastStallAt = 上次发 stall
   * 唤醒的时刻（1 小时冷却）。对话徽标据此显示静默期的下次自动唤醒时间。
   */
  stallSince?: number;
  lastStallAt?: number;
  /** 终态脚本保存提醒已推过（watcher 事件与 update_research 终态钩子只推一次的防重标志，server 维护） */
  saveReminded?: boolean;
  createdAt: string;
  /** 最近活动时间（server 在事件/记账/维护时刷新）；列表按它倒序，缺省兜底 createdAt */
  updatedAt?: string;
}

/** 列表形态（不带 events / eventLog） */
export type ResearchSummary = Omit<ResearchSession, 'events' | 'eventLog'>;

export async function listResearch(): Promise<ResearchSummary[]> {
  const res = await fetch(apiBase() + '/api/research');
  if (!res.ok) throw new Error(tStatic('api.loadResearchListFailed', { status: res.status }));
  return (await res.json()).sessions;
}

export async function getResearch(id: string): Promise<ResearchSession> {
  const res = await fetch(`${apiBase()}/api/research/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.loadFailed'));
  return (await res.json()).session;
}

export async function createResearch(input: {
  convId: string;
  modelId: string;
  /** 研究短名（create_research schema 必传；服务端 trim 后空缺省回落 goal 展示） */
  name?: string;
  goal: string;
  baseModel: string;
  dataDir?: string;
  evalPlan: {
    mode: 'during' | 'checkpoint' | 'parallel';
    metric: ResearchMetric;
    threshold: number;
    direction: 'higher' | 'lower';
  };
  budget: { maxIterations: number };
  trainConfig?: ResearchTrainConfig;
}): Promise<ResearchSession> {
  const res = await fetch(apiBase() + '/api/research', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.createFailed'));
  return (await res.json()).session;
}

export async function updateResearch(
  id: string,
  patch: {
    /* 唤醒绑定改绑：模型在哪个会话/列维护研究（update_research 工具自动附带），
     * 训练/脚本完成事件就投到哪——用户换会话续研究时自愈绑定漂移 */
    convId?: string;
    modelId?: string;
    /* 研究短名：UI 改名弹窗与 update_research 工具共用；空串清除（展示回落 goal） */
    name?: string;
    goal?: string;
    baseModel?: string;
    dataDir?: string;
    status?: ResearchStatus;
    budget?: { maxIterations: number };
    iterations?: ResearchIteration[];
    trainConfig?: ResearchTrainConfig;
  },
  /*
   * scriptSaveHint：server 在「非终态 → done/escalated」迁移且本研究有关联脚本
   * 时随响应带回的终态保存提醒指令（模型自驱研究不经 watcher 事件收口，
   * update_research 回执是唯一送达通道）；调用方可选消费。
   */
  opts?: { onScriptSaveHint?: (hint: string) => void },
): Promise<ResearchSession> {
  const res = await fetch(`${apiBase()}/api/research/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.updateFailed'));
  const body = (await res.json()) as { session: ResearchSession; scriptSaveHint?: string };
  if (body.scriptSaveHint) opts?.onScriptSaveHint?.(body.scriptSaveHint);
  return body.session;
}

/** 取走即删：返回本次取到的事件（并发轮询只有一个能拿到） */
export async function consumeResearchEvents(
  id: string,
): Promise<Array<{ at: string; kind: string; text: string }>> {
  const res = await fetch(`${apiBase()}/api/research/${encodeURIComponent(id)}/events?consume=1`);
  if (!res.ok) throw new Error(tStatic('api.readEventsFailed', { status: res.status }));
  return (await res.json()).events;
}

/** 停止研究会话：只断 watcher 关联，不停训练/评测（走各自任务页） */
export async function stopResearch(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/research/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** 删除研究会话（真删除）：档案条目与会话自有数据目录（research/<id>/）一起清 */
export async function deleteResearch(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/research/${encodeURIComponent(id)}?purge=1`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.deleteFailed', { status: res.status }));
}
