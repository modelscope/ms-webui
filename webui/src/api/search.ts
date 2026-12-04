// Copyright (c) ModelScope Contributors. All rights reserved.

/** Backend client for web search (Tavily). Same pattern as model config: the key lives in ~/.trainbench/search.json on the running machine (vite middleware relays calls) and the frontend only ever sees a mask: the browser should not hold the key and often cannot reach api.tavily.com directly. Without a key the server uses Tavily's keyless free channel. */

import { apiBase } from './base';
import { tStatic } from '../i18n/static';

/** One search result. content is Tavily's cleaned summary, suitable for direct context injection */
export interface SearchHit {
  title: string;
  url: string;
  content: string;
}

/** Config state: tavilyKey is a mask (configured) or an empty string (keyless channel) */
export interface SearchConfig {
  tavilyKey: string;
}

export async function getSearchConfig(): Promise<SearchConfig> {
  const res = await fetch(apiBase() + '/api/search-config');
  if (!res.ok) throw new Error(tStatic('api.readSearchConfigFailed', { status: res.status }));
  return (await res.json()) as SearchConfig;
}

/** Save the key. Empty string = keep the stored value (same convention as model config) */
export async function saveSearchKey(key: string): Promise<void> {
  const res = await fetch(apiBase() + '/api/search-config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tavilyKey: key }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? tStatic('api.saveFailed'));
}

/** Clear the key and fall back to the keyless channel */
export async function clearSearchKey(): Promise<void> {
  const res = await fetch(apiBase() + '/api/search-config', { method: 'DELETE' });
  if (!res.ok) throw new Error(tStatic('api.clearFailed', { status: res.status }));
}

/** One search round: query in the user's own words, top 5 results (fixed by the server), possibly [] */
export async function webSearch(query: string): Promise<SearchHit[]> {
  const res = await fetch(apiBase() + '/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) {
    const text = await res.json().catch(() => null);
    throw new Error(text?.error ?? tStatic('api.searchFailed', { status: res.status }));
  }
  const data = (await res.json()) as { results: SearchHit[] };
  return data.results;
}
