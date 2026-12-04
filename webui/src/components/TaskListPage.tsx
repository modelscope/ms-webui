// Copyright (c) ModelScope Contributors. All rights reserved.

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import {
  Activity,
  CloudCog,
  FileText,
  FlaskConical,
  GitCompareArrows,
  LineChart,
  MoreHorizontal,
  Network,
  Package,
  Bot,
  Plus,
  RotateCw,
  Rocket,
  Search,
  Square,
  Trash2,
  Workflow,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { PageHeader } from './PageHeader';
import { StatusTag } from './StatusTag';
import { useT, type MessageKey } from '@/i18n';
import { CopyText } from './CopyText';
import { Column } from './Column';
import { RenameDialog, type RenameTarget } from './RenameDialog';
import type { ModuleKey, ModuleMeta } from '@/theme/modules';
import { taskDetailPath, taskLogPath } from '@/theme/modules';
import type { TaskItem, TaskStatus } from '@/mock/types';

/** Optional columns on the list page, enabled per module so each module need not copy the list page */
export interface TaskListOptions {
  /** train: show step progress */
  showProgress?: boolean;
  /** train: leading checkboxes for multi-select; with >=2 selected the header shows a 'compare selected' button (entry to the experiment compare page) */
  showCompare?: boolean;
  /** deploy: show endpoint */
  showEndpoint?: boolean;
  /** train: show metrics entry */
  showMetrics?: boolean;
  /** 'Create' button text; omit to hide the create button (e.g. script tasks are agent-created and have no create page) */
  createText?: string;
  /** Empty-list text override (the script list's 'select and save from research detail' guidance); defaults to the generic empty state */
  emptyText?: string;
  /** Semantic label for 'model / source', differs per module */
  sourceLabel: string;
  /** Refresh callback (fetch a frame now); omit to hide the refresh button */
  onRefresh?: () => Promise<void>;
  /** Rename callback; omit to hide the rename menu item */
  onRename?: (id: string, name: string) => Promise<void>;
  /** Stop callback; omit to hide the stop button (with confirm dialog) */
  onStop?: (id: string) => Promise<void>;
  /** Rerun callback (run again with the same args, e.g. script tasks); omit to hide the rerun button */
  onRerun?: (id: string) => Promise<void>;
  /** Rerun menu item text override (the script module calls it 'execute'); defaults to 'rerun' */
  rerunLabel?: string;
  /** Stop confirm dialog text; defaults to the SIGTERM text (stop semantics differ per module) */
  stopDesc?: string;
  /** Delete callback (really deletes the record and its own data); omit to hide the delete button (with confirm dialog) */
  onDelete?: (id: string) => Promise<void>;
  /** Delete confirm dialog text; defaults to the irreversible text */
  deleteDesc?: string;
}

const STATUS_FILTERS: Array<{ label: MessageKey; value: TaskStatus | 'ALL' }> = [
  { label: 'task.all', value: 'ALL' },
  { label: 'task.running', value: 'RUNNING' },
  { label: 'task.idle', value: 'IDLE' },
  { label: 'task.done', value: 'DONE' },
  { label: 'task.failed', value: 'FAILED' },
  { label: 'task.stopped', value: 'STOPPED' },
];

const MODULE_ICON: Partial<Record<ModuleKey, ReactNode>> = {
  train: <Zap size={16} />,
  eval: <Network size={16} />,
  export: <Package size={16} />,
  deploy: <Rocket size={16} />,
  workflow: <Workflow size={16} />,
  research: <FlaskConical size={16} />,
};

/** Separator dot between secondary info */
function Dot() {
  return <span className="text-border">·</span>;
}

/** Small inline icon button. Hidden by default (via .task-row .row-actions in index.css) and shown on row hover, so each button needs no group-hover of its own. */
function RowAction({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  danger?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClick}
          aria-label={label}
          className={danger ? 'text-state-failed hover:text-state-failed' : 'text-muted-foreground'}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function TaskListPage({
  module,
  tasks,
  options,
  onAssistant,
}: {
  module: ModuleMeta;
  tasks: TaskItem[];
  options: TaskListOptions;
  /** Page AI assistant entry (opens each page's PageAssistant); omit to hide the button */
  onAssistant?: () => void;
}) {
  const navigate = useNavigate();
  const { t: tr } = useT();
  /* Loop variable t of the row-actions map is the task item: toast interpolation is pre-bound here to avoid shadowing conflicts */
  const rerunToast = (label: string) => toast.success(tr('task.rerunToast', { label }));
  const stopToast = (label: string) => toast.success(tr('task.stopToast', { label }));
  const deleteToast = (label: string) => toast.success(tr('task.deleteToast', { label }));
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<TaskStatus | 'ALL'>('ALL');
  const [renaming, setRenaming] = useState<RenameTarget | null>(null);
  /* Compare multi-select (only with showCompare on): set of selected ids, independent of filters */
  const [compareIds, setCompareIds] = useState<string[]>([]);

  const filtered = useMemo(() => {
    /* Case-insensitive substring match over both original and translated text (Chinese is unaffected by toLowerCase); toLowerCase also applies to id/model */
    const kw = keyword.toLowerCase();
    return tasks.filter(
      (t) =>
        (status === 'ALL' || t.status === status) &&
        (keyword === '' ||
          t.label.toLowerCase().includes(kw) ||
          (t.labelTr ?? '').toLowerCase().includes(kw) ||
          t.id.toLowerCase().includes(kw) ||
          t.model.toLowerCase().includes(kw)),
    );
  }, [tasks, keyword, status]);

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <>
      <PageHeader
        module={module}
        title={tr(module.label)}
        desc={tr(module.desc)}
        extra={
          <>
            {onAssistant && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={tr('task.aiAssistant')}
                    className="text-muted-foreground"
                    onClick={onAssistant}
                  >
                    <Bot />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{tr('task.aiAssistant')}</TooltipContent>
              </Tooltip>
            )}
            {options.onRefresh && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={tr('task.refresh')}
                    className="text-muted-foreground"
                    onClick={() => {
                      void options
                        .onRefresh!()
                        .then(() => toast.success(tr('task.refreshed')))
                        .catch((e) => toast.error(String(e)));
                    }}
                  >
                    <RotateCw />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{tr('task.refresh')}</TooltipContent>
              </Tooltip>
            )}
            {options.showCompare && compareIds.length >= 2 && (
              <Button
                variant="outline"
                className="h-9 gap-1.5"
                onClick={() => navigate(`${module.path}/compare?ids=${compareIds.join(',')}`)}
              >
                <GitCompareArrows size={15} />
                {tr('task.compareSelected', { n: compareIds.length })}
              </Button>
            )}
            {options.createText && (
              <Button onClick={() => navigate(`${module.path}/new`)}>
                <Plus />
                {options.createText}
              </Button>
            )}
          </>
        }
      />

      <Column className="pb-10">
        {/* Full-width search, the only input on this page. The icon is absolutely positioned inside; the input reserves left padding */}
        <div className="relative">
          <Search
            size={15}
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
          />
          <Input
            placeholder={tr('task.searchPlaceholder', { source: options.sourceLabel })}
            className="h-10 ps-9"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>

        {/* Status filter: small text buttons, only the selected one gets a subtle background */}
        <div className="mt-4 mb-1.5 flex flex-wrap gap-0.5">
          {STATUS_FILTERS.map((f) => {
            const active = status === f.value;
            const count =
              f.value === 'ALL' ? tasks.length : tasks.filter((t) => t.status === f.value).length;
            return (
              <button
                key={f.value}
                type="button"
                onClick={() => setStatus(f.value)}
                className={
                  active
                    ? 'bg-secondary text-foreground inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors duration-[140ms] font-medium'
                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary/60 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors duration-[140ms]'
                }
              >
                {tr(f.label)}
                <span className="text-muted-foreground tabular text-xs">{count}</span>
              </button>
            );
          })}
        </div>

        {/* List: no borders, no cards; whitespace separates rows */}
        {filtered.length === 0 ? (
          <div className="text-muted-foreground border-border mt-2 border border-dashed py-18 text-center text-sm">
            {tasks.length === 0 ? (options.emptyText ?? tr('task.empty')) : tr('task.emptyFiltered')}
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((t) => (
              <div
                key={t.id}
                className={`task-row hover:bg-secondary/60 -mx-3 flex cursor-pointer items-start gap-3.5 rounded-lg px-3 py-3.5 transition-colors duration-[140ms]${
                  /* Keep the row selected while the rename dialog is open: the dialog is far away, this anchors which row is being renamed */
                  renaming?.id === t.id ? ' bg-secondary ring-ring/30 ring-1' : ''
                }`}
                onClick={() => navigate(taskDetailPath(t))}
              >
                {/* Compare checkbox (only with showCompare): clicking it must not trigger row navigation */}
                {options.showCompare && (
                  <input
                    type="checkbox"
                    className="border-border accent-primary mt-1 size-3.5 flex-none cursor-pointer"
                    checked={compareIds.includes(t.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() =>
                      setCompareIds((prev) =>
                        prev.includes(t.id) ? prev.filter((x) => x !== t.id) : [...prev, t.id],
                      )
                    }
                  />
                )}

                {/* Bare icon, no background tile */}
                <span className="text-muted-foreground mt-0.5 flex-none">
                  {MODULE_ICON[module.key] ?? <Workflow size={16} />}
                </span>

                <div className="min-w-0 flex-1">
                  {/* Title row: name + inline gray time + status; double-click the title to rename in place (single click doesn't trigger row navigation) */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      className="text-foreground max-w-full cursor-text truncate text-[15px] font-medium"
                      title={tr('task.renameDblHint')}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={() => {
                        if (options.onRename) setRenaming({ id: t.id, label: t.label, name: t.name, trLabel: t.labelTr });
                      }}
                    >
                      {t.labelTr ?? t.label}
                    </span>
                    <span className="text-muted-foreground tabular text-[13px]">{t.createdAt}</span>
                    <StatusTag status={t.status} />
                  </div>

                  {/* Description row: one gray line joining all metadata instead of stacked pills */}
                  <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-[7px] text-[13.5px] leading-5">
                    <span>{t.model}</span>
                    <Dot />
                    <span>{t.runner}</span>
                    {t.serverUrl && (
                      <>
                        <Dot />
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="text-foreground inline-flex cursor-default items-center gap-1">
                              <CloudCog size={13} /> server
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            {tr('task.loopLocal', { url: t.serverUrl })}
                          </TooltipContent>
                        </Tooltip>
                      </>
                    )}
                    {options.showProgress && t.totalSteps ? (
                      <>
                        <Dot />
                        <span className="tabular">
                          {t.step ?? 0} / {t.totalSteps} step ·{' '}
                          {Math.round(((t.step ?? 0) / t.totalSteps) * 100)}%
                        </span>
                      </>
                    ) : null}
                    {options.showEndpoint ? (
                      <>
                        <Dot />
                        {t.endpoint ? (
                          <CopyText text={t.endpoint} mono className="text-[12.5px]" />
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-default">{tr('task.portAssigning')}</span>
                            </TooltipTrigger>
                            <TooltipContent>
                              {tr('task.portHint')}
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </>
                    ) : null}
                    <Dot />
                    <span className="font-mono text-[12.5px]">{t.id}</span>
                  </div>
                </div>

                <div className="row-actions flex flex-none items-center gap-0.5" onClick={stop}>
                  {/* Metrics entry is currently train-only (showMetrics): links with the #metrics anchor straight to the metrics section; the detail page handles the hash */}
                  {options.showMetrics && (
                    <RowAction
                      icon={<LineChart />}
                      label={tr('task.metrics')}
                      onClick={() => navigate(`${module.path}/${t.id}/metrics#metrics`)}
                    />
                  )}
                  {/* Research has no log page: the entry is renamed 'event stream' with a pulse icon, and taskLogPath goes to the events tab */}
                  <RowAction
                    icon={module.key === 'research' ? <Activity /> : <FileText />}
                    label={module.key === 'research' ? tr('task.events') : tr('task.logs')}
                    onClick={() => navigate(taskLogPath(t))}
                  />
                  {options.onRerun && (
                    <RowAction
                      icon={<RotateCw />}
                      label={options.rerunLabel ?? tr('task.rerun')}
                      onClick={() => {
                        void options
                          .onRerun!(t.id)
                          .then(() => rerunToast(t.labelTr ?? t.label))
                          .catch((e) => toast.error(String(e)));
                      }}
                    />
                  )}
                  {(t.status === 'RUNNING' || t.status === 'IDLE') && options.onStop && (
                    /* Stopping is irreversible, so use a dialog with a second confirmation; shadcn's counterpart of antd Popconfirm is AlertDialog */
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={tr('task.stop')}
                          className="text-state-failed hover:text-state-failed"
                        >
                          <Square />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{tr('task.stopConfirm', { label: t.labelTr ?? t.label })}</AlertDialogTitle>
                          <AlertDialogDescription>
                            {options.stopDesc ??
                              tr('task.stopHint')}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{tr('common.cancel')}</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() => {
                              void options
                                .onStop!(t.id)
                                .then(() => stopToast(t.labelTr ?? t.label))
                                .catch((e) => toast.error(String(e)));
                            }}
                          >
                            {tr('task.stop')}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                  {options.onDelete && (
                    /* Delete is as irreversible as stop (record and the session's own data are cleared together), so confirm twice */
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={tr('task.delete')}
                          className="text-state-failed hover:text-state-failed"
                        >
                          <Trash2 />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{tr('task.deleteConfirm', { label: t.labelTr ?? t.label })}</AlertDialogTitle>
                          <AlertDialogDescription>
                            {options.deleteDesc ?? tr('task.deleteHint')}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{tr('common.cancel')}</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() => {
                              void options
                                .onDelete!(t.id)
                                .then(() => deleteToast(t.labelTr ?? t.label))
                                .catch((e) => toast.error(String(e)));
                            }}
                          >
                            {tr('task.delete')}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                  {/* Hide the button entirely when the module has no new page (research is started from the chat page, no form to prefill), so no empty menu opens. Rename goes through the title double-click, not a menu item. */}
                  {module.hasNew && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tr('task.more')}
                        className="text-muted-foreground"
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {/* New from this template: go to the new page with the source id; the new page of hasNew modules parses ?from= to prefill. Hidden for modules without a new page (research is not shown). */}
                      {module.hasNew && (
                      <DropdownMenuItem
                        onClick={() => navigate(`${module.path}/new?from=${encodeURIComponent(t.id)}`)}
                      >
                        {tr('task.useAsTemplate')}
                      </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Column>

      {/* The rename dialog lives outside the list: not inside any row, so portal events don't leak into row clicks */}
      {renaming && options.onRename && (
        <RenameDialog
          key={renaming.id}
          target={renaming}
          onConfirm={options.onRename}
          onClose={() => setRenaming(null)}
        />
      )}
    </>
  );
}
