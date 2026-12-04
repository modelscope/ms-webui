// Copyright (c) ModelScope Contributors. All rights reserved.

import type { ReactNode } from 'react';
import { CircleHelp } from 'lucide-react';
import { cn } from 'cn';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Form control layer. Replaces antd Form / Form.Item / InputNumber / Radio.Group / Checkbox.Group. No form library (react-hook-form + zod): this project has no validation at all - Form.Item is only used as a label + control layout shell with per-page useState. So this only unifies the label + description + control layout and wraps the verbose Radix controls into one-line usable forms. */

/** One field: label on top, control below, description on the question mark after the label */
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  /** Hover description. State the why and the cost; do not repeat the label */
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    /* Not a <label> wrapper: Chromium forwards hover to the first implicitly associated control, so hovering anywhere in a field containing a segmented control highlighted its first item, and clicking the label text would activate (and mis-set) the first control. Implicit association is dropped in favor of a plain container. */
    <div className={cn('block min-w-0', className)}>
      <span className="mb-1.5 flex items-center gap-1.5">
        <span className="text-foreground text-[13px] font-medium">{label}</span>
        {hint && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-muted-foreground/70 hover:text-foreground inline-flex cursor-help">
                <CircleHelp size={12.5} />
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-[280px]">{hint}</TooltipContent>
          </Tooltip>
        )}
      </span>
      {children}
    </div>
  );
}

/** Several fields side by side; wraps when narrow, no breakpoints */
export function FieldRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-4 [&>*]:min-w-40 [&>*]:flex-1">{children}</div>;
}

/** Vertical spacing between fields; all fields in a section share the same rhythm */
export function FieldStack({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3.5">{children}</div>;
}

/** Number input. Replaces antd InputNumber. Uses native type=number (arrows, wheel, arrow keys and step alignment come for free). Controlled only (value + onChange); defaultValue is unsupported because a '' fallback makes React treat it as controlled and ignore defaultValue silently. Clearing the input yields undefined rather than 0 - 'unset' and '0' are different for CLI args. Negative input is rejected by default (no current caller has a legal negative value); use allowNegative to permit it. */
export function NumberInput({
  value,
  onChange,
  className,
  allowNegative = false,
  ...rest
}: Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange' | 'type' | 'defaultValue'> & {
  value?: number;
  onChange?: (v: number | undefined) => void;
  allowNegative?: boolean;
}) {
  return (
    <Input
      type="number"
      /* tabular: with non-fixed-width digits the content would jitter horizontally on every digit change */
      className={cn('tabular', className)}
      value={value ?? ''}
      onChange={(e) => {
        /* valueAsNumber rather than parseFloat(e.target.value): it yields NaN when cleared, distinguishable from 0, and avoids handling '0x' and the like */
        const n = e.currentTarget.valueAsNumber;
        if (!Number.isNaN(n) && n < 0 && !allowNegative) {
          /* Revert the input rather than clamp to 0: 'entered a negative' and 'entered 0' are different things */
          e.currentTarget.value = value === undefined ? '' : String(value);
          return;
        }
        onChange?.(Number.isNaN(n) ? undefined : n);
      }}
      {...rest}
    />
  );
}

export interface Option {
  value: string;
  label: ReactNode;
}

/** Select. Replaces antd Select. No showSearch: Radix Select has built-in type-ahead, and the longest option list is 5 models. If options ever need searching, switch to Command + Popover, a change confined to this function. */
export function SelectInput({
  value,
  onChange,
  options,
  placeholder,
  className,
  disabled,
}: {
  value?: string;
  onChange?: (v: string) => void;
  options: Option[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className={cn('w-full', className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Segmented control. Replaces antd Radio.Group optionType='button' and Segmented. The `if (v)` guard is required: Radix single ToggleGroup allows clicking again to deselect and returns an empty string, which is invalid for single-select and would drop a parameter from the preview command. */
export function SegmentedControl({
  value,
  onChange,
  options,
  size = 'sm',
  block,
  disabled,
}: {
  value: string;
  onChange?: (v: string) => void;
  options: Option[];
  size?: 'sm' | 'default';
  /** Full-width with equal segments; use when it is a region's tabs rather than a field value */
  block?: boolean;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size={size}
      value={value}
      disabled={disabled}
      className={cn(block && 'w-full')}
      onValueChange={(v) => {
        if (v) onChange?.(v);
      }}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className={cn('text-[13px]', block && 'flex-1')}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Multi-select group. Replaces antd Checkbox.Group and small multi-select dropdowns. max expresses a hard layout limit (e.g. at most 3 side-by-side columns on the chat page): once reached, unchecked items are disabled rather than unresponsive, which would look like a frozen UI. */
export function CheckboxGroup({
  value,
  onChange,
  options,
  max,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  options: Option[];
  max?: number;
}) {
  const atMax = max !== undefined && value.length >= max;
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2.5">
      {options.map((o) => {
        const checked = value.includes(o.value);
        const locked = !checked && atMax;
        return (
        <label
          key={o.value}
          className={cn(
            'text-foreground flex items-center gap-2 text-[13px]',
            locked ? 'text-muted-foreground/60 cursor-not-allowed' : 'cursor-pointer',
          )}
        >
          <Checkbox
            checked={checked}
            disabled={locked}
            onCheckedChange={(on) =>
              /* Keep the options order rather than click order: this array is joined into the command line, and a reordering list would make the preview shift on every click */
              onChange(
                on === true
                  ? options.filter((x) => x.value === o.value || value.includes(x.value)).map((x) => x.value)
                  : value.filter((v) => v !== o.value),
              )
            }
          />
          {o.label}
        </label>
        );
      })}
    </div>
  );
}
