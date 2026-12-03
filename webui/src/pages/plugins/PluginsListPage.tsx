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

/**
 * 插件登记列表。登记 = 一个 `--external_plugins` 来源（本地 .py / 本地
 * 文件夹 / hub id）：插件文件里的 @register 调用（自定义模型、模板、数据集、
 * 奖励、工具、采样器等所有类型）在任务启动前被加载生效。登记存
 * ~/.trainbench/plugins.json，训练等页面的插件选择下拉读这里。
 *
 * 新增与编辑都在独立页面（/plugins/new、/plugins/:id/edit，与脚本模块
 * 同构），这里只列与删。展览模式下登记写接口服务端一律 403，入口置灰。
 */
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
          /* 展览模式新增置灰：登记会写运行机器共享面，服务端已一律 403；
           * 入口保留、悬停说明，与部署/导出同款。TooltipTrigger 包一层 span
           * ——disabled 按钮不冒泡 hover 事件。 */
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
          /* 工作空间扫描条目（agent 写进 workspace/plugins/ 的文件）：没有登记可删，
            删除=删文件，不在这个页面做——只展示与被选用 */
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
                /* 展览模式置灰：编辑保存与删除登记都是写接口（403） */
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
