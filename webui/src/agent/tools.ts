// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ToolCall } from '../api/models';

/** Uniform tool paradigm: a tool = OpenAI function schema + executor. Every page action (home file/shell/web search, task create/delete, form filling) registers this way and goes through the same tool-calling pipeline, with no side path. The executor returns results as text fed back to the model; errors are fed back too so the model can recover. */

export interface ToolContext {
  /** Approval entry for immediate-execution actions: shows a card and resolves true = approved. Form-prefill tools (navigate + prefill) do not use it; the human submits on the target page. The third arg is the command name (granularity of the shell card's "always allow in this session"); omitted for non-shell approvals. */
  requestApproval: (title: string, reason: string, command?: string) => Promise<boolean>;
  /** Session-level shell allowlist: command names the user ticked "always allow" on an approval card; later runs of the same command skip the card. Created and owned by the caller; omitted = approve every time. */
  allowedCommands?: Set<string>;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AgentTool {
  schema: ToolSchema;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

export function defineTool(schema: ToolSchema, execute: AgentTool['execute']): AgentTool {
  return { schema, execute };
}

/** tools array sent to the model with each request */
export function toolSchemas(tools: AgentTool[]): ToolSchema[] {
  return tools.map((t) => t.schema);
}

/** Run one tool call: JSON parse, dispatch, error feedback; shared by three pages */
export async function executeToolCall(
  tools: AgentTool[],
  call: ToolCall,
  ctx: ToolContext,
): Promise<string> {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
  } catch {
    /* Most common cause is insufficient max_tokens: long content is cut mid-write, leaving invalid JSON. Feed the cause and the way out back to the model: write in shorter chunks or ask the user to raise the reply length; attach the argument tail, not the full text (feeding the full text only burns tokens again). */
    const tail = (call.arguments ?? '').slice(-120);
    return [
      '参数不是合法 JSON（常见成因：回复长度（max_tokens）不够，参数写一半被截断）。',
      '对策：把内容拆短分次写入（先写前半，再用 edit_file 或追加方式续写），或提示用户在输入框配置里调大"回复长度"。',
      `收到的参数尾部: …${tail}`,
    ].join('\n');
  }
  const tool = tools.find((t) => t.schema.function.name === call.name);
  /* Name the cause and list the real tool surface of this turn so the model can tell a typo/doc example from a genuinely unmounted tool. The capsule hint only applies to page sessions; server research turns already mount the full set. */
  if (!tool)
    return [
      `未知工具: ${call.name}（本轮没有挂载它）。`,
      `本轮可用工具：${tools.map((t) => t.schema.function.name).join('、') || '（无）'}。`,
      '名字不在上面就是笔误或来自文档示例，换用列表里的工具；若缺文件/shell/脚本类工具：页面会话需输入框上方"代码"胶囊开启后重发，服务端 Auto Research 回合已挂全套工具、不存在此问题。',
    ].join('\n');

  try {
    return await tool.execute(args, ctx);
  } catch (e) {
    return `工具执行失败: ${String(e)}`;
  }
}
