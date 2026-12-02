/**
 * 部署任务的 TrainBench 后端客户端。
 *
 * 后端是 vite dev server 的任务执行器（见 vite.config.ts）：每个部署是一个
 * attached 的 `swift deploy` 子进程（不用 --detach），停止即 SIGTERM 优雅关停。
 * 就绪后部署的 endpoint 会自动登记进模型配置（~/.trainbench/models.json），
 * 对话页与模型管理页直接可见。
 */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** 部署任务的公开形态（后端 publicTask 的镜像） */
export interface DeployTaskInfo {
  id: string;
  servedName: string;
  /** 用户改的显示名；不设时列表用 servedName */
  name?: string;
  model: string;
  engine: string;
  port: number;
  status: 'starting' | 'running' | 'failed' | 'stopped';
  pid?: number;
  startedAt: string;
  /** 最近活动时间（日志/状态转换/重命名刷新）；缺省 = 从未有活动，列表排序兜底 startedAt */
  updatedAt?: string;
  /** 指定使用的 GPU 卡号（本机模式，CUDA_VISIBLE_DEVICES）；undefined = 不限制 */
  gpus?: number[];
  /** 集群模式的卡数（远端资源只声明数量）；与 gpus 互斥 */
  gpuCount?: number;
  /** Ray 集群地址（--ray_address）：空 = 任务内独立集群 */
  rayAddress?: string;
  /** 张量并行（>1 生效）：spawn 按引擎映射 --vllm_tensor_parallel_size / --sglang_tp_size */
  tp?: number;
  /** 流水并行（>1 生效）：--vllm_pipeline_parallel_size / --sglang_pp_size */
  pp?: number;
  /** 专家并行（MoE）：--vllm_enable_expert_parallel / --sglang_enable_ep_moe */
  ep?: boolean;
  /** 插件来源（--external_plugins），登记于 plugins.json */
  plugins?: string[];
  /** LoRA adapter（--adapters）：训练产出的 checkpoint 目录，支持 name=path 形态 */
  adapters?: string[];
  /** 合并单个 LoRA 进权重后部署（--merge_lora true）：启动时现场合并，请求免 adapter 路由 */
  mergeLora?: boolean;
  /** 「将要执行」直写的附加参数原文（spawn 时 tokenize 追加） */
  extraArgs?: string;
}

/** 一张 GPU 的实时形态（nvidia-smi 探测，显存单位 MiB） */
export interface GpuInfo {
  index: number;
  name: string;
  used: number;
  total: number;
}

/** GPU 清单。无驱动或无卡的机器返回空数组 */
export async function listGpus(): Promise<GpuInfo[]> {
  const res = await fetch(apiBase() + '/api/gpus');
  if (!res.ok) throw new Error(tStatic('api.readGpusFailed', { status: res.status }));
  return (await res.json()).gpus;
}

export async function listDeploys(): Promise<DeployTaskInfo[]> {
  const res = await fetch(apiBase() + '/api/deploy');
  if (!res.ok) throw new Error(tStatic('api.loadDeployListFailed', { status: res.status }));
  return (await res.json()).tasks;
}

export async function startDeploy(input: {
  model: string;
  servedName?: string;
  engine?: string;
  port?: number;
  /** 本机模式：选中的 GPU 卡号进 CUDA_VISIBLE_DEVICES；多张同时设 vLLM 张量并行 */
  gpus?: number[];
  /** 集群模式：只声明卡数（远端资源由集群调度），不设 CUDA_VISIBLE_DEVICES */
  gpuCount?: number;
  /** Ray 集群地址（--ray_address）：留空 = 任务内独立集群 */
  rayAddress?: string;
  /** 张量并行度（>1 生效，按引擎映射旗标） */
  tp?: number;
  /** 流水并行度（>1 生效，按引擎映射旗标） */
  pp?: number;
  /** 专家并行开关（MoE，按引擎映射旗标） */
  ep?: boolean;
  /** 插件来源（--external_plugins） */
  plugins?: string[];
  /** LoRA adapter（--adapters）：训练产出的 checkpoint 目录，支持 name=path 形 态，多个即多 adapter */
  adapters?: string[];
  /** 合并单个 LoRA 进权重后部署（--merge_lora true）；与 adapters 直挂二选一 */
  mergeLora?: boolean;
  /** 「将要执行」直写的附加参数原文（按空白切分追加，引号包裹保留空格） */
  extraArgs?: string;
}): Promise<string> {
  const res = await fetch(apiBase() + '/api/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.startFailed'));
  return (await res.json()).id;
}

export async function stopDeploy(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/deploy/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.stopFailed', { status: res.status }));
}

/** 重命名：只改 TrainBench 里的显示名，不触碰任务本体与模型登记 */
export async function renameDeploy(id: string, name: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/deploy/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? tStatic('api.renameFailed'));
}

export async function getDeployLog(id: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/api/deploy/${encodeURIComponent(id)}/log`);
  if (!res.ok) throw new Error(tStatic('api.readLogFailed', { status: res.status }));
  return (await res.json()).lines;
}

/** 并行度抽象字段 → 当前引擎的真实 CLI 旗标（与 vite.config.ts spawnArgs 的映射同源）。
 * TP/PP 为 1、EP 关闭时不输出任何旗标；命令预览直接消费返回的「旗标 值」串 */
export function parallelFlags(engine: string, v: { tp?: number; pp?: number; ep?: boolean }): string[] {
  const m =
    engine === 'vllm'
      ? { tp: '--vllm_tensor_parallel_size', pp: '--vllm_pipeline_parallel_size', ep: '--vllm_enable_expert_parallel' }
      : { tp: '--sglang_tp_size', pp: '--sglang_pp_size', ep: '--sglang_enable_ep_moe' };
  return [
    ...(v.tp && v.tp > 1 ? [`${m.tp} ${v.tp}`] : []),
    ...(v.pp && v.pp > 1 ? [`${m.pp} ${v.pp}`] : []),
    ...(v.ep ? [`${m.ep} true`] : []),
  ];
}
