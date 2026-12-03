/**
 * i18n 的纯静态部分：语种表、插值与 tStatic。
 *
 * 从 index.tsx 拆出——api 层错误消息要在 node（server 侧 headless runner）里
 * 也能取翻译，不能连带 React 上下文一起 import。LocaleProvider 侧复用同一
 * 份表与插值，语言镜像 setCurrentLocale 仍由 Provider 渲染期同步。
 */
import { zh } from './locales/zh';
import { en } from './locales/en';

export type Locale = 'zh' | 'en';
export type MessageKey = keyof typeof zh;

/** 语言菜单元数据：label 恒以该语言自身书写（业界惯例），不参与翻译 */
export const LOCALES: ReadonlyArray<{ value: Locale; label: string; short: string }> = [
  { value: 'zh', label: '简体中文', short: '中' },
  { value: 'en', label: 'English', short: 'EN' },
];

/** 语种表：en 缺译回落 zh 源文案（index.tsx 的 t() 与 tStatic 共用） */
export const TABLES: Record<Locale, Partial<Record<MessageKey, string>>> = { zh, en };

/*
 * 组件树外的语种镜像：LocaleProvider 渲染时同步，供 api 层等纯模块取翻译。
 * 请求都在 Provider 挂载之后才发出，镜像必然已初始化；挂在渲染期而非 effect 里，
 * 是为了首帧内同步发出的请求也能拿到正确语种。node 侧无人同步，恒中文——
 * headless 回合的消息文本本来就用中文。
 */
let currentLocale: Locale = 'zh';

/** LocaleProvider 侧同步语种镜像用 */
export function setCurrentLocale(l: Locale): void {
  currentLocale = l;
}

/*
 * AI 回复语言指令：让模型输出跟随界面语言的 system 注入块，各回合组装点
 * （PageAssistant / aiAssist / ChatPage / turnEngine 唤醒回合）统一使用。
 * 文案按目标语言自身书写（对模型的约束力最强），不是界面文案，不走 i18n 键；
 * 放在纯静态模块，node 侧（唤醒回合）也能 import。代码/命令/参数名不译是
 * 排除条款：不限制它们会被模型译成中式英文或中文音译，引用日志就对不上了。
 */
export function replyLanguageSystem(locale: Locale): string {
  return locale === 'en'
    ? 'Always respond in English, regardless of the language the user writes in; keep code, commands, parameter names, and quoted logs verbatim.'
    : '始终用中文回复，无论用户消息用什么语言书写；代码、命令、参数名与引用的日志保持原文不译。';
}

/** 组件树外（api 层错误消息、启动期 provider、node 侧 runner）用的翻译 */
export function tStatic(key: MessageKey, vars?: Record<string, string | number>): string {
  return interpolate(TABLES[currentLocale][key] ?? zh[key], vars);
}

export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}
