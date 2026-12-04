// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useId, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';
import { useSettings } from '@/settings/SettingsContext';
import { PALETTE_IDS, PALETTES, normalizeHex, type ColorMode, type ColorScheme } from '@/theme/palettes';

/** Current effective mode: theme decides directly, system queries the OS preference live. */
function activeColorMode(theme: 'light' | 'dark' | 'system'): ColorMode {
  return theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    ? 'dark'
    : 'light';
}

/** Both modes share one editor; editing does not change the current effective mode. */
export function ColorSchemeEditor({ mode }: { mode: ColorMode }) {
  const { settings, update, loaded } = useSettings();
  const { t } = useT();
  const scheme = settings.colorSchemes[mode];
  const preset = PALETTES[scheme.preset][mode];
  const title = t(mode === 'light' ? 'settings.lightColors' : 'settings.darkColors');
  const patch = (change: Partial<ColorScheme>) => update('colorSchemes', (previous) => ({
    ...previous,
    [mode]: { ...previous[mode], ...change },
  }));

  return (
    /* relative must stay on this layer: the sr-only legend is absolute, and with an all-static ancestor chain it would position against the initial containing block (html), escaping main's overflow clipping and stretching the document by more than a screen (see the html overflow comment in index.css). */
    <fieldset disabled={!loaded} className="relative min-w-0 border-border/60 border-b px-0.5 py-3.5">
      <legend className="sr-only">{title}</legend>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-foreground text-[13.5px]">{title}</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => patch({ primary: null, background: null })}
        >
          <Undo2 /> {t('settings.restoreColorScheme')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('settings.colorPresets')}>
        {PALETTE_IDS.map((id) => {
          const colors = PALETTES[id][mode];
          /* The selected box marks only the group of the current effective mode: the other side's preset selection persists but is not highlighted, to avoid reading as a global selection */
          const selected = id === scheme.preset && activeColorMode(settings.theme) === mode;
          return (
            <Button
              key={id}
              type="button"
              variant="outline"
              size="sm"
              className={selected ? 'border-ring' : ''}
              aria-pressed={selected}
              onClick={() => {
                /* Presets pick a color family: light and dark land on the same family (each with its own light/dark shade), so toggling light/dark top-right stays within the family; choosing a preset restores that group's pristine preset form (custom colors cleared), while custom colors of both groups are still saved separately */
                update('colorSchemes', (previous) => ({
                  ...previous,
                  light: { ...previous.light, preset: id, primary: null, background: null },
                  dark: { ...previous.dark, preset: id, primary: null, background: null },
                }));
                /* Clicking across modes switches mode: if the other side is currently displayed, switch to it (clicking also exits system follow) */
                if (activeColorMode(settings.theme) !== mode) update('theme', mode);
              }}
            >
              {/* The two-tone flag follows the same order as the fields below: primary on the left half, background on the right */}
              <span
                aria-hidden="true"
                className="flex h-4 w-7 overflow-hidden rounded-sm border border-border"
              >
                <span className="w-1/2" style={{ backgroundColor: colors.primary }} />
                <span className="w-1/2" style={{ backgroundColor: colors.background }} />
              </span>
              {t(`settings.palette.${id}`)}
            </Button>
          );
        })}
      </div>
      <p className="text-muted-foreground mt-2 text-xs leading-[17px]">
        {t('settings.colorSchemeHint')}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {(['primary', 'background'] as const).map((field) => (
          <ColorField
            key={field}
            label={t(field === 'primary' ? 'settings.primaryColor' : 'settings.backgroundColor')}
            modeLabel={title}
            value={scheme[field] ?? preset[field]}
            revision={scheme}
            onChange={(value) => patch({ [field]: value })}
            onReset={() => patch({ [field]: null })}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** The HEX draft never enters global settings; submit, cancel and external restore each sync the effective value. */
function ColorField({ label, modeLabel, value, revision, onChange, onReset }: {
  label: string;
  modeLabel: string;
  value: string;
  revision: ColorScheme;
  onChange: (value: string) => void;
  onReset: () => void;
}) {
  const { t } = useT();
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const draftRef = useRef(value);
  const descriptionId = `${id}-error`;
  const fullLabel = `${modeLabel} · ${label}`;
  const syncDraft = (next: string) => {
    draftRef.current = next;
    setDraft(next);
    setInvalid(false);
  };

  useEffect(() => {
    draftRef.current = value;
    setDraft(value);
    setInvalid(false);
  }, [value, revision]);

  const commit = () => {
    const next = normalizeHex(draftRef.current);
    if (next === null) {
      setInvalid(true);
      return;
    }
    syncDraft(next);
    if (next !== value) onChange(next);
  };

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-foreground mb-1 block text-xs">{label}</label>
      <div className="flex items-center gap-1.5">
        <Input
          type="color"
          value={value}
          aria-label={t('settings.chooseColor', { label: fullLabel })}
          className="h-8 w-10 shrink-0 cursor-pointer p-0.5 dark:bg-card [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-sm [&::-webkit-color-swatch]:border-0 [&::-moz-color-swatch]:border-0"
          onChange={(e) => {
            const next = normalizeHex(e.target.value);
            if (next !== null) {
              syncDraft(next);
              if (next !== value) onChange(next);
            }
          }}
        />
        <Input
          id={id}
          type="text"
          value={draft}
          aria-label={t('settings.colorHex', { label: fullLabel })}
          aria-invalid={invalid}
          aria-describedby={invalid ? descriptionId : undefined}
          spellCheck={false}
          autoComplete="off"
          className="h-8 min-w-0 flex-1 font-mono text-xs"
          onChange={(e) => syncDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              syncDraft(value);
            }
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('settings.restoreColor', { label: fullLabel })}
          title={t('settings.restoreColor', { label: fullLabel })}
          onClick={onReset}
        >
          <Undo2 />
        </Button>
      </div>
      {invalid && (
        <p id={descriptionId} role="alert" className="text-state-failed mt-1 text-xs">
          {t('settings.invalidColor')}
        </p>
      )}
    </div>
  );
}
