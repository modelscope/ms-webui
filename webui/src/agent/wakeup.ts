// Copyright (c) ModelScope Contributors. All rights reserved.

/** Synthetic message for wakeup events, shared by the page (ChatPage dual pump) and the server-side headless runner: the same text keeps the model's view identical under browser and server driving. */
import type { ResearchSession } from '../api/research';

/* Synthetic message for Research event wakeups: several events merged into one user message (the backlog accumulated while the page was closed is delivered at once on reopen). A closing action hint supplies context; the conversation may have no Auto Research context when events arrive. */
export function composeWakeupMessage(s: ResearchSession, events: ResearchSession['events']): string {
  return [
    `[Auto Research wakeup] Auto Research session ${s.id} - ${s.goal}`,
    ...events.map((e) => `- [${e.kind}] ${e.text}`),
    'Decide by the Auto Research guide: read the latest session before touching Auto Research records; if the target is not met, continue with Challenger iteration or resume, and ask the user directly when a decision is theirs to make.',
  ].join('\n');
}

/** Synthetic message for script-finished events (background scripts of Auto Research/code mode; same shape for headless and page) */
export function composeScriptWakeupMessage(events: { text: string; modelId?: string }[]): string {
  return events.map((e) => `[Script event] ${e.text}`).join('\n\n');
}
