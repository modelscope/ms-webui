// Copyright (c) ModelScope Contributors. All rights reserved.

import { useState } from 'react';
import { ChevronRight, Wrench } from 'lucide-react';
import { cn } from 'cn';
import { useT } from '@/i18n';
import type { ToolCall } from '@/api/models';

/** Message attachment blocks shared by ChatPage and the assistant panels (AiChatPanel): reasoning fold card, tool call/result fold card. Extracted so all chats in the product look the same (see the AiChatPanel header). */

/** Reasoning fold block: collapsed by default, click the title row to toggle. While streaming (body not yet started) the title shows a thinking state and can still be expanded; a character count hints at the length without expanding. */
export function ThinkingBlock({ text, active }: { text: string; active?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="border-border/60 bg-muted/40 mb-1.5 overflow-hidden rounded-lg border">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs transition-colors"
      >
        <ChevronRight size={12} className={cn('flex-none transition-transform', open && 'rotate-90')} />
        <span className="flex-none">{active ? t('chat.thinkingActive') : t('chat.thinkingDone')}</span>
        {!active && (
          <span className="text-muted-foreground/60 truncate text-[11px]">{t('chat.chars', { n: text.length })}</span>
        )}
      </button>
      {open && (
        <div className="text-muted-foreground border-border/60 max-h-64 overflow-auto border-t px-3 py-2 text-[13px] leading-5 whitespace-pre-wrap">
          {text}
          {active && <span className="animate-pulse">▍</span>}
        </div>
      )}
    </div>
  );
}

/** Tool call / tool result fold block: same interaction as ThinkingBlock (collapsed by default, click the title to expand); the collapsed title shows a character count. Monospace font - the content is argument JSON or command output, not natural language. */
export function ToolFold({ label, text }: { label: string; text: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="border-border/60 bg-muted/40 mb-1.5 overflow-hidden rounded-lg border">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs transition-colors"
      >
        <Wrench size={12} className="flex-none" />
        <span className="flex-none">{label}</span>
        {!open && (
          <span className="text-muted-foreground/60 truncate text-[11px]">{t('chat.chars', { n: text.length })}</span>
        )}
      </button>
      {open && (
        <div className="text-muted-foreground border-border/60 max-h-64 overflow-auto border-t px-3 py-2 font-mono text-[12px] leading-5 whitespace-pre-wrap break-all">
          {text}
        </div>
      )}
    </div>
  );
}

/** Formats tool call arguments as readable multi-line JSON (invalid JSON is shown as-is) */
export function fmtCallArgs(c: ToolCall): string {
  try {
    return JSON.stringify(JSON.parse(c.arguments), null, 2);
  } catch {
    return c.arguments;
  }
}
