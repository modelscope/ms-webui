// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Lightbulb, RotateCw, X } from 'lucide-react';
import { TIPS } from '@/config/tips';
import { useSettings } from '@/settings/SettingsContext';
import { useT } from '@/i18n';
import { ChromeIconButton } from './ChromeIconButton';
import { TIPSBAR_H } from './metrics';

/** Rotation interval (ms); fixed since the rotation-interval setting was removed */
const ROTATE_MS = 12_000;

/** Bottom tips bar: a 26px dark strip at the very bottom of the window, echoing the titlebar, with copy rotating on a timer with fade in/out. A tip with a url is one link opening the matching ms-swift docs page in a new tab (enUrl for en) with a trailing external-link icon; the icon sits outside the <a> because inside it the hover zone would overlap the text under truncate. Tips without a url stay plain text. Two exits by design: dismiss = not now, comes back after refresh; off in settings = never again, so the dismiss tooltip must say that settings offer a permanent off. The Radix Tooltip bubble is not hoverable, so a <Link> to settings inside it would be unreachable; the tooltip points to settings in plain text instead. */
export function TipsBar() {
  const { dismissTips } = useSettings();
  const { t, locale } = useT();
  const pool = TIPS;

  /* Start from a random tip on each mount, otherwise every open shows the same line */
  const [idx, setIdx] = useState(() => Math.floor(Math.random() * Math.max(1, pool.length)));
  /* Fade out before swapping the text to avoid an abrupt jump */
  const [visible, setVisible] = useState(true);

  const transitionTimer = useRef<number | null>(null);
  const clearTransition = useCallback(() => {
    if (transitionTimer.current !== null) {
      window.clearTimeout(transitionTimer.current);
      transitionTimer.current = null;
    }
  }, []);
  const next = useCallback(() => {
    clearTransition();
    setVisible(false);
    transitionTimer.current = window.setTimeout(() => {
      transitionTimer.current = null;
      setIdx((i) => (i + 1) % Math.max(1, pool.length));
      setVisible(true);
    }, 220);
  }, [clearTransition, pool.length]);

  useEffect(() => {
    /* Start the rotation timer on mount, restore it when visible again, clear on unmount so no stale callback remains */
    setVisible(true);
    const timer = window.setInterval(next, ROTATE_MS);
    return () => {
      window.clearInterval(timer);
      clearTransition();
    };
  }, [next, clearTransition]);

  /* The current index may go out of range once the pool shrinks; copy and links are taken per locale, en falls back to zh and the zh link */
  const tip = pool[idx % Math.max(1, pool.length)];
  if (!tip) return null;
  const tipText = locale === 'en' ? (tip.en ?? tip.text) : tip.text;
  const tipUrl = locale === 'en' ? (tip.enUrl ?? tip.url) : tip.url;

  return (
    <div
      className="bg-sidebar border-sidebar-border text-sidebar-foreground/60 flex shrink-0 items-center gap-2 overflow-hidden border-t pr-2 pl-3 text-[11.5px]"
      style={{ height: TIPSBAR_H }}
    >
      <Lightbulb size={11} className="text-titlebar-accent shrink-0" />
      <div
        className="ui-tips-transition flex min-w-0 flex-1 items-center gap-1 transition-[opacity,transform] duration-200"
        style={{
          opacity: visible ? 1 : 0,
          transform: visible ? 'translateY(0)' : 'translateY(3px)',
        }}
      >
        {tipUrl ? (
          <>
            <a
              href={tipUrl}
              target="_blank"
              rel="noreferrer"
              title={t('tipsbar.viewSource')}
              className="text-sidebar-foreground/80 hover:text-sidebar-foreground min-w-0 truncate underline-offset-2 hover:underline"
            >
              {tipText}
            </a>
            <ExternalLink size={10} className="text-sidebar-foreground/50 shrink-0" />
          </>
        ) : (
          <span className="min-w-0 truncate">{tipText}</span>
        )}
      </div>

      {/* side=top: this row hugs the viewport bottom, a bubble opening downward would be clipped */}
      <ChromeIconButton
        icon={<RotateCw size={10} />}
        label={t('tipsbar.next')}
        onClick={next}
        size={18}
        side="top"
      />
      <ChromeIconButton
        icon={<X size={10} />}
        label={t('tipsbar.dismissOnce')}
        onClick={dismissTips}
        size={18}
        side="top"
      />
    </div>
  );
}
