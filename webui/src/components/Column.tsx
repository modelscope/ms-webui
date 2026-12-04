// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import { cn } from 'cn';

/** Content column. Content is centered in a column instead of spanning the full width - one of the reasons this reads as an app rather than an admin console. Width must have a single source: the page header and the body are adjacent blocks whose left edges must align exactly. */
export function Column({
  wide,
  className,
  children,
}: {
  /** Wide column for detail pages: curves and logs need more than 880px */
  wide?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn('mx-auto w-full px-8', wide ? 'max-w-[1240px]' : 'max-w-[880px]', className)}
    >
      {children}
    </div>
  );
}
