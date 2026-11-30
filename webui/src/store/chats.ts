/**
 * 对话会话的元数据注册：每段对话一个 {id, title, updatedAt}。
 *
 * 与 store/recent.ts 同一套模式（localStorage + useSyncExternalStore）：
 * 消息本体由 ChatPage 自行持久化（trainbench-turns），这里只登记
 * 「有哪些对话、各自叫什么」，供左侧会话列表与侧栏「最近」跳转使用。
 */

import { useSyncExternalStore } from 'react';

export interface ChatMeta {
  /** 会话 id，同时是消息分桶（turns）的键 */
  id: string;
  /** 列表标题，取该会话第一句话的截断 */
  title: string;
  /** 最近一条消息的时间（ms 时间戳） */
  updatedAt: number;
  /**
   * 归属页面（ModuleKey）：页面助手（PageAssistant）新建的会话带此标记，
   * 只出现在本页助手面板的会话清单里，对话页（ChatPage）不列。缺省 =
   * 首页对话，两边互不展示对方的面。
   */
  page?: string;
}

const KEY = 'trainbench-chats';
/** 项目改名 TrainBench 的一次性迁移：旧键只读一次并写回新键，对话列表不因改名清零 */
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
    /*
     * 存量清洗：旧版 pushChat 在新建会话时插入了两条同 id 记录（列表渲染
     * 成对条目、删除时一起消失）。按 id 去重，同 id 保留 updatedAt 最新的一条。
     */
    const byId = new Map<string, ChatMeta>();
    for (const c of parsed) {
      const seen = byId.get(c.id);
      if (!seen || seen.updatedAt < c.updatedAt) byId.set(c.id, c);
    }
    return [...byId.values()];
  } catch {
    /* 存储损坏（手改过/旧格式）时从零开始，不值得报错打断 */
    return [];
  }
}

let items: ChatMeta[] = load();
const listeners = new Set<() => void>();

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* 写失败只影响持久化，不影响本次会话 */
  }
  /* 服务端镜像：任何会话面写（含删除）都触发防抖推送 */
}

/** 注册/刷新一段会话：已存在的只上浮并更新时间，标题保持首句。page 归属
 * 只在新建时写入——续聊/上浮不改变归属（首页会话被助手续聊仍是首页的）。 */
export function pushChat(id: string, title: string, page?: string) {
  const prev = items.find((c) => c.id === id);
  items = [
    { ...(prev ?? { id, title, ...(page ? { page } : {}) }), updatedAt: Date.now() },
    ...items.filter((c) => c.id !== id),
  ];
  persist();
  listeners.forEach((l) => l());
}

/** 删除一段会话（调用方负责同步清理消息与「最近」里的对应项） */
export function deleteChat(id: string) {
  items = items.filter((c) => c.id !== id);
  persist();
  listeners.forEach((l) => l());
}

/** 侧栏会话列表的订阅入口；发起方直接调 pushChat，不走 hook */
export function useChats(): ChatMeta[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
  );
}
