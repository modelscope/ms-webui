// Copyright (c) ModelScope Contributors. All rights reserved.

import type { MessageKey } from '@/i18n';

/** Module registry: the site-wide single source of truth for which feature modules exist and on which routes. Adding a module = adding an entry here + mounting the page in router/routes.tsx; sidebar navigation and breadcrumbs follow automatically, with no other files to change. There are no accent colors here: the site uses a single accent color instead of one per module (as unsloth does), so that color is --primary itself, defined in CSS variables, and need not be stored per module. */
export type ModuleKey = 'chat' | 'train' | 'eval' | 'export' | 'deploy' | 'workflow' | 'research' | 'scripts' | 'plugins';

export interface ModuleMeta {
  key: ModuleKey;
  /** Display name in the sidebar and title (i18n key, rendered by consumers via t()) */
  label: MessageKey;
  /** Route prefix, e.g. /train */
  path: string;
  /** One-line description shown in the page header (i18n key) */
  desc: MessageKey;
  /** Whether the module has a 'new from this template' page (route /xxx/new); default false. The shared-shell task list/detail menus hide the item based on it, to avoid landing on a fallback route and going nowhere */
  hasNew?: boolean;
  /** Sidebar entry wording, may differ from label (i18n key); falls back to label. chat's sidebar entry means 'start a new chat', while the page header title and brand tooltip keep the label 'Chat' */
  navLabel?: MessageKey;
}

export const MODULES: Record<ModuleKey, ModuleMeta> = {
  chat: {
    key: 'chat',
    label: 'nav.chat',
    path: '/chat',
    desc: 'nav.chat.desc',
    navLabel: 'nav.chatNew',
  },
  train: {
    key: 'train',
    label: 'nav.train',
    path: '/train',
    desc: 'nav.train.desc',
    hasNew: true,
  },
  eval: {
    key: 'eval',
    label: 'nav.eval',
    path: '/eval',
    desc: 'nav.eval.desc',
    hasNew: true,
  },
  export: {
    key: 'export',
    label: 'nav.export',
    path: '/export',
    desc: 'nav.export.desc',
    hasNew: true,
  },
  deploy: {
    key: 'deploy',
    label: 'nav.deploy',
    path: '/deploy',
    desc: 'nav.deploy.desc',
    hasNew: true,
  },
  workflow: {
    key: 'workflow',
    label: 'nav.workflow',
    path: '/workflow',
    desc: 'nav.workflow.desc',
    hasNew: true,
  },
  research: {
    key: 'research',
    label: 'nav.research',
    path: '/research',
    desc: 'nav.research.desc',
    /* No hasNew: research is started by auto research from the chat page, there is no prefilled create form, and list/detail hide 'New from template' (route /research/new is a fallback only) */
  },
  scripts: {
    key: 'scripts',
    label: 'nav.scripts',
    path: '/scripts',
    desc: 'nav.scripts.desc',
    /* No hasNew: script list/detail hide 'New from template'; the rerun entry goes through the /scripts/new?from=<task id> prefill chain, and the create route and prefill logic are kept */
  },
  plugins: {
    key: 'plugins',
    label: 'nav.plugins',
    path: '/plugins',
    desc: 'nav.plugins.desc',
  },
};

/** Sidebar navigation order */
export const MODULE_ORDER: ModuleKey[] = ['chat', 'train', 'eval', 'export', 'deploy', 'workflow', 'research', 'scripts', 'plugins'];

/* Order of the sidebar navigation: chat is the main entry and sits separately on top (hardcoded in Sidebar, not listed here); the remaining items form one ungrouped column. Historically they were split into three groups by workflow semantics (train / delivery / resources). The group headings were removed, and the three nested segments remain only to preserve where the order came from and to leave room for restoring grouping later. Independent of MODULE_ORDER: this table governs layout, MODULE_ORDER serves path lookup. */
export const NAV_GROUPS: ModuleKey[][] = [
  ['train', 'workflow', 'research'],
  ['export', 'deploy', 'eval'],
  ['scripts', 'plugins'],
];

/** Resolve the owning module from the current pathname, falling back to chat when not found */
export function moduleOf(pathname: string): ModuleMeta {
  const hit = MODULE_ORDER.map((k) => MODULES[k]).find(
    (m) => pathname === m.path || pathname.startsWith(m.path + '/'),
  );
  return hit ?? MODULES.chat;
}

/** Task detail page path. Each module has a different default Tab, left to Navigate in the routes; this only yields /{module}/{id}. workflow has no detail page, and clicking opens the editor. List rows and the sidebar 'Recent' both use this function, so paths are not assembled (wrongly) in several places. */
export function taskDetailPath(task: { type: ModuleKey; id: string }): string {
  if (task.type === 'workflow') return `/workflow/${task.id}/edit`;
  /* Scripts have only a log Tab, so detail goes straight to log (same pattern as deploy going straight to overview) */
  if (task.type === 'scripts') return `/scripts/${task.id}/log`;
  /* Research detail defaults to research records (the event stream is the second Tab) */
  if (task.type === 'research') return `/research/${task.id}/iterations`;
  return `${MODULES[task.type].path}/${task.id}`;
}

/** Modules with a log Tab: the list 'Log' entry goes straight to /log instead of via the detail default Tab */
const LOG_TAB_MODULES: ReadonlySet<ModuleKey> = new Set([
  'train',
  'eval',
  'export',
  'deploy',
  'scripts',
]);

/** Direct path for the task list row's secondary entry. Unlike taskDetailPath: the detail default Tab may not be this entry (train defaults to metrics, eval to result, deploy to overview), so the list row's icon entry goes straight via here; clicking the whole row to open the detail still uses taskDetailPath. Semantics differ per module: modules with a log page go to /log#log (entry named 'Log'); research has no log page and goes to the event stream /research/:id/events#events (entry named 'Event stream': research logs are inherently a structured event ledger, and TaskListPage swaps the label and icon by module). All carry a #<tab> anchor: hash scrolling is generalized in TaskDetailShell (the panel container id={tab.key} is the target, and an incoming hash scrolls to that Tab section), so it does not land on the task header at the top of the page. */
export function taskLogPath(task: { type: ModuleKey; id: string }): string {
  if (task.type === 'research') return `/research/${task.id}/events#events`;
  if (task.type === 'train') return `${MODULES.train.path}/${task.id}/log#log`;
  if (LOG_TAB_MODULES.has(task.type)) return `${MODULES[task.type].path}/${task.id}/log#log`;
  return taskDetailPath(task);
}
