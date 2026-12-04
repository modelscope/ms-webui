// Copyright (c) ModelScope Contributors. All rights reserved.

/** Data source for the sidebar 'Recent' section: records across modules the operations the user actually performed (starting a new chat, launching a new deployment, ...), keeping at most MAX entries. Not a backend API because this is 'what this person recently did on this browser', a different source from the server task tables (/api/deploy etc.): those are the complete list of facts, this is only a navigation shortcut. Persisted in localStorage, survives reload. */

import { useSyncExternalStore } from 'react';

export interface RecentItem {
  /** Dedup key: repeated operations on the same object only bubble up, without taking a new slot */
  id: string;
  /** Short label shown in the sidebar */
  label: string;
  /** Route to jump to on click */
  path: string;
  /** Time of the latest operation (ms timestamp) */
  at: number;
}

const KEY = 'trainbench-recent';
const MAX = 5;

function load(): RecentItem[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as RecentItem[]) : [];
    if (!Array.isArray(parsed)) return [];
    /* Legacy cleanup: chat entries persisted before chat navigation switched to ?conv= are dead links (path is bare /chat, so a click carries no target), and their message bodies were never persisted in the old version and cannot be recovered. Drop them rather than leave a no-op entry in the sidebar. */
    const alive = parsed.filter((i) => !(i.id.startsWith('chat:') && !i.path.includes('?conv=')));
    if (alive.length !== parsed.length) {
      try {
        localStorage.setItem(KEY, JSON.stringify(alive.slice(0, MAX)));
      } catch {
        /* Failing to write the sanitized result back only affects the next start; the in-memory state is already clean */
      }
    }
    return alive.slice(0, MAX);
  } catch {
    /* Start from scratch on corrupted storage (hand-edited or old format); not worth interrupting with an error */
    return [];
  }
}

let items: RecentItem[] = load();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

/** Record an operation: inserted at the top, same id bubbles up and refreshes, the oldest is dropped beyond the limit */
export function pushRecent(item: Omit<RecentItem, 'at'>) {
  items = [{ ...item, at: Date.now() }, ...items.filter((i) => i.id !== item.id)].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* Write failure (e.g. privacy mode) only affects persistence, not this session */
  }
  emit();
}

/** Remove an entry (called when the object is deleted, so the sidebar keeps no dead link to it) */
export function removeRecent(id: string) {
  items = items.filter((i) => i.id !== id);
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* Same as above: write failure only affects persistence */
  }
  emit();
}

/** Rename an entry's display name in place (keeps the sidebar shortcut in sync on rename, so the snapshot does not keep the old name) */
export function renameRecent(id: string, label: string) {
  items = items.map((i) => (i.id === id ? { ...i, label } : i));
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* Write failure only affects persistence */
  }
  emit();
}

/** Subscription entry consumed by the sidebar; action initiators call pushRecent directly instead of a hook */
export function useRecent(): RecentItem[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
  );
}
