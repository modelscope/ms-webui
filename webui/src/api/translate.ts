import { apiBase } from './base';
import type { ChatMessage } from './models';
import type { Locale } from '@/i18n';

/** 结构化数据面（研究面板数据/列表标题/goal）的翻译上下文：执行模型与鉴权口径。
 * 消费方（组件）用 useTrCtx 取；panels.tsx 同名类型已改为从这里 re-export */
export interface PanelTrCtx {
  locale: Locale;
  model: string;
  apiKey?: string;
}

/*
 * 历史会话的显示层翻译。落盘数据（convs.json）是唯一真相、原文不动：打开
 * 旧会话时按当前界面语言把 assistant 消息翻译后展示。缓存在浏览器
 * localStorage（trainbench-msgtr，键 = 语种 + 原文哈希，条目数 LRU 封顶防
 * 超限），清掉该键即回滚为原文；命中零模型调用，成本只在首次。翻译请求走
 * /api/chat/completions 代理（模型解析在服务端：models.json 条目按 id 取
 * 机器侧 key，MS 默认模型带 x-swift-api-key 会话头）——不新增服务端面，
 * 也不产生回合：convs.json 与回喂模型的上下文完全不受影响。纯代码/命令类
 * 消息（剥掉代码块后没有自然语言）不翻，目标语言已对的不翻。user 消息是
 * 用户自己写的，保持原文。assistant 的 reasoning（思维链）与 notice（截短
 * 等非致命提示，只给人看）同样参与：研究收工总结这类消息正文全在思考块里
 * （content 为空），不接则整段漏翻；三段各自判据、各自缓存键，作为独立
 * 文本段进同一批量协议。
 */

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

/** djb2 + 长度后缀：同一语种内几乎不撞，撞了也只是显示近似译文，无害 */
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
    /* 配额超限：淘汰最旧的一半再试一次，仍失败就放弃（译文只在会话内不缓存） */
    try {
      const keys = Object.entries(cache.entries)
        .sort((a, b) => a[1].ts - b[1].ts)
        .slice(0, Math.floor(CACHE_MAX / 2))
        .map(([k]) => k);
      for (const k of keys) delete cache.entries[k];
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      /* 放弃缓存：本次译文仍然生效，只是不持久 */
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

/** 剥掉围栏代码块与行内代码：语言判定只看自然语言部分 */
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
  /* 判据：散文类回复比例远偏一侧（中文散文 >0.2，英文 <0.02），0.08 分界
   * 对它们稳；但数字/路径密集的混排（研究 note/脚本 summary 的
   * "R10：真续训…choice_acc=0.4928" 形态）汉字被 ASCII 稀释到 0.03~0.08，
   * 单看比例会漏——英文方向加绝对数兜底（≥4 个汉字即视为含中文内容）；
   * 纯代码剥离后残留一两个中文字的近代码文本两条判据都不过，仍不翻。 */
  return locale === 'en' ? (r >= 0.08 || cjk >= 4) : r < 0.08;
}

/**
 * 一批译文：标记分段协议（<<<#N#>>> 前缀）让多条消息一次往返，模型照抄
 * 标记、按段切回；缺段/标记错乱/上游失败都返回 null——调用方保留原文。
 */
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

/**
 * 三段译文回填（content/reasoning/notice 各自查缓存）：有命中返回新对象，
 * 无变化返回原对象（引用不变，调用方的 patch 判定与 React 比较都省事）。
 * user/tool/system 消息原样返回。异步版翻完写缓存后与同步版共用这里。
 */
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

/**
 * 历史消息的显示层翻译入口：返回同形数组——assistant 消息里已有译文
 * （缓存命中或本次翻得）的替换 content/reasoning/notice，其余原样。
 * user/tool/system 消息一律不动。无可用模型或全部免翻时原数组内容不变。
 */
export async function translateHistoryMessages(opts: {
  locale: Locale;
  /** 执行翻译的模型 id（'' = 无可用模型，跳过翻译） */
  model: string;
  /** MS 默认模型的会话令牌（x-swift-api-key 头）；models.json 条目不传 */
  apiKey?: string;
  msgs: ChatMessage[];
}): Promise<ChatMessage[]> {
  const { locale, model, apiKey, msgs } = opts;
  if (!model || !msgs.length) return msgs;
  /* 翻译单元是 assistant 消息的 content/reasoning/notice 三个独立文本段
   * （各自判据 + 各自缓存键），收集未命中的段进批量协议 */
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

/**
 * 同步版补丁：只查缓存不动模型。会话在翻译请求跑的几秒里又长出新回合时，
 * 用它对齐现状——新回合没有译文就保持原文，等下一次取史/对账再补。
 */
export function applyCachedTranslations(locale: Locale, msgs: ChatMessage[]): ChatMessage[] {
  return msgs.map((m) => withCachedTranslations(locale, m));
}
