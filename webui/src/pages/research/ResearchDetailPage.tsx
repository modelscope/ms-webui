import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MetaCell, TaskDetailShell } from '@/components/TaskDetailShell';
import { MODULES } from '@/theme/modules';
import type { TaskItem } from '@/mock/types';
import { getResearch, listResearch, updateResearch, stopResearch, type ResearchSession } from '@/api/research';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { EVAL_MODE_LABELS, EventLogPanel, IterationsPanel, ScorePanel, ScriptsPanel } from './panels';
import { useT } from '@/i18n';
import { researchTaskItem } from './ResearchListPage';

/**
 * 研究会话详情：研究记录 + 事件流 + 指标 + 脚本清单四个 Tab，评测计划与预算进元信息条。
 * 会话本体的推进在对话侧（主模型）与服务端 watcher；这个页面是记录的
 * 可见面——用户在这里看谱系与结论，停止也只是断关联。
 */
export function ResearchDetailPage({ tab }: { tab: 'iterations' | 'events' | 'scores' | 'scripts' }) {
  const { t } = useT();
  const { id } = useParams();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [session, setSession] = useState<ResearchSession | null>(null);
  /*
   * 数据面翻译上下文（面板数据/标题/goal）：研究页没有模型选择器，用
   * 共用 hook 取全局 AI 模型记忆；清单不可达时保持空，显示原文。
   * hooks 全在下方早返回之前。
   */
  const trCtx = useTrCtx();
  /* 研究目标全文的显示层翻译：与面板数据同一批量协议与全站缓存；trCtx 空则保持原文 */
  const goalTr = useTrMap(session?.goal ? [session.goal] : [], trCtx);
  /* 列表/页头标题（AI 取的中文短名/旧会话回落 goal）显示层翻译：按原文
   * 键填 labelTr，搜索/预填/确认弹窗都跟界面语言走 */
  const nameTr = useTrMap(tasks.filter((x) => x.nameTr !== false).map((x) => x.label), trCtx);

  const refresh = useCallback(async () => {
    try {
      setTasks((await listResearch()).map(researchTaskItem));
    } catch {
      /* keep last frame */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const pull = async () => {
      try {
        const s = await getResearch(id);
        if (alive) setSession(s);
      } catch {
        /* 会话不存在或后端暂不可达：保持上一帧（列表侧会给出「找不到」兜底） */
      }
    };
    void pull();
    const timer = setInterval(() => void pull(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id]);

  /* 标题译文注入（labelTr）：Shell 内标题渲染消费，未翻回落 label 原文 */
  const viewTasks = tasks.map((x) => ({ ...x, labelTr: nameTr.get(x.label) }));

  if (!id) return null;
  if (!session) {
    return (
      <TaskDetailShell module={MODULES.research} tasks={viewTasks} tabs={[]} activeTab={tab} onRefresh={refresh} />
    );
  }

  const tabs = [
    { key: 'iterations', label: t('rs.iterationsTab'), content: <IterationsPanel s={session} trCtx={trCtx} /> },
    { key: 'events', label: t('rs.eventsTab'), content: <EventLogPanel s={session} trCtx={trCtx} /> },
    { key: 'scores', label: t('rs.scoresTab'), content: <ScorePanel s={session} /> },
    { key: 'scripts', label: t('rs.scriptsTab'), content: <ScriptsPanel s={session} trCtx={trCtx} /> },
  ];

  return (
    <TaskDetailShell
      module={MODULES.research}
      tasks={viewTasks}
      tabs={tabs}
      activeTab={tab}
      onRefresh={refresh}
      onStop={
        /* 停止只在活跃态出现（Shell 的按钮逻辑）：断 watcher 关联，训练照常 */
        async () => {
          await stopResearch(id);
          await new Promise((r) => setTimeout(r, 1000));
          await refresh();
        }
      }
      stopTooltip={t('rs.stopTooltip')}
      onRename={
        /* 详情页同样可改短名；脚本联动展示由 GET /api/scripts 实时查表跟随 */
        async (_id, name) => {
          await updateResearch(id, { name });
          await new Promise((r) => setTimeout(r, 1000));
          await refresh();
        }
      }
      extraMeta={
        <>
          {/* 研究目标全文（可换行的独占块；列表只给短名，详情在此展开） */}
          <div className="min-w-0 basis-full">
            <div className="text-muted-foreground mb-1 text-xs">{t('rs.goal')}</div>
            <div className="text-foreground text-[13.5px] leading-5 whitespace-pre-wrap break-words">
              {goalTr.get(session.goal) ?? session.goal}
            </div>
          </div>
          <MetaCell
            label={t('rs.evalPlan')}
            value={`${t(EVAL_MODE_LABELS[session.evalPlan.mode])} · ${session.evalPlan.metric.dataset} → ${
              session.evalPlan.metric.metricName
            }${session.evalPlan.metric.limit ? t('chat.evalLimit', { n: session.evalPlan.metric.limit }) : ''}`}
          />
          <MetaCell
            label={t('rs.threshold')}
            value={`${session.evalPlan.threshold}（${session.evalPlan.direction === 'higher' ? t('chat.higherBetter') : t('chat.lowerBetter')}）`}
          />
          <MetaCell label={t('rs.mainModel')} value={session.modelId} />
          <MetaCell label={t('rs.boundConv')} value={<span className="font-mono text-[12.5px]">{session.convId}</span>} />
        </>
      }
    />
  );
}
