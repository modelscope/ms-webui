// Copyright (c) ModelScope Contributors. All rights reserved.

import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BookOpen, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Sun } from 'lucide-react';
import { ChromeIconButton } from './ChromeIconButton';
import { TITLEBAR_H } from './metrics';
import { moduleOf } from '@/theme/modules';
import { useSettings } from '@/settings/SettingsContext';
import { useT, type MessageKey } from '@/i18n';

/** Window titlebar: sidebar toggle + back/forward on the left, current location centered, global links on the right. Deliberately no breadcrumbs and no centered large search bar — search lives in the sidebar. */

export function Titlebar({
  collapsed,
  onToggleSidebar,
}: {
  collapsed: boolean;
  onToggleSidebar: () => void;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const current = moduleOf(pathname);
  const { t, locale } = useT();
  const { settings, update } = useSettings();
  /* Module-independent routes (e.g. /settings) belong to no module: moduleOf falls back to chat, and slicing pathname with the chat prefix yields fragments like "ings". When no module really matches, do not slice the prefix or show a module name; hand the path segments to tail for translation. */
  const inModule = pathname === current.path || pathname.startsWith(current.path + '/');
  const rest = (inModule ? pathname.slice(current.path.length) : pathname).split('/').filter(Boolean);

  const tail: Record<string, MessageKey> = {
    new: 'titlebar.pageNew',
    log: 'titlebar.pageLog',
    metrics: 'titlebar.pageMetrics',
    result: 'titlebar.pageResult',
    edit: 'titlebar.pageEdit',
    settings: 'titlebar.pageSettings',
  };
  const sub = rest.map((s) => (tail[s] ? t(tail[s]) : s)).join(' · ');

  /* Three-state theme cycle: light → dark → system (icon shows the current state, tooltip explains) */
  const nextTheme = settings.theme === 'light' ? 'dark' : settings.theme === 'dark' ? 'system' : 'light';
  const ThemeIcon = settings.theme === 'light' ? Sun : settings.theme === 'dark' ? Moon : Monitor;

  return (
    <div
      className="bg-sidebar border-sidebar-border flex shrink-0 items-center gap-0.5 border-b px-2.5 select-none"
      style={{ height: TITLEBAR_H }}
    >
      <ChromeIconButton
        icon={collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        label={collapsed ? t('titlebar.expandSidebar') : t('titlebar.collapseSidebar')}
        onClick={onToggleSidebar}
      />
      <ChromeIconButton icon={<ArrowLeft size={15} />} label={t('titlebar.back')} onClick={() => navigate(-1)} />
      <ChromeIconButton icon={<ArrowRight size={15} />} label={t('titlebar.forward')} onClick={() => navigate(1)} />

      <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
        {inModule && <span className="text-sidebar-foreground/60 text-xs whitespace-nowrap">{t(current.label)}</span>}
        {sub && (
          <span className="text-sidebar-foreground/40 text-xs whitespace-nowrap">{sub}</span>
        )}
      </div>

      <ChromeIconButton
        icon={<ThemeIcon size={14} />}
        label={t(`theme.${settings.theme}` as MessageKey)}
        onClick={() => update('theme', nextTheme)}
      />
      <ChromeIconButton
        icon={<BookOpen size={14} />}
        label={t('common.docs')}
        /* The v5 docs under the site's stable version alias: the page follows the newest release without a link change */
        href={`https://modelscope.github.io/ms-swift-space/${locale}/docs/latest/get-started/quick-start/`}
      />
    </div>
  );
}
