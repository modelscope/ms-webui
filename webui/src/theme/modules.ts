import type { MessageKey } from '@/i18n';

/**
 * 模块注册表：全站唯一的「有哪些功能模块 / 挂在哪个路由」的定义源。
 *
 * 加一个新模块 = 在这里加一项 + 在 router/routes.tsx 挂上页面，
 * 侧边导航、面包屑会自动跟随，不需要改其它文件。
 *
 * 这里不再有强调色：整站单一强调色，模块不各用一色（学 unsloth 的做法），
 * 于是那个色值就是 --primary 本身，写在 CSS 变量里，不需要每个模块各存一份。
 */
export type ModuleKey = 'chat' | 'train' | 'eval' | 'export' | 'deploy' | 'workflow' | 'research' | 'scripts' | 'plugins' | 'models';

export interface ModuleMeta {
  key: ModuleKey;
  /** 侧边栏与标题上的显示名（i18n key，消费方用 t() 渲染） */
  label: MessageKey;
  /** 路由前缀，如 /train */
  path: string;
  /** 一句话说明，显示在页头（i18n key） */
  desc: MessageKey;
  /** 有没有可承接「以此为模板新建」的新建页（路由 /xxx/new）；缺省 false——
      共壳的任务列表/详情菜单按它隐藏该项，避免跳进兑底路由原地踏步 */
  hasNew?: boolean;
}

export const MODULES: Record<ModuleKey, ModuleMeta> = {
  chat: {
    key: 'chat',
    label: 'nav.chat',
    path: '/chat',
    desc: 'nav.chat.desc',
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
    /* 没有 hasNew：研究由对话页的自动研究发起，没有可预填的新建表单，
       列表/详情不显示「以此为模板新建」（路由 /research/new 仅兑底） */
  },
  scripts: {
    key: 'scripts',
    label: 'nav.scripts',
    path: '/scripts',
    desc: 'nav.scripts.desc',
    /* 没有 hasNew：脚本列表/详情不显示「以此为模板新建」；重跑入口走
       /scripts/new?from=<任务id> 预填链，新建页路由与预填逻辑保留 */
  },
  plugins: {
    key: 'plugins',
    label: 'nav.plugins',
    path: '/plugins',
    desc: 'nav.plugins.desc',
  },
  models: {
    key: 'models',
    label: 'nav.models',
    path: '/models',
    desc: 'nav.models.desc',
  },
};

/** 侧边导航顺序 */
export const MODULE_ORDER: ModuleKey[] = ['chat', 'train', 'eval', 'export', 'deploy', 'workflow', 'research', 'scripts', 'plugins', 'models'];

/*
 * 侧边导航的分组排布：对话是主入口单独置顶，其余按工作流语义三组各三项
 * ——训练（把模型变好的三条路：表单训练 / 自动研究 / 可视化编排）、交付
 * （上线与验证：部署 / 导出 / 评测）、资源（支撑材料：脚本 / 插件 / 模型）。
 * 与 MODULE_ORDER 各自独立：顺序表管「有哪些」，分组表管「怎么摆」。
 */
export interface NavGroup {
  label: MessageKey;
  items: ModuleKey[];
}

export const NAV_GROUPS: NavGroup[] = [
  { label: 'sidebar.groupTrain', items: ['train', 'workflow', 'research'] },
  { label: 'sidebar.groupDeliver', items: ['deploy', 'export', 'eval'] },
  { label: 'sidebar.groupAssets', items: ['scripts', 'plugins', 'models'] },
];

/** 根据当前 pathname 反查所属模块，找不到时回落到 chat */
export function moduleOf(pathname: string): ModuleMeta {
  const hit = MODULE_ORDER.map((k) => MODULES[k]).find(
    (m) => pathname === m.path || pathname.startsWith(m.path + '/'),
  );
  return hit ?? MODULES.chat;
}

/**
 * 任务详情页路径。各模块默认 Tab 不同，统一交给路由里的 Navigate 决定，
 * 这里只给到 /{module}/{id}；编排没有详情页，点进去是编辑器。
 *
 * 列表行、侧栏「最近」都走这个函数，避免各处各拼一份路径拼错。
 */
export function taskDetailPath(task: { type: ModuleKey; id: string }): string {
  if (task.type === 'workflow') return `/workflow/${task.id}/edit`;
  /* 脚本只有日志一个 Tab，详情直达 log（与 deploy 直达 overview 同一模式） */
  if (task.type === 'scripts') return `/scripts/${task.id}/log`;
  /* 研究详情默认看研究记录（事件流是第二 Tab） */
  if (task.type === 'research') return `/research/${task.id}/iterations`;
  return `${MODULES[task.type].path}/${task.id}`;
}

/** 有日志 Tab 的模块：列表「日志」入口直达 /log，不再经详情默认 Tab 转向 */
const LOG_TAB_MODULES: ReadonlySet<ModuleKey> = new Set([
  'train',
  'eval',
  'export',
  'deploy',
  'scripts',
]);

/**
 * 任务列表行次入口的直达路径。与 taskDetailPath 的差别：详情默认 Tab 未必是这个
 * 入口（train 默认 metrics、eval 默认 result、deploy 默认 overview），列表行的
 * 图标入口用这里直达；整行点击进详情等场景仍走 taskDetailPath。
 *
 * 各模块语义不同：有日志页的模块直达 /log#log（入口叫「日志」）；研究没有
 * 日志页，直达事件流 /research/:id/events#events（入口叫「事件流」——研究的
 * 日志本来就是结构化的事件账本，TaskListPage 按模块换 label 与图标）。全部
 * 带 #<tab> 锚：锚点滚动已通用化到 TaskDetailShell（面板容器 id={tab.key}
 * 是落点，收到 hash 滚到对应 Tab 区），不落在页面顶部的任务头上。
 */
export function taskLogPath(task: { type: ModuleKey; id: string }): string {
  if (task.type === 'research') return `/research/${task.id}/events#events`;
  if (task.type === 'train') return `${MODULES.train.path}/${task.id}/log#log`;
  if (LOG_TAB_MODULES.has(task.type)) return `${MODULES[task.type].path}/${task.id}/log#log`;
  return taskDetailPath(task);
}
