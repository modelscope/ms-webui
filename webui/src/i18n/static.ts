// Copyright (c) ModelScope Contributors. All rights reserved.

/** Pure static part of i18n: locale tables, interpolation and tStatic. Split from index.tsx so api-layer error messages can fetch translations in node (server-side headless runner) without importing the React context. LocaleProvider reuses the same tables and interpolation; the setCurrentLocale language mirror is still synced by the Provider during render. */
import { zh } from './locales/zh';
import { en } from './locales/en';

export type Locale = 'zh' | 'en';
export type MessageKey = keyof typeof zh;

/** Language menu metadata: label is always written in that language itself (industry convention) and is never translated */
export const LOCALES: ReadonlyArray<{ value: Locale; label: string; short: string }> = [
  { value: 'zh', label: '简体中文', short: '中' },
  { value: 'en', label: 'English', short: 'EN' },
];

/** Locale tables: missing en falls back to the zh source (shared by index.tsx t() and tStatic) */
export const TABLES: Record<Locale, Partial<Record<MessageKey, string>>> = { zh, en };

/* Locale mirror outside the component tree: synced when LocaleProvider renders, for plain modules such as the api layer. Requests are only sent after the Provider mounts, so the mirror is always initialized; synced during render rather than in an effect so requests fired within the first frame also get the right locale. Nobody syncs it on the node side, so it stays zh — headless turn message text is zh anyway. */
let currentLocale: Locale = 'zh';

/** Used by LocaleProvider to sync the locale mirror */
export function setCurrentLocale(l: Locale): void {
  currentLocale = l;
}

/** Read the locale mirror: for data overlays outside the component tree (e.g. registry doc translations) that pick a language without going through a MessageKey */
export function getCurrentLocale(): Locale {
  return currentLocale;
}

/* AI reply-language directive: a system injection block that makes the model reply in the UI language, shared by every turn assembly site (PageAssistant / aiAssist / ChatPage / turnEngine wake turns). Written in the target language itself (strongest constraint on the model); not UI copy and not routed through i18n keys. Lives in this pure static module so the node side (wake turns) can import it. The exclusion clause for code/commands/param names exists because without it the model translates them into Chinglish or Chinese transliterations and quoted logs no longer match. */
export function replyLanguageSystem(locale: Locale): string {
  return locale === 'en'
    ? 'Always respond in English, regardless of the language the user writes in; keep code, commands, parameter names, and quoted logs verbatim.'
    : '始终用中文回复，无论用户消息用什么语言书写；代码、命令、参数名与引用的日志保持原文不译。';
}

/** Translation for use outside the component tree (api-layer error messages, boot-time providers, node-side runner) */
export function tStatic(key: MessageKey, vars?: Record<string, string | number>): string {
  return interpolate(TABLES[currentLocale][key] ?? zh[key], vars);
}

export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}
