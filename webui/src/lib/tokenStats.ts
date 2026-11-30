import { encode } from 'gpt-tokenizer';
import { estimateTokens } from '@/agent/history';
import type { ChatMessage } from '@/api/models';

/*
 * 对话页 token 角标：当前会话列的消息估算 token 总量。
 *
 * 逐条计数并按消息对象缓存：流式期间每帧只有末条消息换引用，历史条目
 * 零重算。消息本体复用 history.estimateTokens 的计数口径（content / tool
 * call 参数 / 图片折算），reasoning 单独计入——它对压缩预算是「不发出的
 * 部分」，但对消耗角标是模型真实产出的 token。
 */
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

/*
 * 角标用的紧凑格式：千以下原样，千到百万以 k 计，之上以 M 计；满百不保留
 * 小数，去掉尾零（1234 -> 1.2k，15000 -> 15k，2300000 -> 2.3M）。
 */
export function fmtTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 1000) return String(Math.round(tokens ?? 0));
  const [v, unit] = tokens < 1e6 ? [tokens / 1e3, 'k'] : [tokens / 1e6, 'M'];
  const s = v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '');
  return `${s}${unit}`;
}
