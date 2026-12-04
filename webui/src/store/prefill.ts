// Copyright (c) ModelScope Contributors. All rights reserved.

/** Cross-page prefill: one-shot parameter channel between AI creation tools (create_train etc. in home chat) and the target New page. Uses sessionStorage rather than route params: the payload is a whole set of form fields (arrays and KV), which would be ugly in a URL and hit its length limit; session-scoped storage also means a half-filled form is not revived on reload. Read clears: prefill must happen once, and a mid-way reload must not overwrite the edited form with old values. */

import { useEffect, useState } from 'react';
import type { ModuleKey } from '../theme/modules';
import { tStatic, type MessageKey } from '../i18n/static';

/** Modules that need the prefill channel (workflow has no tools this round, so it is not listed) */
export type PrefillModule = Extract<ModuleKey, 'train' | 'eval' | 'export' | 'deploy'>;

/** Chat context: when present, the target page opens its AI assistant and resumes that home chat */
export interface PrefillContext {
  /** User's original message that triggered the creation tool (raw material for restating the requirement) */
  userRequest: string;
  /** Id of the home chat that initiated the creation; the target page assistant loads that chat's turns bucket to resume */
  conv?: string;
  /** Model id that initiated the creation: turns are bucketed by chat and model, so resuming needs the matching bucket */
  model?: string;
}

export interface PrefillPayload {
  /** Form fields. Keys are agreed by each New page's prefill logic (aligned with page state names) */
  fields: Record<string, unknown>;
  context?: PrefillContext;
}

const keyOf = (module: PrefillModule) => `trainbench-prefill.${module}`;

/* Module-level payload cache: writePrefill writes it synchronously, and takePrefill hits it first. Needed because usePrefill's read-and-clear lives in a useState lazy initializer, and StrictMode double rendering runs the initializer twice keeping the second result. Without the cache the first read clears sessionStorage and the second gets null, losing the whole prefill. With the cache both calls get the same payload; later mounts (cache and storage both cleared) get null, so the one-shot semantics hold. writePrefill writes both sides, so the next payload is visible on the next mount. */
const prefillCache = new Map<PrefillModule, PrefillPayload>();

/** Write a prefill (called from the AI tool side); an old payload for the same module is overwritten */
export function writePrefill(module: PrefillModule, payload: PrefillPayload): void {
  prefillCache.set(module, payload);
  try {
    sessionStorage.setItem(keyOf(module), JSON.stringify(payload));
  } catch {
    /* Write failure (e.g. storage disabled): the in-memory cache remains, so navigation within this page still gets the prefill */
  }
}

/** Read and clear the prefill (called once when the target page mounts); returns null when there is no payload */
export function takePrefill(module: PrefillModule): PrefillPayload | null {
  if (prefillCache.has(module)) {
    const cached = prefillCache.get(module) ?? null;
    prefillCache.delete(module);
    return cached;
  }
  try {
    const raw = sessionStorage.getItem(keyOf(module));
    if (!raw) return null;
    sessionStorage.removeItem(keyOf(module));
    const parsed = JSON.parse(raw) as PrefillPayload;
    return parsed && typeof parsed === 'object' && parsed.fields && typeof parsed.fields === 'object'
      ? parsed
      : null;
  } catch {
    /* Corrupted payload (hand-edited): treat as no prefill */
    return null;
  }
}

/** Prefill entry for New pages: takes the payload once on mount (read clears) and returns it to the page for field mapping. Missing fields are silently ignored by each page; there is no validation here, since that belongs to the page's form semantics. Post-mount cleanup: the cache-hit path leaves sessionStorage alone (reserved for the second of two calls), so in production, where there is only one call, the copy is collected by this effect; otherwise the next mount would revive the consumed prefill from storage. removeItem is idempotent, so a double run is harmless. */
export function usePrefill(module: PrefillModule): PrefillPayload | null {
  const [payload] = useState(() => takePrefill(module));
  useEffect(() => {
    try {
      sessionStorage.removeItem(keyOf(module));
    } catch {
      /* Storage disabled: the in-memory cache already covers this page session */
    }
  }, [module]);
  return payload;
}

/** Assistant opener built from the prefill: requirement restatement + overview of the filled params. The overview uses raw field keys (same names as CLI flags / form keys) with no per-module translation; the surrounding copy follows the UI language via tStatic. */
export function prefillIntro(module: PrefillModule, payload: PrefillPayload): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(payload.fields)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length) lines.push(`- ${k}: ${v.join(' ')}`);
    } else if (typeof v === 'object') {
      for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) {
        if (iv === undefined || iv === null || iv === '') continue;
        lines.push(`- ${k}.${ik}: ${Array.isArray(iv) ? iv.join(' ') : String(iv)}`);
      }
    } else {
      lines.push(`- ${k}: ${String(v)}`);
    }
  }
  const navKey: Record<PrefillModule, MessageKey> = { train: 'nav.train', eval: 'nav.eval', export: 'nav.export', deploy: 'nav.deploy' };
  return [
    tStatic('prefill.introRequest', { req: payload.context?.userRequest ?? '' }),
    '',
    tStatic('prefill.introFilled'),
    ...(lines.length ? lines : [tStatic('prefill.introEmpty')]),
    '',
    tStatic('prefill.introAdjust', { module: tStatic(navKey[module]) }),
    tStatic('prefill.introSubmit'),
  ].join('\n');
}
