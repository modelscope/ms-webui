// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';

/** Shape of a searchable option: value is what lands on the command line; label/hint are display-only */
export interface SearchOption {
  value: string;
  label?: string;
  hint?: string;
}

function matches(option: SearchOption, q: string): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  return (
    option.value.toLowerCase().includes(query) ||
    (option.label ?? '').toLowerCase().includes(query) ||
    (option.hint ?? '').toLowerCase().includes(query)
  );
}

/** Filtered options (truncated to the first 50 when the keyword is empty, to avoid rendering hundreds of DOM nodes at once) */
function filterOptions(
  options: SearchOption[],
  q: string,
  mode: 'substring' | 'prefix' = 'substring',
): SearchOption[] {
  const query = q.trim().toLowerCase();
  const hit = options.filter((o) =>
    /* prefix: match options by value prefix (short vocabularies; typing t no longer hits dataset); substring: substring containment (typing jev hits open_jev_* mid-string; site-wide default) */
    mode === 'prefix' ? o.value.toLowerCase().startsWith(query) : matches(o, q),
  );
  return query ? hit : hit.slice(0, 50);
}

/** Searchable dropdown + free-input single-value selector. Options come from lists like /api/catalog; any typed value (local path, hub id outside the list) is kept as is - the dropdown is a shortcut, not a whitelist. Blur closes the dropdown without clearing the input. */
export function SearchSelect({
  value,
  onChange,
  options,
  placeholder,
  allowCustom = true,
  display,
  onEditingChange,
  searchOnly = false,
}: {
  value: string;
  onChange: (v: string) => void;
  options: SearchOption[];
  placeholder?: string;
  /** false = only option values allowed (e.g. a two-choice engine); the button is disabled when the input does not match */
  allowCustom?: boolean;
  /*
   * Caption rendered under the input (never inside it): when picking a local ckpt the
   * pages write the base model / path into `value`, so the input alone cannot tell two
   * checkpoints of one base model apart. The caption names the picked checkpoint; the
   * page clears it by dropping the prop once the user edits the value.
   * Not passed = no caption (existing behaviour unchanged).
   */
  display?: string;
  /** True while focused/typing, false after picking an option or on blur (the panel pauses remote probing on it). */
  onEditingChange?: (editing: boolean) => void;
  /** true = pure search mode: for huge option lists (thousands of hub models) showing the top 50 on empty input is just noise - no dropdown on focus, closes on clear, results appear only after typing. */
  searchOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  /* The popover goes through a Portal (fixed): any overflow-hidden ancestor (e.g. the create page's Panel card) would clip an absolute popover, only a Portal is really visible. Coordinates come from the input's viewport rect and are recomputed on scroll/resize. */
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  /* Manually edited fields give up the override text (once the user changes the base name, stop showing the old ckpt name for them) */
  const [edited, setEdited] = useState(false);
  const shown = !edited && display ? display : value;

  const { t } = useT();
  const filtered = useMemo(() => filterOptions(options, value), [options, value]);
  const exact = options.some((o) => o.value === value);

  /* Close only on outside clicks: onBlur fires before the option's click, so use mousedown to get ahead. After the Portal the popover is outside rootRef, so option clicks must also be exempt via panelRef. */
  const closeOnOutside = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
  };

  const openMenu = () => {
    /* Pure search mode: empty input has no 'results' to show, so focus does not open (onChange opens after typing) */
    if (searchOnly && !value.trim()) return;
    setRect(inputRef.current?.getBoundingClientRect() ?? null);
    setOpen(true);
    document.addEventListener('mousedown', closeOnOutside);
  };

  /* The popover is out of the scroll flow: recompute coordinates on any scroll (capture catches inner scroll containers) and on window resize */
  useEffect(() => {
    if (!open) return;
    const sync = () => setRect(inputRef.current?.getBoundingClientRect() ?? null);
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <Input
        ref={inputRef}
        value={shown}
        placeholder={placeholder}
        onFocus={() => {
          openMenu();
          onEditingChange?.(true);
        }}
        onBlur={() => {
          onEditingChange?.(false);
          document.removeEventListener('mousedown', closeOnOutside);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          /* Enter during IME composition selects a candidate, not an option (same check as the custom branch in this file) */
          if (e.key === 'Enter' && !allowCustom && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const hit = filtered[0];
            if (hit) onChange(hit.value);
            setOpen(false);
          }
        }}
        onChange={(e) => {
          setEdited(true);
          onChange(e.target.value);
          onEditingChange?.(true);
          setOpen(true);
        }}
        className="h-8 text-[13px]"
      />
      {/* In searchOnly mode, collapse when the input is cleared (the open state stays, so typing again restores the search results) */}
      {open && filtered.length > 0 && rect && (!searchOnly || !!value.trim()) && createPortal(
        <div
          ref={panelRef}
          className="bg-popover border-border fixed z-50 max-h-64 overflow-auto rounded-md border shadow-md"
          style={{ top: rect.bottom + 4, left: rect.left, width: rect.width }}
        >
          {filtered.map((o) => (
            <button
              key={o.value}
              type="button"
              className="hover:bg-secondary/60 flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-[13px]"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(o.value);
                onEditingChange?.(false);
                setOpen(false);
              }}
            >
              <span className="text-foreground truncate">{o.label ?? o.value}</span>
              {o.hint && <span className="text-muted-foreground flex-none text-[11px]">{o.hint}</span>}
            </button>
          ))}
          {!allowCustom && !exact && (
            <div className="text-muted-foreground border-border/60 border-t px-3 py-1.5 text-[12px]">
              {t('select.pick')}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Tag-style multi-value input (list params like training datasets): selected values render as chips, the input filters options live, Enter / clicking an option appends; any free value is accepted (local path, `id#N` sampling syntax). The x on a chip removes it. */
export function TagInput({
  values,
  onChange,
  options,
  placeholder,
  emptyHint,
  allowCustom = true,
  filterMode = 'substring',
}: {
  values: string[];
  onChange: (v: string[]) => void;
  options: SearchOption[];
  placeholder?: string;
  /** One-line note shown on focus when the option list is empty. When options come from an external registry (e.g. the plugin page), an empty list makes the whole dropdown disappear - the user would not know this was selectable, so say it explicitly. */
  emptyHint?: string;
  /** Whether free values outside the options are allowed (default true; script/training params rely on it). Off = pure dropdown - the input only filters options, Enter picks the first filtered one, a miss does not count. */
  allowCustom?: boolean;
  /** Option matching: substring=substring containment (default); prefix=value prefix, for short vocabularies like kind */
  filterMode?: 'substring' | 'prefix';
}) {
  const { t } = useT();
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  /* Portal popover coordinate base and exemption set are the same as SearchSelect: align to the input row, recompute on scroll/resize, outside-click detection includes panelRef */
  const rowRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const filtered = useMemo(
    () => filterOptions(options, draft, filterMode).filter((o) => !values.includes(o.value)),
    [options, draft, values, filterMode],
  );

  const add = (v: string) => {
    const t = v.trim();
    if (t && !values.includes(t)) onChange([...values, t]);
    setDraft('');
  };

  const closeOnOutside = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const sync = () => setRect(rowRef.current?.getBoundingClientRect() ?? null);
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="border-border focus-within:border-ring/40 min-h-8 rounded-md border p-1">
      {values.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1">
          {values.map((v) => (
            <span
              key={v}
              className="bg-secondary text-foreground inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[12px]"
            >
              {/* Chips show the label when the candidate has one (e.g. plugins show the registered name); free values show the raw text */}
              <span className="truncate">
                {options.find((o) => o.value === v)?.label ?? v}
              </span>
              <button
                type="button"
                aria-label={t('select.removeTag', { value: v })}
                className="text-muted-foreground hover:text-foreground flex-none cursor-pointer"
                onClick={() => onChange(values.filter((x) => x !== v))}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div ref={rowRef} className="relative">
        <input
          value={draft}
          placeholder={values.length ? t(allowCustom ? 'select.continue' : 'select.pick') : placeholder}
          className="text-foreground placeholder:text-muted-foreground h-7 w-full bg-transparent px-1 text-[13px] outline-none"
          onFocus={() => {
            setRect(rowRef.current?.getBoundingClientRect() ?? null);
            setOpen(true);
            document.addEventListener('mousedown', closeOnOutside);
          }}
          onBlur={() => document.removeEventListener('mousedown', closeOnOutside)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              /* Free values go into chips verbatim; select-only mode follows SearchSelect in this file: pick the first filtered one, a miss does not count */
              if (allowCustom) add(draft);
              else if (filtered[0]) add(filtered[0].value);
            } else if (e.key === 'Backspace' && !draft && values.length) {
              onChange(values.slice(0, -1));
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            setOpen(true);
          }}
        />
        {open && (filtered.length > 0 || emptyHint) && rect && createPortal(
          filtered.length > 0 ? (
            <div
              ref={panelRef}
              className="bg-popover border-border fixed z-50 max-h-56 overflow-auto rounded-md border shadow-md"
              style={{ top: rect.bottom + 2, left: rect.left, width: rect.width }}
            >
              {filtered.slice(0, 50).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className="hover:bg-secondary/60 flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-[13px]"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(o.value)}
                >
                  <span className="text-foreground truncate">{o.label ?? o.value}</span>
                  {o.hint && <span className="text-muted-foreground flex-none text-[11px]">{o.hint}</span>}
                </button>
              ))}
            </div>
          ) : (
            /* Empty lists still need feedback: a non-clickable line telling the user where options come from and that manual input works */
            <div
              ref={panelRef}
              className="text-muted-foreground border-border bg-popover fixed z-50 rounded-md border px-3 py-1.5 text-[12px] shadow-md"
              style={{ top: rect.bottom + 2, left: rect.left, width: rect.width }}
            >
              {emptyHint}
            </div>
          ),
          document.body,
        )}
      </div>
    </div>
  );
}
