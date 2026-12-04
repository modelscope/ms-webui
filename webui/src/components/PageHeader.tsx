// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import type { ModuleMeta } from '@/theme/modules';
import { Column } from './Column';

/** Page header. The action area is not a toolbar but floats to the top-right of the content area - the key to the 'non-linear' look: the primary action owns a corner instead of sharing the title baseline. Font sizes are one notch smaller (24/19): this skin builds hierarchy with thin borders and tight spacing, so a large title would fall apart above dense lists and curves. */
export function PageHeader({
  module: _module,
  title,
  desc,
  extra,
  back,
  titleExtra,
  wide,
  size = 'lg',
}: {
  /** Not used yet; kept for per-module header colors later. Pages without a module (settings) may omit it */
  module?: ModuleMeta;
  /* Detail pages may pass a ReactNode (title with inline rename pencil and click behavior); list pages still pass plain text */
  title: string | ReactNode;
  desc?: ReactNode;
  extra?: ReactNode;
  back?: ReactNode;
  /** Content attached to the title line, e.g. a status tag */
  titleExtra?: ReactNode;
  /** Detail pages use a wide column aligned with the left edge of the charts/logs below */
  wide?: boolean;
  size?: 'lg' | 'md';
}) {
  return (
    <>
      {extra && (
        /* sticky + pointer-events-none: pinned to the window's top-right corner, out of the title's layout flow, while letting mouse events through to the content below - only the buttons are clickable */
        <div className="pointer-events-none sticky top-0 z-3 flex justify-end gap-2 px-5 pt-3.5">
          <div className="pointer-events-auto flex items-center gap-2">{extra}</div>
        </div>
      )}

      <Column wide={wide} className={extra ? 'pt-4 pb-5' : 'pt-9 pb-5'}>
        {back}
        <div className="flex flex-wrap items-center gap-3">
          <h1
            className={
              size === 'lg'
                ? 'text-foreground min-w-0 text-2xl leading-8 font-semibold tracking-[-0.02em]'
                : 'text-foreground min-w-0 text-[19px] leading-7 font-semibold tracking-[-0.01em]'
            }
          >
            {title}
          </h1>
          {titleExtra}
        </div>
        {desc && <div className="text-muted-foreground mt-1.5 text-[13.5px] leading-5">{desc}</div>}
      </Column>
    </>
  );
}
