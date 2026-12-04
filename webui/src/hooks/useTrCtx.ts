// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useState } from 'react';
import { listModels, listMsModels } from '@/api/models';
import { translateHistoryMessages, type PanelTrCtx } from '@/api/translate';
import { useSettings } from '@/settings/SettingsContext';
import { useT } from '@/i18n';

/* Data-plane translation context (useTrCtx): the research and script pages have no model selector and use the global AI model memory (the MS default model with session token, same as PageAssistant); returns null when the list is unreachable and callers keep the original text. Consolidates the per-page trModel/msModelIds logic (detail/list/script-list pages share the same model choice and cache channel). */
export function useTrCtx(): PanelTrCtx | null {
  const { locale } = useT();
  const { settings } = useSettings();
  const msToken = settings.msToken;
  const [trModel, setTrModel] = useState('');
  const [msModelIds, setMsModelIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    void (async () => {
      try {
        const [configs, ms] = await Promise.all([
          listModels(),
          msToken ? listMsModels({ apiKey: msToken }).catch(() => null) : Promise.resolve(null),
        ]);
        setMsModelIds(new Set((ms?.models ?? []).map((m) => m.model)));
        setTrModel(settings.aiModel || ms?.default || configs[0]?.id || '');
      } catch {
        /* Model list unreachable: no translation context, show raw text */
      }
    })();
  }, [msToken, settings.aiModel]);
  return useMemo<PanelTrCtx | null>(() => {
    if (!trModel) return null;
    return { locale, model: trModel, apiKey: msModelIds.has(trModel) && msToken ? msToken : undefined };
  }, [locale, trModel, msModelIds, msToken]);
}

/** Batch text translation pass (useTrMap): sends the deduplicated source set for translation (batched inside the protocol, same-language skipped, cache shared site-wide) and returns a source->translation Map — untranslated/failed/same-language sources are absent, so callers fall back with map.get(src) ?? src. Reruns on content change, not on reference change. */
export function useTrMap(texts: string[], trCtx: PanelTrCtx | null): Map<string, string> {
  const [map, setMap] = useState<Map<string, string>>(new Map());
  const key = [...new Set(texts)].join('\u0000');
  useEffect(() => {
    const unique = [...new Set(texts)];
    if (!trCtx?.model || !unique.length) return;
    let alive = true;
    void translateHistoryMessages({
      locale: trCtx.locale,
      model: trCtx.model,
      apiKey: trCtx.apiKey,
      msgs: unique.map((content) => ({ role: 'assistant' as const, content })),
    }).then((out) => {
      if (!alive) return;
      const m = new Map<string, string>();
      unique.forEach((l, i) => {
        const tr = out[i]?.content;
        if (tr && tr !== l) m.set(l, tr);
      });
      setMap(m);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, trCtx?.locale, trCtx?.model, trCtx?.apiKey]);
  return map;
}
