// Copyright (c) ModelScope Contributors. All rights reserved.

/** Chat session metadata registry: one {id, title, updatedAt} per chat. Same pattern as store/recent.ts (localStorage + useSyncExternalStore). Message bodies are persisted by ChatPage itself (trainbench-turns); this only records which chats exist and their titles, for the sidebar chat list and sidebar 'Recent' links. */

import { useSyncExternalStore } from 'react';

export interface ChatMeta {
  /** Chat id; also the key of the message (turns) bucket */
  id: string;
  /** List title: truncated first message of the chat */
  title: string;
  /** Time of the latest message (ms timestamp) */
  updatedAt: number;
  /** Owning page (ModuleKey). Chats created by a page assistant (PageAssistant) carry it and are listed only in that page's assistant panel, not in ChatPage. Default = home chat; neither side shows the other's chats. */
  page?: string;
}

const KEY = 'trainbench-chats';
/** One-time migration for the rename to TrainBench: the old key is read once and written back under the new key, so the chat list survives the rename */
const LEGACY_KEY = 'swift-webui-chats';

function load(): ChatMeta[] {
  try {
    let raw = localStorage.getItem(KEY);
    if (raw === null) {
      raw = localStorage.getItem(LEGACY_KEY);
      if (raw !== null) localStorage.setItem(KEY, raw);
    }
    const parsed = raw ? (JSON.parse(raw) as ChatMeta[]) : [];
    if (!Array.isArray(parsed)) return [];
    /* Legacy cleanup: an older pushChat inserted two records with the same id when creating a chat (rendered as paired entries, removed together). Dedupe by id, keeping the one with the latest updatedAt. */
    const byId = new Map<string, ChatMeta>();
    for (const c of parsed) {
      const seen = byId.get(c.id);
      if (!seen || seen.updatedAt < c.updatedAt) byId.set(c.id, c);
    }
    return [...byId.values()];
  } catch {
    /* Start from scratch on corrupted storage (hand-edited or old format); not worth interrupting with an error */
    return [];
  }
}

let items: ChatMeta[] = load();
const listeners = new Set<() => void>();

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* Write failure only affects persistence, not this session */
  }
  /* Server mirror: any session write (including delete) triggers a debounced push */
}

/** Register/refresh a chat: an existing one only bubbles up with an updated time, and the title stays the first message. page is written only on creation; resuming or bubbling never changes ownership (a home chat resumed by an assistant is still home). */
export function pushChat(id: string, title: string, page?: string) {
  const prev = items.find((c) => c.id === id);
  items = [
    { ...(prev ?? { id, title, ...(page ? { page } : {}) }), updatedAt: Date.now() },
    ...items.filter((c) => c.id !== id),
  ];
  persist();
  listeners.forEach((l) => l());
}

/** Delete a chat (the caller is responsible for clearing its messages and the matching 'Recent' entry) */
export function deleteChat(id: string) {
  items = items.filter((c) => c.id !== id);
  persist();
  listeners.forEach((l) => l());
}

/** Subscription entry for the sidebar chat list; initiators call pushChat directly instead of a hook */
export function useChats(): ChatMeta[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
  );
}
