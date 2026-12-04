// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import { cn } from 'cn';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Frameless icon button for the shell (titlebar / sidebar / tips bar). Not shadcn Button variant="ghost": that variant's hover is bg-accent, which belongs to the content area; shell regions must use the sidebar-* variables, hence a separate component — the single place defining what hover feedback looks like on the shell. */
export function ChromeIconButton({
  icon,
  label,
  onClick,
  href,
  size = 26,
  side = 'bottom',
  className,
}: {
  icon: ReactNode;
  /** Serves as both tooltip text and accessible name */
  label: string;
  onClick?: () => void;
  /** When set, renders as a link that opens in a new window */
  href?: string;
  size?: number;
  /** The row hugging the tips bar must pop upward, otherwise the bubble falls outside the viewport */
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
}) {
  const shared = cn(
    'ui-chrome-button inline-flex shrink-0 items-center justify-center rounded-md transition-colors duration-[140ms]',
    'text-sidebar-foreground/65 hover:bg-sidebar-accent hover:text-sidebar-foreground',
    'focus-visible:ring-sidebar-ring cursor-pointer focus-visible:ring-2 focus-visible:outline-none',
    className,
  );
  const box = { width: size, height: size };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={label}
            className={shared}
            style={box}
          >
            {icon}
          </a>
        ) : (
          <button
            type="button"
            aria-label={label}
            onClick={(e) => {
              /* In the sidebar this button sits inside a <Link>; without the stop it would trigger an extra route navigation */
              e.preventDefault();
              e.stopPropagation();
              onClick?.();
            }}
            className={shared}
            style={box}
          >
            {icon}
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}
