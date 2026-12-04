// Copyright (c) ModelScope Contributors. All rights reserved.

import { memo, useEffect, useRef } from 'react';
import { cn } from 'cn';
import { contentHeight } from '@/layout/metrics';

/** Log view. The real implementation pulls output.log incrementally by byte offset (SSE); this only renders the given lines, with scrolling and coloring fixed here. Colors come from --state-* and --chart-* variables so light and dark themes both work. */
export function LogViewer({
  lines,
  follow = true,
  /* 192px is the detail page's own header and tab bar; height follows automatically when the bottom tips bar toggles */
  height = contentHeight(192),
  id,
  className,
}: {
  lines: string[];
  follow?: boolean;
  height?: string | number;
  /** Root element anchor id: used by scrollIntoView when the list entry jumps in with a #log hash */
  id?: string;
  /** Appended to the root element, e.g. scroll-mt-* (leaves room for the tab bar above when scrolling into view) */
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  /* Stick-to-bottom: unconditional following would yank the user back to the bottom on high-frequency appends. Unfollow when scrollTop decreases (user scrolled up); resume when within 24px of the bottom - 'not at bottom' cannot be the unfollow condition because appends fire scroll events with unchanged scrollTop and larger scrollHeight. Near-bottom is checked first: beginRun replaces the log with a 1-line placeholder and the browser clamps scrollTop to 0, which also fires a scroll event; checking the decrease first would unfollow for good. */
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    const prev = lastTopRef.current;
    lastTopRef.current = el.scrollTop;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) {
      stickRef.current = true;
    } else if (el.scrollTop < prev - 1) {
      stickRef.current = false;
    }
  };

  useEffect(() => {
    if (follow && stickRef.current && boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight;
    }
  }, [lines, follow]);

  return (
    <div
      ref={boxRef}
      onScroll={onScroll}
      id={id}
      className={cn(
        'bg-muted border-border overflow-auto border py-3 font-mono text-[12.5px] leading-5',
        className,
      )}
      style={{ height }}
    >
      {lines.map((line, i) => <LogLine key={i} line={line} number={i + 1} />)}
    </div>
  );
}

// Appending does not recolor history lines; the theme still switches live through CSS variables.
const LogLine = memo(function LogLine({ line, number }: { line: string; number: number }) {
  return (
    <div className="flex px-3.5 whitespace-pre-wrap break-all">
      <span className="text-muted-foreground/60 w-10 flex-none pr-3.5 text-right select-none tabular">{number}</span>
      <span style={{ color: colorOf(line) }}>{line}</span>
    </div>
  );
});

/** ERROR before WARN, timestamp matched last; workflow segments still take priority. */
function colorOf(line: string): string {
  if (line.startsWith('[workflow]')) return 'var(--chart-2)';
  if (/\b(ERROR|Traceback|CUDA out of memory|FAILED)\b/.test(line) || line.includes('运行失败')) return 'var(--state-failed)';
  if (/\bWARN(ING)?\b/.test(line)) return 'var(--state-paused)';
  if (line.startsWith('{')) return 'var(--chart-3)';
  if (/^\[\d{4}-/.test(line) || line.includes('run.sh')) return 'var(--muted-foreground)';
  return 'var(--foreground)';
}
