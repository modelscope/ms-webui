// Copyright (c) ModelScope Contributors. All rights reserved.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { migrateSystemPrompts, PRESET_SYSTEM_PROMPTS, type SystemPromptsState } from '@/store/systemPrompts';
import { defaultColorSchemes, normalizeColorSchemes, type ColorSchemes } from '@/theme/palettes';

/** Global preferences. The first global state in the project—before it every bit of state was a page's own useState. Reason: the tips toggle is changed on the settings page but takes effect in the footbar, far apart in the component tree. Persisted machine-side (~/.trainbench/trainbench-settings.json, same directory as models.json), read and written in full via /api/settings, so preferences survive stopping TrainBench or switching browsers, which localStorage can't guarantee. Writes are optimistic: change locally, debounced POST; a server write failure only affects the next startup read, no rollback. Exception in expo mode (shared machine): the machine-side file is a shared surface, so this state lives in the tab's sessionStorage—starts from defaults, survives a refresh, vanishes when the tab closes, no POST ever sent (the server also returns 403 for POST as a second guard) */

/** Sampling params sent with every chat request, and the context budget of the chat history */
/** Context budget of the chat history, in tokens. Rolling summary and in-turn truncation judge by it; it must not exceed the real window of the chosen model */
export const CONTEXT_LENGTHS = [100_000, 200_000, 400_000, 1_000_000] as const;
export type ContextLength = (typeof CONTEXT_LENGTHS)[number];

export interface ChatDefaults {
  temperature: number;
  topP: number;
  contextLength: ContextLength;
}

/* Locally defined union (isomorphic to i18n's Locale): SettingsContext doesn't import i18n to avoid a module cycle between providers */
export type UiLocale = 'zh' | 'en';
export type UiTheme = 'light' | 'dark' | 'system';
/** Hub source: whether model/dataset downloads and skill listings use ModelScope (ms, default) or HuggingFace (hf) */
export type HubMode = 'ms' | 'hf';

export interface Settings {
  /** Rotate tips in the footer */
  tipsEnabled: boolean;
  /** Example prompts under the home-page input: a click fills the input and switches Auto Research on */
  showHeroCases: boolean;
  /** UI language (i18n: zh/en, default zh) */
  locale: UiLocale;
  /** UI theme: light / dark / system (default system) */
  theme: UiTheme;
  /** Light/dark color schemes; stores only the preset and user color overrides */
  colorSchemes: ColorSchemes;
  /** Whether AI changes need human confirmation. On by default and strongly recommended to keep on—the graph is the single source of truth, and silent AI edits would make "who set lr to 1e-3" untraceable */
  aiConfirmBeforeApply: boolean;
  /** Assistant model selection (remembered globally): '' = never chosen, falls back to the MS default or the first in the list; shared by all page assistants */
  aiModel: string;
  /** Python interpreter spawned by the task executor. null = server default (SWIFT_PYTHON env var or built-in path); otherwise this wins */
  pythonPath: string | null;
  /** twinkle-server endpoint (global default for remote training): gateway base URL + api key. Training/research task server_base_url/server_api_key params take precedence, this next; '' = follow the hub default (ms→modelscope.cn/twinkle, hf→modelscope.ai/twinkle, effective immediately on hub switch). Local mode stores it in the local settings file; expo mode keeps it only in browser session memory */
  serverBaseUrl: string | null;
  serverApiKey: string | null;
  /** Default chat sampling params */
  chatDefaults: ChatDefaults;
  /** ModelScope personal access token (PAT): auth credential for the default model in research chats and the Tinker service. Local mode stores it in the local settings file; expo mode keeps it only in browser session memory */
  msToken: string;
  /** HuggingFace access token: credential for downloading gated/private models when hub=hf (HF_TOKEN). When empty, falls back to the standard HF_TOKEN env var in the shell. Local mode stores it in the local settings file; expo mode keeps it only in browser session memory */
  hfToken: string;
  /** System prompt library and its two bindings (chat base / research mode) */
  systemPrompts: SystemPromptsState;
  /** Hub source: hub for model/dataset downloads by task subprocesses (training/deployment etc.) and skill listing ownership. The TRAINBENCH_HUB env var takes precedence over this field (locked in integrated deployments); this is only the preference when no env is set. Read by the server on each spawn / skill listing, so switching takes effect immediately */
  hub: HubMode;
}

const DEFAULTS: Settings = {
  tipsEnabled: true,
  showHeroCases: true,
  locale: 'zh',
  theme: 'system',
  colorSchemes: defaultColorSchemes(),
  aiConfirmBeforeApply: true,
  aiModel: '',
  msToken: '',
  hfToken: '',
  pythonPath: null,
  serverBaseUrl: null,
  serverApiKey: null,
  chatDefaults: { temperature: 0.7, topP: 0.8, contextLength: 100_000 },
  systemPrompts: PRESET_SYSTEM_PROMPTS,
  hub: 'ms',
};

/** Expo mode copy of the settings: the tab's sessionStorage, so a refresh keeps them and closing the tab drops them */
const EXPO_STORAGE_KEY = 'trainbench-expo-settings';

/** Legacy localStorage key: for migration only (read once and discarded, machine side becomes the single source of truth) */
const LEGACY_STORAGE_KEY = 'swift-webui.settings.v1';

/** The server file may hold partial fields (old versions/hand-written): merge layer by layer + dangling bindings fall back */
function mergeSaved(saved: unknown): Settings {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return DEFAULTS;
  const s = saved as Partial<Settings>;
  /* Old copies may still carry the retired maxTokens / thinking fields: only the current three are read */
  const contextLength = CONTEXT_LENGTHS.find((n) => n === s.chatDefaults?.contextLength) ?? DEFAULTS.chatDefaults.contextLength;
  const chatDefaults: ChatDefaults = {
    temperature: typeof s.chatDefaults?.temperature === 'number' ? s.chatDefaults.temperature : DEFAULTS.chatDefaults.temperature,
    topP: typeof s.chatDefaults?.topP === 'number' ? s.chatDefaults.topP : DEFAULTS.chatDefaults.topP,
    contextLength,
  };
  let systemPrompts: SystemPromptsState =
    s.systemPrompts && Array.isArray(s.systemPrompts.prompts) && s.systemPrompts.prompts.length
      ? { ...DEFAULTS.systemPrompts, ...s.systemPrompts }
      : DEFAULTS.systemPrompts;
  /* Preset-rename migration: old copies aligned to the current factory shape, bindings normalized (systemPrompts.migrateSystemPrompts) */
  systemPrompts = migrateSystemPrompts(systemPrompts);
  if (!systemPrompts.prompts.some((p) => p.id === systemPrompts.baseId)) {
    systemPrompts = { ...systemPrompts, baseId: systemPrompts.prompts[0].id };
  }
  if (!systemPrompts.prompts.some((p) => p.id === systemPrompts.researchId)) {
    systemPrompts = { ...systemPrompts, researchId: systemPrompts.prompts[0].id };
  }
  /* Enum fields are sanitized separately (old files may lack them / hand-written files may have invalid values) */
  const locale: UiLocale = s.locale === 'en' ? 'en' : 'zh';
  const theme: UiTheme =
    s.theme === 'light' || s.theme === 'dark' || s.theme === 'system' ? s.theme : 'system';
  const hub: HubMode = s.hub === 'hf' ? 'hf' : 'ms';
  const msToken = typeof s.msToken === 'string' ? s.msToken : '';
  const hfToken = typeof s.hfToken === 'string' ? s.hfToken : '';
  const serverBaseUrl = typeof s.serverBaseUrl === 'string' ? s.serverBaseUrl : null;
  const serverApiKey = typeof s.serverApiKey === 'string' ? s.serverApiKey : null;
  const colorSchemes = normalizeColorSchemes(s.colorSchemes);
  return { ...DEFAULTS, ...s, locale, theme, hub, colorSchemes, msToken, hfToken, serverBaseUrl, serverApiKey, chatDefaults, systemPrompts, showHeroCases: s.showHeroCases !== false };
}

interface SettingsCtx {
  settings: Settings;
  /** Change one field; for nested updates a function receives the latest sub-object to avoid consecutive operations overwriting each other */
  update: <K extends keyof Settings>(key: K, value: Settings[K] | ((previous: Settings[K]) => Settings[K])) => void;
  /** Restore defaults (including the prompt library back to presets) */
  reset: () => void;
  /** Whether server settings are loaded (ChatPage uses it for a one-time default sync) */
  loaded: boolean;
  /** Temporarily turn tips off for this session (the X on the footbar). Separate from settings.tipsEnabled: the X means "not now", the setting means "never again"; the former returns after refresh, the latter persists */
  tipsDismissed: boolean;
  dismissTips: () => void;
  /** Launch mode (decided solely by server GET /api/mode); expo = exhibition (shared machine) */
  mode: 'normal' | 'expo';
}

const Ctx = createContext<SettingsCtx | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [tipsDismissed, setTipsDismissed] = useState(false);
  /* null = mode not yet probed (booting); the app shell isn't rendered then */
  const [mode, setMode] = useState<'normal' | 'expo' | null>(null);

  /* boot: fetch launch mode (the sole relay of server TRAINBENCH_MODE). Failure means normal—mode distinction is meaningless when the server doesn't respond */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let m: 'normal' | 'expo' = 'normal';
      try {
        const res = await fetch('/api/mode');
        if (res.ok && (await res.json()).mode === 'expo') m = 'expo';
      } catch {
        /* Unreadable: fall back to normal */
      }
      if (!cancelled) setMode(m);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* Fetch on mount. Skipped in expo mode—the server only returns an empty object (defaults), which would drag machine leftovers into the session; go straight to loaded with defaults, all changes in memory. Migration: when the server has no file yet (empty object) but old localStorage has values, merge them in—the subsequent debounced POST persists them machine-side and localStorage retires */
  useEffect(() => {
    /* Don't fetch before mode is probed—reading the machine-side file as normal under expo would bring shared config into the session */
    if (!mode) return;
    if (mode === 'expo') {
      /* The tab's sessionStorage: a refresh keeps the visitor's settings, closing the tab drops them */
      let next = DEFAULTS;
      try {
        const raw = sessionStorage.getItem(EXPO_STORAGE_KEY);
        if (raw) next = mergeSaved(JSON.parse(raw));
      } catch {
        /* Corrupt/unusable session copy: use the defaults */
      }
      setSettings(next);
      setLoaded(true);
      return;
    }
    let cancelled = false;
    fetch('/api/settings')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then((saved: unknown) => {
        if (cancelled) return;
        let next = mergeSaved(saved);
        const hasFile = saved && typeof saved === 'object' && Object.keys(saved).length > 0;
        if (!hasFile) {
          try {
            const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
            if (legacy) next = mergeSaved({ ...JSON.parse(legacy) });
          } catch {
            /* Corrupt/unusable legacy data: use the defaults */
          }
        }
        setSettings(next);
        setLoaded(true);
      })
      .catch(() => {
        /* Server unreachable: run with defaults first; this session's changes are POSTed after recovery */
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  /* Expo write-back: the tab's sessionStorage only, never the machine-side file */
  useEffect(() => {
    if (!loaded || mode !== 'expo') return;
    try {
      sessionStorage.setItem(EXPO_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      /* Storage full or blocked: the settings stay in memory for this page lifetime */
    }
  }, [settings, loaded, mode]);

  /* Debounced write-back to the server: slider-like controls fire many updates in a row and per-update POSTs would overwhelm the middleware */
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!loaded || mode === 'expo') return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      }).catch(() => {
        /* Write failed: still effective for this session; the next start reads the old value and the settings page shows the real state */
      });
    }, 300);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [settings, loaded, mode]);

  const update = useCallback(
    <K extends keyof Settings>(key: K, value: Settings[K] | ((previous: Settings[K]) => Settings[K])) =>
      setSettings((s) => ({ ...s, [key]: typeof value === 'function' ? value(s[key]) : value })),
    [],
  );

  const reset = useCallback(() => setSettings({ ...DEFAULTS, colorSchemes: defaultColorSchemes() }), []);
  const dismissTips = useCallback(() => setTipsDismissed(true), []);

  const value = useMemo(
    () => ({ settings, update, reset, loaded, tipsDismissed, dismissTips, mode: mode ?? 'normal' }),
    [settings, update, reset, loaded, tipsDismissed, dismissTips, mode],
  );

  /* Don't render the app shell before boot has probed the mode (one local request, avoids expo semantics flickering) */
  if (mode === null) return null;

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings(): SettingsCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSettings 必须在 SettingsProvider 里用');
  return v;
}

export { DEFAULTS as DEFAULT_SETTINGS };
