import { useCallback, useEffect, useState } from 'react';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import type { TaskItem } from '@/mock/types';
import { listResearch, updateResearch, stopResearch, deleteResearch, type ResearchSummary } from '@/api/research';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { useT } from '@/i18n';

/**
 * 研究会话 -> 列表页任务形态。研究状态机没有 FAILED 档：训练/评测失败走事件
 * 上报主模型决策（resume 或收手），会话本身停在活跃态等决策；escalated /
 * stopped / done 都是「有结论的终态」，映射 DONE。
 */
export function researchTaskItem(s: ResearchSummary): TaskItem {
  const active =
    s.status === 'preparing' || s.status === 'training' || s.status === 'evaluating' || s.status === 'deciding';
  /*
   * 待唤醒判定与 watchResearchStall 的停摆阈值同源（30 分钟）：非终态且
   * 无任何在飞任务（stallSince 在场）超过 30 分钟 = 靠哨兵周期性叫醒的
   * 静默期，与「真在跑」分开显示——停摆数日的会话不再伪装成运行中。
   */
  const stalled = active && !!s.stallSince && Date.now() - s.stallSince >= 30 * 60_000;
  return {
    id: s.id,
    type: 'research',
    /* 列表标题用短名（AI 在 create_research 时取）；旧会话缺省回落 goal */
    label: s.name || s.goal,
    /* 用户显式名：改名弹窗预填（无 name 的旧会话预填回落 label，不清空已取短名） */
    name: s.name,
    /* 标题翻译豁免判定：AI 取的短名（含旧数据无标记）参与翻译；用户改过名不翻 */
    nameTr: s.nameBy !== 'user',
    status: stalled ? 'IDLE' : active ? 'RUNNING' : 'DONE',
    createdAt: s.createdAt,
    runner: 'local',
    model: s.baseModel,
  };
}

/**
 * 研究会话列表（Research）。没有新建按钮——会话由对话里的 agent 经访谈
 * 收敛后 create_research 创建；页面的职责是可见（状态与迭代进度）、可停、可删。
 */
export function ResearchListPage() {
  const { t } = useT();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const trCtx = useTrCtx();
  /* 列表标题（AI 取的中文短名/旧会话回落 goal）显示层翻译：按原文键填
   * labelTr，搜索/改名预填/操作确认都跟界面语言走 */
  const nameTr = useTrMap(tasks.filter((x) => x.nameTr !== false).map((x) => x.label), trCtx);

  const refresh = useCallback(async () => {
    try {
      setTasks((await listResearch()).map(researchTaskItem));
    } catch {
      /* 后端暂不可达时保持上一帧列表 */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <TaskListPage
      module={MODULES.research}
      tasks={tasks.map((x) => ({ ...x, labelTr: nameTr.get(x.label) }))}
      options={{
        sourceLabel: t('rs.sourceModel'),
        onRefresh: refresh,
        onRename: async (id, name) => {
          /* 研究短名落盘；脚本列表的「研究名 · 脚本名」经 GET 实时查表自动跟随 */
          await updateResearch(id, { name });
          await refresh();
        },
        onStop: stopResearch,
        stopDesc: t('rs.stopDesc'),
        onDelete: deleteResearch,
        deleteDesc: t('rs.deleteDesc'),
      }}
    />
  );
}
