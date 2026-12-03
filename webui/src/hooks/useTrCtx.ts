import { useEffect, useMemo, useState } from 'react';
import { listModels, listMsModels } from '@/api/models';
import { translateHistoryMessages, type PanelTrCtx } from '@/api/translate';
import { useSettings } from '@/settings/SettingsContext';
import { useT } from '@/i18n';

/*
 * 数据面翻译上下文（useTrCtx）：研究页/脚本页没有模型选择器，取全局 AI
 * 模型记忆（MS 默认模型带会话 token，与 PageAssistant 同口径）；清单不可达
 * 时返回 null，调用方保持原文。之前逐页复制的 trModel/msModelIds 逻辑收拢
 * 到这里（详情页/列表页/脚本列表共用同一模型选择与缓存通道）。
 */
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
          msToken ? listMsModels().catch(() => null) : Promise.resolve(null),
        ]);
        setMsModelIds(new Set((ms?.models ?? []).map((m) => m.model)));
        setTrModel(settings.aiModel || ms?.default || configs[0]?.id || '');
      } catch {
        /* 模型清单不可达：无翻译面，显示原文 */
      }
    })();
  }, [msToken, settings.aiModel]);
  return useMemo<PanelTrCtx | null>(() => {
    if (!trModel) return null;
    return { locale, model: trModel, apiKey: msModelIds.has(trModel) && msToken ? msToken : undefined };
  }, [locale, trModel, msModelIds, msToken]);
}

/**
 * 批量文本翻译 pass（useTrMap）：原文去重集送翻（协议内部分批、同语言跳过、
 * 缓存全站共享），返回 原文->译文 Map——未翻/失败/同语言的原文不在 map 里，
 * 调用方用 map.get(原文) ?? 原文 回落。texts 引用变化不重跑，内容变化才重跑。
 */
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
