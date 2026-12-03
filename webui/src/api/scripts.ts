/**
 * 脚本任务的 TrainBench 后端客户端。
 *
 * 后端是 vite 任务执行器：工作空间里的 python 脚本以后台任务形态执行
 * （长作业——前处理/数据分析，不受 shell 工具 30 秒超时限制），环形日志、
 * SIGTERM 停止、终态由退出码判定。任务由首页 agent 的 run_script 工具创建。
 */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** 脚本任务的公开形态（后端 publicScriptTask 的镜像） */
export interface ScriptTaskInfo {
  id: string;
  /** 用户改的显示名；不设时列表用脚本路径 */
  name?: string;
  /** 工作空间内的脚本路径（相对根形态） */
  script: string;
  /** 命令行参数（逐个传给子进程） */
  args: string[];
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  /** 最近活动时间（日志/收编纳管/重命名刷新）；缺省 = 从未有活动，列表排序兜底 startedAt */
  updatedAt?: string;
  /** 发起任务的对话（脚本唤醒通道的归属；页面直接启动的任务不带） */
  conv?: string;
  /** 发起任务的模型列（唤醒时钉回同一列，多列对比不串台） */
  modelId?: string;
  /** 发起任务的研究会话 id（会话里 run_script 自动关联）；researchName 由后端实时拼 */
  researchId?: string;
  /** 发起任务的研究短名（后端按 researchId 查会话实时拼——研究改名后跟随） */
  researchName?: string;
  /** 研究名来源：ai=AI 取的短名（参与翻译）；user=用户改的名（豁免） */
  researchNameBy?: 'ai' | 'user';
  /** 用户在研究详情脚本面板勾的保存标记：脚本列表只显示勾选保存的任务 */
  saved?: boolean;
  /** 后端合成的概括：优先 AI 发起自述用途（purpose），回落脚本头注释；只对研究关联任务生成 */
  summary?: string;
}

export async function listScripts(): Promise<ScriptTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/scripts');
  if (!res.ok) throw new Error(tStatic('api.loadScriptsFailed', { status: res.status }));
  return (await res.json()).tasks;
}

/** 新建页路径框的下拉候选：工作空间里的脚本文件（服务端递归枚举、截尾）。失败返回空，手填不受影响。 */
export async function listScriptCandidates(): Promise<string[]> {
  const res = await fetch(apiBase() + '/api/scripts/candidates');
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as { scripts?: string[] };
  return data.scripts ?? [];
}

/**
 * 启动一个脚本任务；返回任务 id（供日志轮询与停止）。conv/modelId 是
 * 对话唤醒归属：由 agent 的 run_script 传入，页面直接启动的不传。
 */
export async function startScript(
  script: string,
  args?: string[],
  conv?: string,
  modelId?: string,
  /* 新建页/重跑预填链填的显示名：空缺回落裸脚本名展示 */
  name?: string,
  /* AI 发起（run_script）自述的脚本用途：概括第一优先级 */
  purpose?: string,
): Promise<string> {
  const res = await fetch(apiBase() + '/api/scripts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      script,
      ...(args?.length ? { args } : {}),
      ...(conv ? { conv } : {}),
      ...(modelId ? { modelId } : {}),
      ...(name ? { name } : {}),
      ...(purpose ? { purpose } : {}),
    }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function getScriptLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}

/** 停止（幂等：终态任务不改状态） */
export async function stopScript(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** 重命名：只改 TrainBench 里的显示名 */
export async function renameScript(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

/** 保存标记切换：勾选后进侧栏脚本列表并持久化（meta+历史快照），取消即退出 */
export async function setScriptSaved(id: string, saved: boolean): Promise<void> {
  const res = await fetch(`${apiBase()}/api/scripts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ saved }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.saveFailed'));
}
