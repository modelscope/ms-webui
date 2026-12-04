// Copyright (c) ModelScope Contributors. All rights reserved.

/** i18n runtime: LocaleProvider sits inside SettingsProvider (language is a machine-side persisted preference like theme); t() reads the current locale table and falls back to the zh source. Interpolation uses {name} placeholders. No third-party i18n lib: the key type is inferred from zh.ts (a wrong key fails at compile time), locale tables are two plain ts files and the fallback is one line. */
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useSettings } from '@/settings/SettingsContext';
/* Pure static part (tables/interpolation/tStatic) split into static.ts: the api layer reuses it in node without pulling in React */
import { LOCALES, TABLES, replyLanguageSystem, setCurrentLocale, tStatic, interpolate, type Locale, type MessageKey } from './static';

export { LOCALES, tStatic, replyLanguageSystem };
export type { Locale, MessageKey };

interface LocaleCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}

const Ctx = createContext<LocaleCtx | null>(null);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const { settings, update } = useSettings();
  const locale: Locale = settings.locale;
  const value = useMemo<LocaleCtx>(
    () => {
      setCurrentLocale(locale);
      return {
        locale,
        setLocale: (l) => update('locale', l),
        t: (key, vars) => interpolate(TABLES[locale][key] ?? tStatic(key), vars),
      };
    },
    [locale, update],
  );
  /* html lang follows the locale (read by assistive tech and browser translation) */
  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  }, [locale]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useT(): LocaleCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useT 必须在 LocaleProvider 里用');
  return v;
}

export type { MessageTable } from './locales/zh';
