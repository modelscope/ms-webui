import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Pencil, Plus, PowerOff, Trash2, Workflow as WorkflowIcon } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Column } from '@/components/Column';
import { Hint } from '@/components/Hint';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { createFlow, deleteFlow, listFlows, type FlowSummary } from '@/api/flows';
import { releaseWorkflowSession } from '../../api/workflow';
import { PRESET_DEFS, buildPreset, clonePreset, type TrainType } from './presets';
import { useT, type MessageKey } from '@/i18n';
import { SegmentedControl } from '@/components/FormField';

/**
 * 编排实验列表。脚手架只是初始状态：新建时弹出卡片选择（每个脚手架
 * 一张 + 空白），点击即以该脚手架为起点创建一个可拖动编辑、可保存的
 * 实验；实验本体持久在 ~/.swift/flows.json，跨浏览器刷新与 dev server
 * 重启存活。
 */
export function WorkflowListPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [flows, setFlows] = useState<FlowSummary[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  /** 新建编排的训练类型：同一脚手架按它生成两种拓扑（LoRA：一个模型 + 参考=策略禁 adapter；全参：独立冻结参考） */
  const [trainType, setTrainType] = useState<TrainType>('lora');

  useEffect(() => {
    let alive = true;
    listFlows()
      .then((rows) => { if (alive) setFlows(rows); })
      .catch((error) => { if (alive) { toast.error(String(error)); setFlows([]); } });
    return () => { alive = false; };
  }, []);

  /** 从一张脚手架卡片（或空白）创建新实验并直接进入编辑 */
  const startFrom = async (presetKey: string) => {
    if (creating) return;
    setCreating(true);
    try {
      const def = PRESET_DEFS.find((d) => d.key === presetKey);
      const preset = def ? buildPreset(def.key, trainType) : undefined;
      /* 脚手架本身即当前版本契约：新建时必须把版本章写进落盘图，否则编辑页读入
       * 按「缺 version 记 v4」走升级服务，每个新实验都弹一次转换框。 */
      const graph = preset
        ? (() => {
            const copy = clonePreset(preset);
            return { version: copy.version ?? 6, nodes: copy.nodes, edges: copy.edges, ...(copy.frames ? { frames: copy.frames } : {}) };
          })()
        : { version: 6, nodes: [], edges: [] };
      const id = await createFlow(graph, def
        ? { name: t(def.label), preset: presetKey }
        : {});
      navigate(`/workflow/${id}/edit`);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setCreating(false);
      setPicking(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await deleteFlow(id);
      setFlows((rows) => (rows ?? []).filter((f) => f.id !== id));
    } catch (error) {
      toast.error(String(error));
    }
  };

  const reload = () => {
    listFlows()
      .then((rows) => setFlows(rows))
      .catch((error) => toast.error(String(error)));
  };

  /*
   * 释放实验的常驻会话：终止数据源、关闭模型与采样引擎，显存归还。
   * 运行中的不允许直接放（先停止本次运行），与编辑页同一档语义。
   */
  const release = async (flow: FlowSummary) => {
    if (!flow.session) return;
    try {
      await releaseWorkflowSession(flow.session.id);
      toast.success(t('wf.releasedToast'));
      reload();
    } catch (error) {
      toast.error(String(error));
    }
  };

  /** 会话在途（不允许直接释放，先去编辑页停止） */
  const inFlight = (state: string) =>
    ['queued', 'running', 'pausing', 'stopping', 'releasing'].includes(state);

  const presetLabelOf = (key: string): string => {
    const def = PRESET_DEFS.find((d) => d.key === key);
    return def ? t(def.label) : '';
  };

  return (
    <div className="pb-10">
      <PageHeader
        title={t('nav.workflow')}
        desc={t('nav.workflow.desc')}
        extra={
          <Button onClick={() => setPicking(true)}>
            <Plus /> {t('wf.newFlow')}
          </Button>
        }
      />

      <Column>
        {flows === null ? (
          <div className="text-muted-foreground px-1 py-8 text-center text-[13px]">{t('common.loading')}</div>
        ) : flows.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 px-1 py-10 text-center text-[13px]">
            <WorkflowIcon className="h-5 w-5 opacity-60" />
            {t('wf.flowsEmpty')}
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {flows.map((flow) => (
              <div key={flow.id} className="border-border bg-card flex flex-col gap-2 rounded-xl border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-foreground flex items-center gap-1.5 truncate text-sm font-medium">
                      <span className="truncate">{flow.name}</span>
                      {flow.session && (
                        <Hint title={t(inFlight(flow.session.state) ? 'wf.flowRunning' : 'wf.flowOccupied')}>
                          <span
                            className={
                              'inline-flex size-1.5 shrink-0 rounded-full '
                              + (inFlight(flow.session.state) ? 'bg-emerald-500' : 'bg-amber-500')
                            }
                          />
                        </Hint>
                      )}
                    </div>
                    <div className="text-muted-foreground mt-0.5 text-[11px]">
                      {flow.preset ? t('wf.fromPreset', { name: presetLabelOf(flow.preset) }) : t('wf.fromBlank')}
                      <span className="mx-1">·</span>
                      {new Date(flow.updatedAt).toLocaleString()}
                    </div>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0">
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t('wf.deleteFlowTitle')}</AlertDialogTitle>
                        <AlertDialogDescription>{t('wf.deleteFlowDesc', { name: flow.name })}</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => void remove(flow.id)}>{t('common.delete')}</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
                <div className="flex items-center gap-2">
                  <Button asChild variant="outline" size="sm" className="w-fit">
                    <Link to={`/workflow/${flow.id}/edit`}>
                      <Pencil className="h-3.5 w-3.5" /> {t('wf.openFlow')}
                    </Link>
                  </Button>
                  {flow.session && (
                    <Hint title={t(inFlight(flow.session.state) ? 'wf.flowReleaseBusy' : 'wf.flowOccupied')}>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        disabled={inFlight(flow.session.state)}
                        onClick={() => void release(flow)}
                      >
                        <PowerOff className="h-3.5 w-3.5" /> {t('wf.releaseFlow')}
                      </Button>
                    </Hint>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Column>

      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('wf.pickScaffoldTitle')}</DialogTitle>
            <DialogDescription>{t('wf.pickScaffoldDesc')}</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground text-[12px]">{t('wf.trainTypeLabel')}</span>
            <SegmentedControl
              value={trainType}
              onChange={(v) => setTrainType(v as TrainType)}
              options={[
                { value: 'lora', label: t('wf.trainTypeLora') },
                { value: 'full', label: t('wf.trainTypeFull') },
              ]}
            />
            <span className="text-muted-foreground text-[11.5px]">{t(trainType === 'lora' ? 'wf.trainTypeLoraHint' : 'wf.trainTypeFullHint')}</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => void startFrom('')}
              className="border-border bg-secondary/50 hover:border-foreground/30 flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors disabled:opacity-50"
            >
              <span className="text-foreground text-[13px] font-medium">{t('wf.blankCard')}</span>
              <span className="text-muted-foreground text-[11.5px]">{t('wf.blankCardDesc')}</span>
            </button>
            {PRESET_DEFS.map((def) => (
              <button
                key={def.key}
                type="button"
                disabled={creating}
                onClick={() => void startFrom(def.key)}
                className="border-border bg-secondary/50 hover:border-foreground/30 flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors disabled:opacity-50"
              >
                <span className="text-foreground text-[13px] font-medium">{t(def.label)}</span>
                <span className="text-muted-foreground line-clamp-2 text-[11.5px]">{t(def.desc)}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
