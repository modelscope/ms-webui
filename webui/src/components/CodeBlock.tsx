// Copyright (c) ModelScope Contributors. All rights reserved.

import { CopyButton } from './CopyText';

/** Copyable code block. Replaces the hand-rolled antd `<pre>` + Typography.Text copyable combo. The copy button floats in the top-right corner rather than sitting next to the title: the block can be wide and scroll horizontally, and a button inside the content would scroll out of view, so it is pinned to the container. */
export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="relative">
      {/* pr-9 leaves room for the top-right copy button so long lines don't slide under it. whitespace-pre rather than pre-wrap: wrapped command examples can't be copy-pasted directly, horizontal scrolling is preferable. */}
      <pre className="bg-muted/60 text-foreground overflow-x-auto rounded-md px-3.5 py-3 pr-9 font-mono text-[12.5px] leading-5 whitespace-pre">
        {code}
      </pre>
      <span className="absolute top-2.5 right-2.5">
        <CopyButton text={code} label={label} />
      </span>
    </div>
  );
}

/** Single-line path / address. Looks like CodeBlock but is one line: truncates instead of scrolling when too long, and the copy button sits at the end of the line rather than floating in a corner. A separate component rather than a oneLine switch on CodeBlock: their overflow handling is opposite (truncate vs scroll). */
export function CodeLine({ text, label }: { text: string; label?: string }) {
  return (
    <div className="bg-muted/60 text-foreground flex items-center gap-2.5 rounded-md px-3.5 py-2.5 font-mono text-[12.5px]">
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <CopyButton text={text} label={label} />
    </div>
  );
}
