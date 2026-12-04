// Copyright (c) ModelScope Contributors. All rights reserved.

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from 'cn';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useT } from '@/i18n';

/** Copy button. Replaces antd Typography.Text copyable. On success no toast - the icon turns into a check for 1.2s, since the action may be repeated several times per page (copying service addresses one by one). Uses navigator.clipboard (https or localhost only; TrainBench runs locally) and fails silently. Exported separately because copying has two looks (after text in CopyText, floating on CodeBlock) but one implementation. */
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const { t } = useT();
  const l = label ?? t('copy.copy');

  const copy = async (e: React.MouseEvent) => {
    /* This button often sits inside a fully clickable list row; stop propagation to avoid triggering navigation */
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.setTimeout(() => setDone(false), 1200);
    } catch {
      /* When browser policy blocks the clipboard, do nothing; the text can still be selected by hand */
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={l}
          onClick={copy}
          className="text-muted-foreground/60 hover:text-foreground shrink-0 cursor-pointer transition-colors"
        >
          {done ? <Check size={12} className="text-state-done" /> : <Copy size={12} />}
        </button>
      </TooltipTrigger>
      <TooltipContent>{done ? t('copy.copied') : l}</TooltipContent>
    </Tooltip>
  );
}

/** Text + trailing copy button. Long text is truncated and the button is never squeezed out */
export function CopyText({
  text,
  children,
  mono,
  className,
  label,
}: {
  text: string;
  children?: React.ReactNode;
  /** Monospace for things like service addresses and task ids */
  mono?: boolean;
  className?: string;
  label?: string;
}) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', mono && 'font-mono', className)}>
      <span className="truncate">{children ?? text}</span>
      <CopyButton text={text} label={label} />
    </span>
  );
}
