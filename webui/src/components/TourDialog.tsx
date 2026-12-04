// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useT } from '@/i18n';
import { useSettings } from '@/settings/SettingsContext';

/** 'Tour seen' flag (non-sensitive, stored in localStorage; no tour in demo mode) */
const TOUR_KEY = 'trainbench.tour-done';

/** Each step anchors to a real UI element (Sidebar's data-tour marks); falls back to centered when not found */
const STEPS = [
  { target: '[data-tour="chat"]', titleKey: 'tour.step1Title', descKey: 'tour.step1Desc' },
  { target: '[data-tour="train"]', titleKey: 'tour.step2Title', descKey: 'tour.step2Desc' },
  { target: '[data-tour="workflow"]', titleKey: 'tour.step3Title', descKey: 'tour.step3Desc' },
  { target: '[data-tour="ms-token"]', titleKey: 'tour.step4Title', descKey: 'tour.step4Desc' },
] as const;

/** Padding of the highlight box around the target (px); the dashed ring is a size larger than the target for emphasis */
const PAD = 6;
/** Bubble width (px), for positioning */
const CARD_W = 300;

/** First-run tour in local mode (demo mode has no tour, it uses TokenIntroDialog): each step circles the target with a dashed box, dims the rest (a giant box-shadow with a hole) and shows an explanation bubble. Skippable and reviewable; appears only on first entry. Target position is re-measured on step change and window resize. */
export function TourDialog() {
  const { t } = useT();
  const { mode } = useSettings();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  /* null = target element not mounted yet (sidebar not rendered): draw nothing, re-measure next frame */
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (mode !== 'normal') return;
    try {
      if (localStorage.getItem(TOUR_KEY)) return;
    } catch {
      /* Storage restricted: don't show again in this session */
    }
    setOpen(true);
  }, [mode]);

  /* Measure the current step's target; measure again next frame after render to absorb layout jitter */
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const measure = () => {
      const el = document.querySelector(STEPS[step].target);
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    raf = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', measure);
    };
  }, [open, step]);

  const close = () => {
    try {
      localStorage.setItem(TOUR_KEY, '1');
    } catch {
      /* Same as above */
    }
    setOpen(false);
  };

  if (!open) return null;

  const last = step === STEPS.length - 1;
  /* Highlight box bounds; when the target is absent the box degrades to a placeholder at screen center (the bubble centers with it) */
  const left = rect ? rect.left - PAD : Math.max(16, window.innerWidth / 2 - CARD_W / 2);
  const top = rect ? rect.top - PAD : Math.max(16, window.innerHeight / 2 - 60);
  const width = rect ? rect.width + PAD * 2 : CARD_W;
  const height = rect ? rect.height + PAD * 2 : 48;
  /* Bubble: below the box by default; moves above when it does not fit (near the bottom) */
  const below = top + height + 12 + 210 < window.innerHeight;
  const cardTop = below ? top + height + 12 : Math.max(12, top - 210 - 12);
  const cardLeft = Math.min(Math.max(12, left), Math.max(12, window.innerWidth - CARD_W - 12));

  return (
    /* Full-screen interception layer: clicking blank space = next step (prevents mis-operation during the tour); buttons each stopPropagation */
    <div
      className="fixed inset-0 z-50"
      onClick={() => (last ? close() : setStep((s) => s + 1))}
    >
      {/* Cutout mask: dashed highlight box + a huge shadow darkening the surroundings while the target stays readable */}
      <div
        className="border-primary pointer-events-none absolute rounded-lg border-2 border-dashed"
        style={{
          left,
          top,
          width,
          height,
          boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)',
        }}
      />
      {/* Explanation bubble */}
      <div
        className="bg-card border-border absolute rounded-xl border p-4 shadow-xl"
        style={{ left: cardLeft, top: cardTop, width: CARD_W }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-foreground text-[14px] font-semibold">{t(STEPS[step].titleKey)}</div>
        <p className="text-muted-foreground mt-1.5 text-[13px] leading-5">{t(STEPS[step].descKey)}</p>
        <div className="mt-3 flex items-center gap-1.5">
          {STEPS.map((s, i) => (
            <span
              key={s.titleKey}
              className={i === step ? 'bg-primary h-1.5 w-4 rounded-full' : 'bg-muted-foreground/30 h-1.5 w-1.5 rounded-full'}
            />
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={close}>
            {t('tour.skip')}
          </Button>
          <div className="flex gap-1.5">
            {step > 0 && (
              <Button variant="outline" size="sm" className="h-7 px-3 text-xs" onClick={() => setStep((s) => s - 1)}>
                {t('tour.prev')}
              </Button>
            )}
            <Button size="sm" className="h-7 px-3 text-xs" onClick={() => (last ? close() : setStep((s) => s + 1))}>
              {last ? t('tour.done') : t('tour.next')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
