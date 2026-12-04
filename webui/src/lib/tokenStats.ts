// Copyright (c) ModelScope Contributors. All rights reserved.

import { encode } from 'gpt-tokenizer';
import { estimateTokens } from '@/agent/history';
import type { ChatMessage } from '@/api/models';

/* Chat page token badge: estimated total tokens of the messages in the current conversation. Counted per message and cached by message object: during streaming only the last message changes identity each frame, so history entries are never recomputed. Message bodies reuse history.estimateTokens (content / tool call args / image conversion); reasoning is counted separately — it is the "unsent" part for the compaction budget but real model output for the consumption badge. */
const perMessage = new WeakMap<ChatMessage, number>();

function messageTokens(m: ChatMessage): number {
  let n = perMessage.get(m);
  if (n === undefined) {
    n = estimateTokens([m]);
    if (m.reasoning) {
      n += encode(m.reasoning, { allowedSpecial: 'all' }).length;
    }
    perMessage.set(m, n);
  }
  return n;
}

export function convTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) total += messageTokens(m);
  return total;
}

/* Compact format for the badge: below one thousand verbatim, k up to one million, M above; no decimals at 100+, trailing zeros dropped (1234 -> 1.2k, 15000 -> 15k, 2300000 -> 2.3M). */
export function fmtTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 1000) return String(Math.round(tokens ?? 0));
  const [v, unit] = tokens < 1e6 ? [tokens / 1e3, 'k'] : [tokens / 1e6, 'M'];
  const s = v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '');
  return `${s}${unit}`;
}
