// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Hover hint. Wraps the three Radix layers (Root / Trigger asChild / Content) into one, used like the old antd `title`. children must be a single ref-accepting element (asChild attaches events and positioning to it; a string or Fragment gets no node and the bubble lands in the page's top-left corner). Delay is set once by the TooltipProvider in main.tsx (400ms) so that densely packed icon buttons feel consistent. */
export function Hint({
  title,
  side = 'top',
  children,
}: {
  /** When empty, wraps nothing, sparing callers a conditional render */
  title?: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: ReactNode;
}) {
  if (!title) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{title}</TooltipContent>
    </Tooltip>
  );
}
