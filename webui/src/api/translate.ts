// Copyright (c) ModelScope Contributors. All rights reserved.

import { apiBase } from './base';
import type { ChatMessage } from './models';
import type { Locale } from '@/i18n';

/** Translation context for the structured data surface (research panel data / list titles / goal): executor model and auth. Consumers (components) get it with useTrCtx; the same-named type in panels.tsx is now re-exported from here. */
export interface PanelTrCtx {
  locale: Locale;
  model: string;
  apiKey?: string;
}

/* Display-layer translation of historical conversations. Persisted data (convs.json) is the single source of truth and is never modified: when an old conversation is opened, assistant messages are translated on display for the current UI language. Cache lives in browser localStorage (trainbench-msgtr; key = language + hash of the source text, LRU-capped); clearing the key restores the original text; cache hits make no model calls. Requests go through the /api/chat/completions proxy (model resolved server-side: models.json entry by id, or the MS default model with the x-swift-api-key session header) - no new server surface and no new turns; convs.json and the context fed back to the model are unaffected. Pure code/command messages (no natural language after stripping code blocks) and messages already in the target language are skipped; user messages stay as written. Assistant reasoning and notice (non-fatal hints such as truncation, human-only) are translated too: some messages (e.g. research wrap-ups) have all their body in the thinking block with empty content. Each of the three segments has its own criterion and cache key and joins the same batch protocol as an independent text segment. */

const CACHE_KEY = 'trainbench-msgtr';
const CACHE_MAX = 600;
const BATCH = 8;
const MAX_CHARS = 30_000;

const MARK = (i: number) => `<<<#${i}#>>>`;
const MARK_SPLIT = /<<<#(\d+)#>>>/g;

interface CacheEntry {
  t: string;
  ts: number;
}

type CacheShape = { v: 1; entries: Record<string, CacheEntry> };

/** djb2 + length suffix: collisions within a language are rare and only yield an approximate translation for display */
function hashText(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(36)}:${s.length.toString(36)}`;
}

function cacheKeyOf(locale: Locale, text: string): string {
  return `${locale}:${hashText(text)}`;
}

function loadCache(): CacheShape {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { v: 1, entries: {} };
    const parsed = JSON.parse(raw) as CacheShape;
    return parsed && typeof parsed === 'object' && parsed.entries ? parsed : { v: 1, entries: {} };
  } catch {
    return { v: 1, entries: {} };
  }
}

function saveCache(cache: CacheShape): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* Quota exceeded: evict the oldest half and retry once, then give up (uncached translations live only in the session) */
    try {
      const keys = Object.entries(cache.entries)
        .sort((a, b) => a[1].ts - b[1].ts)
        .slice(0, Math.floor(CACHE_MAX / 2))
        .map(([k]) => k);
      for (const k of keys) delete cache.entries[k];
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      /* Give up on the cache: this translation still takes effect, it just isn't persisted */
    }
  }
}

function cacheGet(key: string): string | undefined {
  const cache = loadCache();
  const hit = cache.entries[key];
  return hit?.t;
}

function cachePut(key: string, translation: string): void {
  const cache = loadCache();
  cache.entries[key] = { t: translation, ts: Date.now() };
  const keys = Object.keys(cache.entries);
  if (keys.length > CACHE_MAX) {
    keys
      .sort((a, b) => cache.entries[a].ts - cache.entries[b].ts)
      .slice(0, keys.length - CACHE_MAX)
      .forEach((k) => delete cache.entries[k]);
  }
  saveCache(cache);
}

/** Strip fenced and inline code: language detection only looks at the natural-language part */
function stripCode(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

function needsTranslation(text: string, locale: Locale): boolean {
  const prose = stripCode(text);
  if (!prose.trim() || text.length > MAX_CHARS) return false;
  const cjk = prose.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const r = prose.length ? cjk / prose.length : 0;
  /* Criterion: prose-heavy replies lean strongly to one side (Chinese prose >0.2, English <0.02), so the 0.08 boundary is stable for them; but digit/path-dense mixed text (research notes / script summaries like 'R10: ... choice_acc=0.4928') dilutes CJK to 0.03~0.08 and would be missed by ratio alone, so the English direction also requires an absolute floor (>=4 CJK chars counts as containing Chinese); near-code text with one or two leftover CJK chars fails both criteria and is not translated. */
  return locale === 'en' ? (r >= 0.08 || cjk >= 4) : r < 0.08;
}

/** A batch of translations: the segment-tagging protocol (<<<#N#>>> prefixes) sends multiple messages in one round trip; the model copies the tags and segments are split back by them. Missing segments, garbled tags or upstream failure return null and the caller keeps the original. */
async function translateBatch(texts: string[], locale: Locale, model: string, apiKey?: string): Promise<(string | null)[]> {
  const system = locale === 'en'
    ? 'You are a translator. Translate each assistant reply below into English. Keep markdown structure, code blocks, commands, parameter names, numbers, and quoted logs verbatim; translate only the natural language. The input is a sequence of replies, each preceded by a marker of the form "<<<#N#>>>" (N = 0,1,2,...). Reply with EXACTLY the same markers in the same order, each followed by the translated reply. Output nothing else.'
    : '你是翻译器。把下面的每条助手回复翻译成简体中文：markdown 结构、代码块、命令、参数名、数字与引用的日志保持原样，只翻自然语言。输入是一串回复，每条前面有形如 "<<<#N#>>>" 的标记（N = 0,1,2,...）。输出必须按同样顺序保留这些标记，每个标记后跟对应译文，不要输出任何其他说明。';
  const user = texts.map((t, i) => `${MARK(i)}\n${t}`).join('\n\n');
  try {
    const res = await fetch(`${apiBase()}/api/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-swift-api-key': apiKey } : {}) },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) return texts.map(() => null);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const out = data.choices?.[0]?.message?.content ?? '';
    const cuts: { i: number; start: number; next: number }[] = [];
    MARK_SPLIT.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MARK_SPLIT.exec(out)) !== null) {
      cuts.push({ i: Number(m[1]), start: m.index + m[0].length, next: out.length });
      if (cuts.length > 1) cuts[cuts.length - 2].next = m.index;
    }
    const parts = new Map<number, string>();
    for (const c of cuts) {
      const seg = out.slice(c.start, c.next).trim();
      if (seg) parts.set(c.i, seg);
    }
    return texts.map((_, i) => parts.get(i) ?? null);
  } catch {
    return texts.map(() => null);
  }
}

/** Fill translated segments (content/reasoning/notice, each with its own cache lookup): returns a new object on a hit, the original object when unchanged (stable reference simplifies patch detection and React comparison). user/tool/system messages are returned as-is. The async version shares this after writing to the cache. */
function withCachedTranslations(locale: Locale, m: ChatMessage): ChatMessage {
  if (m.role !== 'assistant') return m;
  const seg = (text: string): string | undefined => {
    const hit = cacheGet(cacheKeyOf(locale, text));
    return hit && hit !== text ? hit : undefined;
  };
  const content = seg(m.content);
  const reasoning = m.reasoning ? seg(m.reasoning) : undefined;
  const notice = m.notice ? seg(m.notice) : undefined;
  if (!content && !reasoning && !notice) return m;
  return {
    ...m,
    ...(content ? { content } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(notice ? { notice } : {}),
  };
}

/** Entry point for display-layer translation of historical messages: returns an array of the same shape - assistant messages with an available translation (cache hit or translated now) get content/reasoning/notice replaced, the rest are unchanged. user/tool/system messages are never touched. With no usable model or nothing to translate, the array content is unchanged. */
export async function translateHistoryMessages(opts: {
  locale: Locale;
  /** Model id used for translation ('' = no usable model, skip translation) */
  model: string;
  /** Session token for the MS default model (x-swift-api-key header); not sent for models.json entries */
  apiKey?: string;
  msgs: ChatMessage[];
}): Promise<ChatMessage[]> {
  const { locale, model, apiKey, msgs } = opts;
  if (!model || !msgs.length) return msgs;
  /* Translation units are the three independent text segments of an assistant message (content/reasoning/notice), each with its own criterion and cache key; collect cache misses into the batch protocol */
  const fieldsOf = (m: ChatMessage): ('content' | 'reasoning' | 'notice')[] => [
    'content',
    ...(m.reasoning ? ['reasoning' as const] : []),
    ...(m.notice ? ['notice' as const] : []),
  ];
  const pending: { text: string }[] = [];
  for (const m of msgs) {
    if (m.role !== 'assistant') continue;
    for (const field of fieldsOf(m)) {
      const text = m[field];
      if (text && needsTranslation(text, locale) && cacheGet(cacheKeyOf(locale, text)) === undefined) {
        pending.push({ text });
      }
    }
  }
  for (let i = 0; i < pending.length; i += BATCH) {
    const slice = pending.slice(i, i + BATCH);
    const outs = await translateBatch(slice.map(({ text }) => text), locale, model, apiKey);
    slice.forEach(({ text }, k) => {
      const t = outs[k];
      if (t) cachePut(cacheKeyOf(locale, text), t);
    });
  }
  return msgs.map((m) => withCachedTranslations(locale, m));
}

/** Synchronous patch: cache lookup only, no model call. Used to catch up when the conversation grew new turns while the translation request was running - new turns without a translation stay in the original text until the next history fetch / reconciliation. */
export function applyCachedTranslations(locale: Locale, msgs: ChatMessage[]): ChatMessage[] {
  return msgs.map((m) => withCachedTranslations(locale, m));
}
