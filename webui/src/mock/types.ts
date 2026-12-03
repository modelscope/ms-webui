/**
 * 领域模型的类型定义。
 * 字段刻意对齐设计文档里 meta.json / runtime.json 的约定，
 * 后面接后端时这些类型可以直接复用，页面不用动。
 */

/**
 * 任务状态。由后端从 exit_code + 查活推导，前端只负责显示，不自己算；
 * IDLE 例外——研究会话的「停摆待唤醒」由研究列表适配层从 stallSince 推导。
 */
export type TaskStatus = 'RUNNING' | 'IDLE' | 'DONE' | 'FAILED' | 'STOPPED';

/*
 * 后端小写状态 → 前端 TaskStatus 的唯一映射：五模块任务执行器共用这一组
 * 终态语义（deploy 的成功态是 running、starting 属运行中）。列表/详情页
 * 各自写三元链曾让「改一个枚举要动十个文件」——收口在这里，页面一行调用。
 */
export function mapTaskStatus(s: string): TaskStatus {
  if (s === 'running' || s === 'starting') return 'RUNNING';
  if (s === 'failed') return 'FAILED';
  if (s === 'stopped') return 'STOPPED';
  return 'DONE';
}

export type TaskType = 'train' | 'eval' | 'export' | 'deploy' | 'workflow' | 'research' | 'scripts';

/** 拉起方式：只有两种，连不连 server 是 payload 属性而非 runner */
export type RunnerKind = 'local' | 'ray';

export interface TaskItem {
  /** {type}-{yyyymmdd-HHMMSS}-{short_uuid}，不可变 */
  id: string;
  type: TaskType;
  /** 用户可改的显示名 */
  label: string;
  /** 用户显式名（不含派生后缀）：改名弹窗预填用它，缺省回落 label */
  name?: string;
  /** 显示层翻译标题（en 界面下中文 label 的英文译文）：标题渲染点与搜索/
   * 改名预填/操作确认弹窗都消费 labelTr ?? label，未翻时 undefined 回落 */
  labelTr?: string;
  /** 标题是否参与翻译（false=用户显式命名，豁免翻译显示原文） */
  nameTr?: boolean;
  status: TaskStatus;
  createdAt: string;
  runner: RunnerKind;
  /** 远端形态任务（mode=remote）的 server 地址：列表/详情如实展示跑在哪 */
  serverUrl?: string;
  model: string;
  /** 训练进度，仅 train */
  step?: number;
  totalSteps?: number;
  /** deploy 起来后进程写回 runtime.json 的实际地址 */
  endpoint?: string;
  /** 创建本任务的命令行：详情页展示，复制到终端可直接复现 */
  createCommand?: string;
  /** 失败原因摘要 */
  error?: string;
}

export interface MetricPoint {
  step: number;
  loss: number;
  lr: number;
  gradNorm: number;
}

export interface CheckpointItem {
  /** 目录名 */
  name: string;
  /** 所属训练任务 id，即血缘的上一跳 */
  fromTask: string;
  step: number;
  createdAt: string;
}

export interface EvalResult {
  name: string;
  /** 各数据集得分，雷达图的轴 */
  scores: Record<string, number>;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
}
