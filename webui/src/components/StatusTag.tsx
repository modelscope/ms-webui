// Copyright (c) ModelScope Contributors. All rights reserved.

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { TaskStatus } from '@/mock/types';
import { useT, type MessageKey } from '@/i18n';

/** Status tag. RUNNING / IDLE / DONE / FAILED / STOPPED - IDLE is only produced by research sessions (stalled, awaiting wake-up), never by executor tasks. Thin border + very faint background; rounded-sm (18px line height would look fat at 8px). Colors come from --state-* in index.css so canvas nodes/edges and this tag stay in sync; background and border derive from the same variable via color-mix, so dark mode follows automatically. Tooltips state how each status is determined so STOPPED is not mistaken for DONE. */
const STATUS_META: Record<TaskStatus, { text: MessageKey; token: string; live?: boolean; hint: MessageKey }> =
  {
    RUNNING: {
      text: 'status.running',
      token: '--state-running',
      live: true,
      hint: 'status.runningHint',
    },
    IDLE: {
      text: 'status.idle',
      token: '--state-idle',
      hint: 'status.idleHint',
    },
    DONE: {
      text: 'status.done',
      token: '--state-done',
      hint: 'status.doneHint',
    },
    FAILED: {
      text: 'status.failed',
      token: '--state-failed',
      hint: 'status.failedHint',
    },
    STOPPED: {
      text: 'status.stopped',
      token: '--state-paused',
      hint: 'status.stoppedHint',
    },
  };

export function StatusTag({ status }: { status: TaskStatus }) {
  const { t } = useT();
  const s = STATUS_META[status];
  const c = `var(${s.token})`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex cursor-default items-center gap-1.5 rounded-sm border px-2 text-[11.5px] leading-[18px] font-medium whitespace-nowrap"
          style={{
            color: c,
            /* 8% / 28% were found by trial: background shows the hue without overpowering the text, border outlines the shape */
            background: `color-mix(in oklab, ${c} 8%, var(--background))`,
            borderColor: `color-mix(in oklab, ${c} 28%, var(--background))`,
          }}
        >
          <span
            className={s.live ? 'status-dot-live' : undefined}
            style={{ width: 5, height: 5, borderRadius: '50%', background: c, flex: 'none' }}
          />
          {t(s.text)}
        </span>
      </TooltipTrigger>
      <TooltipContent>{t(s.hint)}</TooltipContent>
    </Tooltip>
  );
}
