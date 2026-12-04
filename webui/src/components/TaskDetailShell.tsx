// Copyright (c) ModelScope Contributors. All rights reserved.

import { forwardRef, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Bot,
  ChevronLeft,
  Check,
  CircleHelp,
  MoreHorizontal,
  Pencil,
  Play,
  RotateCw,
  Square,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PageHeader } from './PageHeader';
import { Column } from './Column';
import { StatusTag } from './StatusTag';
import { useT } from '@/i18n';
import { CopyText } from './CopyText';
import { CodeBlock } from './CodeBlock';
import { RenameDialog, type RenameTarget } from './RenameDialog';
import type { ModuleMeta } from '@/theme/modules';
import type { TaskItem } from '@/mock/types';

export interface DetailTab {
  key: string;
  label: string;
  content: ReactNode;
}

/** One meta item: label above, value below. Replaces the antd Descriptions 'label: value' table look */
export function MetaCell({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground mb-1 text-xs">{label}</div>
      <div className="text-foreground truncate text-[13.5px]">{value}</div>
    </div>
  );
}

/** Meta strip: a row of borderless key-value pairs laid out horizontally */
export function MetaStrip({ children }: { children: ReactNode }) {
  return (
    <div className="border-border flex flex-wrap gap-x-9 gap-y-4 border-t pt-3.5 pb-4">
      {children}
    </div>
  );
}

/** Notice bar. Not the antd Alert boxed/icon style. Colors from --state-* like StatusTag: the same state should not be two different reds on a tag and a bar. */
export function Notice({
  tone,
  title,
  children,
}: {
  tone: 'warn' | 'error';
  title: string;
  children?: ReactNode;
}) {
  const c = tone === 'warn' ? 'var(--state-paused)' : 'var(--state-failed)';
  return (
    <div
      className="mb-4 rounded-md border px-4 py-3"
      style={{
        background: `color-mix(in oklab, ${c} 7%, var(--background))`,
        borderColor: `color-mix(in oklab, ${c} 25%, var(--background))`,
      }}
    >
      <div className="flex items-center gap-2 text-[13.5px] font-medium" style={{ color: c }}>
        <TriangleAlert size={14} /> {title}
      </div>
      {children && (
        <div className="text-muted-foreground mt-1.5 text-[13px] leading-5">{children}</div>
      )}
    </div>
  );
}

/** Action button for the content area. Delegates to shadcn Button so radius follows --radius; this file only keeps the tone mapping. Two non-negotiable details: props must spread through (...rest) - Radix <XxxTrigger asChild> passes toggle logic (onPointerDown, onKeyDown, aria-expanded, data-state) as props, dropping them breaks the trigger (the detail page 'more' menu once did nothing for this reason). Must forwardRef, see the top of ui/button.tsx. tooltip is a prop: nearly every use needs a caption, and making callers assemble Tooltip/TooltipTrigger/TooltipContent re-introduces both asChild pitfalls. */
export const ActionButton = forwardRef<
  HTMLButtonElement,
  ComponentProps<'button'> & {
    icon?: ReactNode;
    tone?: 'primary' | 'ghost' | 'danger';
    tooltip?: ReactNode;
  }
>(({ icon, children, tone = 'ghost', tooltip, className, ...rest }, ref) => {
  const variant = tone === 'primary' ? 'default' : tone === 'danger' ? 'outline' : 'secondary';
  const btn = (
    <Button
      ref={ref}
      variant={variant}
      /* Without text, collapse into a square icon button matching the height of the ones with text */
      size={children ? 'default' : 'icon'}
      className={cn(tone === 'danger' && 'text-state-failed hover:text-state-failed', className)}
      {...rest}
    >
      {icon}
      {children}
    </Button>
  );

  if (!tooltip) return btn;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{btn}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
});
ActionButton.displayName = 'ActionButton';

/** Tab strip. Takes only TabsList from shadcn Tabs - content is not in TabsContent because switching tabs goes through routing (survives refresh); the outer layer renders content by the current route. Free left/right arrow navigation from Radix. */
export function TabStrip({
  tabs,
  activeKey,
  onChange,
}: {
  tabs: Array<{ key: string; label: string }>;
  activeKey: string;
  onChange: (k: string) => void;
}) {
  return (
    <Tabs value={activeKey} onValueChange={onChange} className="mb-4">
      <TabsList>
        {tabs.map((t) => (
          <TabsTrigger key={t.key} value={t.key}>
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/** Task detail shell: back, status, meta, actions and tab switching; modules only provide tab content. Tab switching goes through routing and survives refresh. */
export function TaskDetailShell({
  module,
  tasks,
  tabs,
  activeTab,
  extraMeta,
  actions,
  onRefresh,
  onRename,
  onStop,
  stopTooltip,
  onAssistant,
  onResume,
}: {
  module: ModuleMeta;
  tasks: TaskItem[];
  tabs: DetailTab[];
  activeTab: string;
  /** Module-specific meta cells */
  extraMeta?: ReactNode;
  /** Module-specific action buttons, placed left of the generic actions */
  actions?: ReactNode;
  /** Manual refresh callback (fetch a frame now); omit to hide the refresh button */
  onRefresh?: () => Promise<void>;
  /** Rename-current-task callback; omit to hide the rename menu item */
  onRename?: (id: string, name: string) => Promise<void>;
  /** Stop-current-task callback; omit to hide the stop button */
  onStop?: (id: string) => Promise<void>;
  /** Stop button tooltip; defaults to the SIGTERM graceful-shutdown text (stop semantics differ per module, e.g. the research page only unlinks without killing the process) */
  stopTooltip?: string;
  /** Page AI assistant entry (opens each page's PageAssistant); omit to hide the button */
  onAssistant?: () => void;
  /** Resume-from-checkpoint callback; omit to hide the button. The page decides when resuming is possible (failed/stopped with a checkpoint) - the shell only presents it. */
  onResume?: (id: string) => Promise<void>;
}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useT();
  const [renaming, setRenaming] = useState<RenameTarget | null>(null);
  const task = tasks.find((task) => task.id === id);

  /* List rows link in with a #<tab> anchor (taskLogPath's /log#log, train metrics #metrics, research events #events): once the panel is ready, scroll to the tab's content area instead of the page-top task header. The anchor target is the panel container below with id={tab.key}. scrolledRef guarantees a single scroll - the 2s tasks poll changes the ref and re-runs this effect, the guard holds, and a manual scroll-up is not yanked back. TabStrip switches via navigate, which clears the hash. */
  const { hash } = useLocation();
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (!hash || scrolledRef.current) return;
    const el = document.getElementById(hash.slice(1));
    if (!el) return; /* Panel not ready (empty tabs on first frame): do not mark, re-run once tasks arrive */
    scrolledRef.current = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash, tasks]);

  if (!task) {
    return (
      <div className="flex flex-col items-center gap-4 py-24">
        <div className="text-muted-foreground text-sm">
          {t('shell.taskNotFound', { id: id ?? '' })}
        </div>
        <ActionButton onClick={() => navigate(module.path)}>{t('shell.backTo', { module: t(module.label) })}</ActionButton>
      </div>
    );
  }

  const current = tabs.find((t) => t.key === activeTab) ?? tabs[0];

  return (
    <>
      <PageHeader
        module={module}
        wide
        size="md"
        title={
          /* Clickable title rename + always-visible pencil (brightens on hover); no row ambiguity on detail pages, single click opens the dialog */
          <span
            className="inline-flex cursor-pointer items-center gap-1.5"
            title={onRename && id ? t('task.rename') : undefined}
            onClick={() => {
              if (onRename && id) setRenaming({ id, label: task.label, name: task.name, trLabel: task.labelTr });
            }}
          >
            {task.labelTr ?? task.label}
            {onRename && id && (
              <Pencil size={13} className="text-muted-foreground hover:text-foreground transition-colors" />
            )}
          </span>
        }
        titleExtra={<StatusTag status={task.status} />}
        back={
          <Link
            to={module.path}
            className="text-muted-foreground hover:text-foreground mb-2 inline-flex items-center gap-1 text-[12.5px] transition-colors"
          >
            <ChevronLeft size={12} /> {t(module.label)}
          </Link>
        }
        extra={
          <>
            {actions}
            {onAssistant && (
              <ActionButton icon={<Bot />} tooltip={t('task.aiAssistant')} onClick={onAssistant} />
            )}
            {onRefresh && (
              <ActionButton
                icon={<RotateCw />}
                tooltip={t('task.refresh')}
                onClick={() => {
                  void onRefresh()
                    .then(() => toast.success(t('task.refreshed')))
                    .catch((e) => toast.error(String(e)));
                }}
              />
            )}
            {/* Resume from checkpoint: onResume is passed only when the page deems the task resumable (failed/stopped with a checkpoint) */}
            {onResume && id && task.status !== 'RUNNING' && (
              <ActionButton
                tone="primary"
                icon={<Play />}
                tooltip={t('task.resumeFromHint')}
                onClick={() => {
                  void onResume(id).catch((e) => toast.error(String(e)));
                }}
              >
                {t('task.resumeFrom')}
              </ActionButton>
            )}
            {task.status === 'RUNNING' && onStop && id && (
              <ActionButton
                tone="danger"
                icon={<Square />}
                tooltip={stopTooltip ?? t('task.sigtermHint')}
                onClick={() => {
                  void onStop(id).catch((e) => toast.error(String(e)));
                }}
              >
                {t('task.stop')}
              </ActionButton>
            )}
            {/* Hide the button entirely when the module has no new page (research is started from the chat page, no form to prefill), so no empty menu opens. Rename goes through the pencil by the title, not a menu item. */}
            {module.hasNew && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <ActionButton icon={<MoreHorizontal />} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {/* New from this template: go to the new page with the source id; the new page of hasNew modules parses ?from= to prefill. Hidden for modules without a new page (research is not shown). */}
                {module.hasNew && (
                <DropdownMenuItem
                  onClick={() => navigate(`${module.path}/new?from=${encodeURIComponent(task.id)}`)}
                >
                  {t('task.useAsTemplate')}
                </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            )}
          </>
        }
      />

      <Column wide className="pb-10">
        {task.status === 'FAILED' && task.error && (
          <Notice tone="error" title={t('task.failedBanner')}>
            {task.error}
          </Notice>
        )}

        {/* Metadata bar: replaces Descriptions */}
        <MetaStrip>
          <MetaCell
            /* Script modules store a workspace path in the model slot, so 'model / source' would be a misnomer */
            label={module.key === 'scripts' ? t('sc.pathLabel') : t('task.metaModel')}
            value={task.model}
          />
          <MetaCell label={t('task.metaRunMode')} value={task.runner} />
          <MetaCell
            label={t('task.metaServer')}
            value={task.serverUrl ?? <span className="text-muted-foreground">{t('task.metaLocal')}</span>}
          />
          <MetaCell label={t('task.metaCreated')} value={<span className="tabular">{task.createdAt}</span>} />
          {task.endpoint && (
            <MetaCell label={t('task.metaServerUrl')} value={<CopyText text={task.endpoint} mono />} />
          )}
          <MetaCell
            label={t('task.metaTaskId')}
            value={<span className="font-mono text-[12.5px]">{task.id}</span>}
          />
          {extraMeta}
        </MetaStrip>

        {/* Creation command: reconstructs how the task was launched into a reproducible CLI. Placed between the metadata bar and the tabs since it is a task-level fact (visible regardless of the active tab), and usage examples like curl/Python only live in the overview tab, so they don't clash. */}
        {task.createCommand && (
          <Panel
            title={t('task.metaCommand')}
            extra={<span className="text-muted-foreground text-xs">{t('task.copyCommandHint')}</span>}
          >
            <CodeBlock code={task.createCommand} />
          </Panel>
        )}

        {current ? (
          <>
            <TabStrip
              tabs={tabs}
              activeKey={current.key}
              onChange={(k) => navigate(`${module.path}/${task.id}/${k}`)}
            />

            {/* Panel container = the common landing for #<tab> anchors from list rows; scroll-mt reserves space for the tab bar above (h-9 + mb-4 = 52px) so TabStrip stays in view after scrolling */}
            <div id={current.key} className="scroll-mt-[52px]">{current.content}</div>
          </>
        ) : (
          /* Callers with data not yet ready pass empty tabs (research session detail on the first frame before session loads): current is undefined and reading .key would blow the page into react-router's default error page with no self-recovery - render a placeholder until data arrives. */
          <div className="text-muted-foreground py-16 text-center text-sm">{t('shell.tabsPending')}</div>
        )}
      </Column>

      {renaming && onRename && (
        <RenameDialog
          key={renaming.id}
          target={renaming}
          onConfirm={onRename}
          onClose={() => setRenaming(null)}
        />
      )}
    </>
  );
}

/** Content block on detail pages. Thin border, no shadow; replaces antd Card everywhere */
export function Panel({
  title,
  hint,
  extra,
  children,
  padded = true,
}: {
  title?: ReactNode;
  /** Question-mark tooltip next to a title (same semantics as Field.hint: say why, do not repeat the title) */
  hint?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  padded?: boolean;
}) {
  return (
    <div className="bg-card border-border overflow-hidden rounded-lg border shadow-2xs">
      {title && (
        <div className="flex items-center justify-between gap-3 px-4 pt-3">
          <span className="text-foreground inline-flex items-center gap-1.5 text-[13.5px] font-medium">
            {title}
            {hint && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="text-muted-foreground/70 hover:text-foreground inline-flex cursor-help">
                    <CircleHelp size={12.5} />
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-[280px]">{hint}</TooltipContent>
              </Tooltip>
            )}
          </span>
          {extra}
        </div>
      )}
      <div className={padded ? 'px-4 pt-3 pb-4' : ''}>{children}</div>
    </div>
  );
}

/** One big-number metric. Replaces the antd Card + Statistic combo */
export function StatCell({
  label,
  value,
  suffix,
  hint,
}: {
  label: string;
  value: ReactNode;
  suffix?: ReactNode;
  hint?: string;
}) {
  const body = (
    <div className="border-border min-w-0 flex-1 rounded-lg border px-4 py-3">
      <div className="text-muted-foreground mb-1 text-xs">{label}</div>
      {/* tabular: metrics fluctuate and non-fixed-width digits make the whole card width jitter */}
      <div className="text-foreground tabular text-[23px] leading-7 font-semibold tracking-[-0.02em]">
        {value}
        {suffix && (
          <span className="text-muted-foreground ms-1.5 text-[13px] font-normal">{suffix}</span>
        )}
      </div>
    </div>
  );
  return hint ? (
    <Tooltip>
      <TooltipTrigger asChild>{body}</TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  ) : (
    body
  );
}

/** One 'completed'-style artifact row */
export function ArtifactRow({
  title,
  desc,
  done,
  extra,
}: {
  title: ReactNode;
  desc?: ReactNode;
  done?: boolean;
  extra?: ReactNode;
}) {
  return (
    <div className="task-row hover:bg-secondary/50 -mx-3 flex items-center gap-3 rounded-md px-3 py-3 transition-colors">
      <span
        className={cn(
          'inline-flex size-[22px] flex-none items-center justify-center rounded-sm border',
          done ? 'text-state-done' : 'border-border text-muted-foreground',
        )}
        style={
          done
            ? {
                background: 'color-mix(in oklab, var(--state-done) 8%, var(--background))',
                borderColor: 'color-mix(in oklab, var(--state-done) 28%, var(--background))',
              }
            : undefined
        }
      >
        {done ? <Check size={12} /> : ''}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-foreground text-sm">{title}</div>
        {desc && <div className="text-muted-foreground mt-0.5 text-[13px]">{desc}</div>}
      </div>
      {extra}
    </div>
  );
}
