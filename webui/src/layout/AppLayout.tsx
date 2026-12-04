// Copyright (c) ModelScope Contributors. All rights reserved.

import { useLayoutEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Titlebar } from './Titlebar';
import { TipsBar } from './TipsBar';
import { CONTENT_H_VAR, contentHeightValue } from './metrics';
import { useSettings } from '@/settings/SettingsContext';
import { DECORATIVE_TOKENS, resolvePalette, type Palette } from '@/theme/palettes';

/** App shell: titlebar, sidebar, content area and bottom tips bar share the current mode's accent palette. The workflow dark canvas stays independent of the shell palette. */
export function AppLayout() {
  const [collapsed, setCollapsed] = useState(false);
  const { settings, tipsDismissed } = useSettings();

  /* Light/dark class and accent variables are applied together before paint; the system listener updates with the latest palette. */
  useLayoutEffect(() => {
    const root = document.documentElement;
    const originalDark = root.classList.contains('dark');
    const original = DECORATIVE_TOKENS.map((token) => ({
      token,
      value: root.style.getPropertyValue(`--${token}`),
      priority: root.style.getPropertyPriority(`--${token}`),
    }));
    let appliedDark = originalDark;
    let applied: Palette;
    const apply = (dark: boolean) => {
      appliedDark = dark;
      root.classList.toggle('dark', dark);
      const mode = dark ? 'dark' : 'light';
      applied = resolvePalette(mode, settings.colorSchemes[mode]);
      for (const token of DECORATIVE_TOKENS) root.style.setProperty(`--${token}`, applied[token]);
    };
    const mq = settings.theme === 'system' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    apply(mq ? mq.matches : settings.theme === 'dark');
    const onChange = (e: MediaQueryListEvent) => apply(e.matches);
    mq?.addEventListener('change', onChange);
    return () => {
      mq?.removeEventListener('change', onChange);
      /* Only revert writes still owned by this feature; keep properties later changed by other code. */
      for (const { token, value, priority } of original) {
        if (root.style.getPropertyValue(`--${token}`) !== applied[token]
          || root.style.getPropertyPriority(`--${token}`) !== '') continue;
        if (value) root.style.setProperty(`--${token}`, value, priority);
        else root.style.removeProperty(`--${token}`);
      }
      if (root.classList.contains('dark') === appliedDark) root.classList.toggle('dark', originalDark);
    };
  }, [settings.theme, settings.colorSchemes]);

  const tipsVisible = settings.tipsEnabled && !tipsDismissed;

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-background"
      style={
        {
          /* Full-screen pages (chat, workflow canvas) read the available height from this variable. The tips bar can be dismissed, so the height changes at runtime; only here knows whether to subtract those 26px. */
          [CONTENT_H_VAR]: contentHeightValue(tipsVisible),
        } as React.CSSProperties
      }
    >
      <Titlebar collapsed={collapsed} onToggleSidebar={() => setCollapsed((v) => !v)} />
      <div className="flex min-h-0 flex-1">
        <Sidebar collapsed={collapsed} />
        <main className="min-w-0 flex-1 overflow-auto bg-background">
          <Outlet />
        </main>
      </div>
      {tipsVisible && <TipsBar />}
    </div>
  );
}
