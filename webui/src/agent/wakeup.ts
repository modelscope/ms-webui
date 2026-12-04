// Copyright (c) ModelScope Contributors. All rights reserved.

/** Synthetic message for wakeup events, shared by the page (ChatPage dual pump) and the server-side headless runner: the same text keeps the model's view identical under browser and server driving. */
import type { ResearchSession } from '../api/research';

/* Synthetic message for Research event wakeups: several events merged into one user message (the backlog accumulated while the page was closed is delivered at once on reopen). A closing action hint supplies context; the conversation may have no Auto Research context when events arrive. */
export function composeWakeupMessage(s: ResearchSession, events: ResearchSession['events']): string {
  return [
    `[Auto Research 唤醒] Auto Research 会话 ${s.id} · ${s.goal}`,
    ...events.map((e) => `- [${e.kind}] ${e.text}`),
    '按 Auto Research 指引决策：先读最新 session 再动Auto Research 记录；未达标走 Challenger 迭代或 resume，需要用户拍板就直接问。',
  ].join('\n');
}

/** Synthetic message for script-finished events (background scripts of Auto Research/code mode; same shape for headless and page) */
export function composeScriptWakeupMessage(events: { text: string; modelId?: string }[]): string {
  return events.map((e) => `[脚本事件] ${e.text}`).join('\n\n');
}
