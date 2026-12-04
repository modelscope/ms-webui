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
    /* Most common cause is insufficient max_tokens: long content is cut mid-write, leaving invalid JSON. Feed the cause and the way out back to the model: write in shorter chunks; attach the argument tail, not the full text (feeding the full text only burns tokens again). */
    const tail = (call.arguments ?? '').slice(-120);
    return [
      'Arguments are not valid JSON (usual cause: the output was cut mid-write because max_tokens ran out).',
      'Fix: split the content into smaller chunks and write them one at a time (first half, then continue with edit_file or an append), or ask the user to retry.',
      `Tail of the received arguments: …${tail}`,
    ].join('\n');
  }
  const tool = tools.find((t) => t.schema.function.name === call.name);
  /* Name the cause and list the real tool surface of this turn so the model can tell a typo/doc example from a genuinely unmounted tool. The capsule hint only applies to page sessions; server research turns already mount the full set. */
  if (!tool)
    return [
      `Unknown tool: ${call.name} (not mounted in this turn).`,
      `Tools available in this turn: ${tools.map((t) => t.schema.function.name).join(', ') || '(none)'}.`,
      'If the name is not in the list above it is a typo or came from a doc example: switch to a listed tool. If file/shell/script tools are missing: in a page session the user must enable the "Code" capsule above the input box and resend; server-side Auto Research turns already mount the full set.',
    ].join('\n');

  try {
    return await tool.execute(args, ctx);
  } catch (e) {
    return `Tool execution failed: ${String(e)}`;
  }
}
