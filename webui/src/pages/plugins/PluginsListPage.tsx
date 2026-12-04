// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Column } from '@/components/Column';
import { Button } from '@/components/ui/button';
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
import { deletePlugin, listPlugins, type StoredPlugin } from '@/api/plugins';
import { useT } from '@/i18n';
import { useSettings } from '@/settings/SettingsContext';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Plugin registry list. An entry = one `--external_plugins` source (local .py / local directory / hub id): @register calls in the plugin files (custom models, templates, datasets, rewards, tools, samplers, etc.) are loaded before the task starts. Entries are stored in ~/.trainbench/plugins.json, which the plugin dropdowns on the train and other pages read. Create and edit live on separate pages (/plugins/new, /plugins/:id/edit, same shape as the scripts module); this page only lists and deletes. In expo mode the server returns 403 for all registry writes and the entry is disabled. */
export function PluginsListPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const { mode } = useSettings();
  const [plugins, setPlugins] = useState<StoredPlugin[]>([]);

  const refresh = useCallback(async () => {
    try {
      setPlugins(await listPlugins());
    } catch (e) {
      toast.error(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="pb-10">
      <PageHeader
        title={t('nav.plugins')}
        desc={t('nav.plugins.desc')}
        extra={
          /* Create disabled in expo mode: registering writes a surface shared by the runtime machine and the server already returns 403; the entry stays with a hover explanation, same as deploy/export. TooltipTrigger wraps a span because disabled buttons do not emit hover events. */
          mode === 'expo' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex cursor-not-allowed">
                  <Button size="sm" disabled>
                    <Plus /> {t('pg.add')}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{t('pg.expoDisabled')}</TooltipContent>
            </Tooltip>
          ) : (
            <Button size="sm" onClick={() => navigate('/plugins/new')}>
              <Plus /> {t('pg.add')}
            </Button>
          )
        }
      />

      <Column>
        {plugins.length === 0 && (
          <div className="text-muted-foreground rounded-xl border border-dashed p-8 text-center text-sm">
            {t('pg.empty')}
          </div>
        )}

        {plugins.map((p) => {
          /* Workspace scan entries (files agents write under workspace/plugins/): nothing registered to delete here; delete = delete the file, which is not done on this page - display and selection only */
          const fromWorkspace = p.tags.includes('workspace');
          return (
          <div
            key={p.id}
            className="border-border bg-card flex items-center gap-3 rounded-xl border p-4"
          >
            <span className="bg-primary/10 text-primary flex size-8 flex-none items-center justify-center rounded-lg">
              <Plug size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-foreground flex flex-wrap items-baseline gap-2 truncate text-sm font-medium">
                {p.id}
                {p.tags.map((t) => (
                  <span key={t} className="bg-secondary text-foreground rounded px-1.5 py-0.5 text-[11px] font-normal">
                    {t}
                  </span>
                ))}
              </div>
              <div className="text-muted-foreground mt-0.5 truncate font-mono text-xs">
                {p.source}
                {p.note ? ` · ${p.note}` : ''}
              </div>
            </div>
            {!fromWorkspace && (
            <div className="flex flex-none gap-1">
              {mode === 'expo' ? (
                /* Disabled in expo mode: saving edits and deleting entries are both write endpoints (403) */
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex cursor-not-allowed">
                        <Button variant="ghost" size="icon" className="size-8" disabled>
                          <Pencil size={14} />
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{t('pg.expoDisabled')}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex cursor-not-allowed">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-destructive hover:text-destructive size-8"
                          disabled
                          aria-label={t('common.delete')}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{t('pg.expoDisabled')}</TooltipContent>
                  </Tooltip>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    onClick={() => navigate(`/plugins/${encodeURIComponent(p.id)}/edit`)}
                  >
                    <Pencil size={14} />
                  </Button>
                  <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive size-8"
                    aria-label={t('common.delete')}
                  >
                    <Trash2 size={14} />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('pg.delTitle', { id: p.id })}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('pg.delDesc')}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => {
                        void deletePlugin(p.id)
                          .then(refresh)
                          .then(() => toast.success(t('common.deleted', { name: p.id })))
                          .catch((e) => toast.error(String(e)));
                      }}
                    >
                      {t('common.delete')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
                </>
              )}
            </div>
            )}
          </div>
          );
        })}
      </Column>
    </div>
  );
}
