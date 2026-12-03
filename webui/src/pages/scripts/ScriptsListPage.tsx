import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TaskListPage } from '@/components/TaskListPage';
import { MODULES } from '@/theme/modules';
import { PageAssistant } from '@/components/PageAssistant';
import { useSettings } from '@/settings/SettingsContext';
import { mapTaskStatus, type TaskItem } from '@/mock/types';
import { listScripts, renameScript, setScriptSaved, stopScript, type ScriptTaskInfo } from '@/api/scripts';
import { useTrCtx, useTrMap } from '@/hooks/useTrCtx';
import { renameRecent } from '@/store/recent';
import { useT } from '@/i18n';

/** 后端脚本状态 -> 列表页任务状态；stopped 也是终态 */
function toTaskItem(t: ScriptTaskInfo): TaskItem {
  const status = mapTaskStatus(t.status);
  /*
   * 主行命名（用户语义）：研究产生 = 研究名 · 脚本名；用户导入+命名 = 用户
   * 命名 · 脚本名；未命名 = 裸脚本名。副行（model 位）始终是完整工作空间
   * 路径——目录结构一目了然，搜索过滤主副两来源都覆盖。
   */
  const fileName = t.script.split('/').pop() || t.script;
  const named = t.name ?? t.researchName;
  return {
    id: t.id,
    type: 'scripts',
    label: named ? `${named} · ${fileName}` : fileName,
    /* 用户显式名（server 返回；改名弹窗预填用它，不含派生的「· 文件名」后缀） */
    name: t.name,
    /* 标题翻译豁免判定：named 是用户显式命名（t.name）一律不翻；named 是研究
     * 名时按来源（researchNameBy）——AI 取的翻、用户改的不翻 */
    nameTr: t.name ? false : t.researchNameBy !== 'user',
    status,
    createdAt: t.startedAt,
    runner: 'local',
    model: t.script,
  };
}

/**
 * 脚本任务列表：首页 agent 的 run_script 启动的后台脚本（前处理/数据分析），
 * 2s 轮询。新建页承接「已有脚本再跑/换参跑」（写新脚本在对话里找 agent）。
 */
export function ScriptsListPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  /* 页面 AI 助手：任务管理工具（列出/停止/删除/重命名），入口在页头 Bot 按钮 */
  const [assistantOpen, setAssistantOpen] = useState(false);
  const { settings } = useSettings();
  /* 原始任务表：重跑要从这里拿 script/args（TaskListPage 回调只给 id） */
  const [raw, setRaw] = useState<ScriptTaskInfo[]>([]);
  const trCtx = useTrCtx();
  /* 主行命名（研究名/用户命名 · 脚本名）显示层翻译：整串 label 按原文键
   * 翻（协议保留文件名/参数），搜索/预填/确认弹窗都跟界面语言走 */
  const nameTr = useTrMap(tasks.filter((x) => x.nameTr !== false).map((x) => x.label), trCtx);

  const refresh = useCallback(async () => {
    try {
      const list = await listScripts();
      /* 侧栏脚本列表 = 用户勾选保存的（运行中的任务也可勾选保存，结束后保留）；
       * 未保存任务只在研究详情脚本面板可见（那里是勾选保存的入口）。 */
      const visible = list.filter((x) => x.saved === true);
      setRaw(visible);
      setTasks(visible.map(toTaskItem));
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
    <>
      <TaskListPage
        module={MODULES.scripts}
        tasks={tasks.map((x) => ({ ...x, labelTr: nameTr.get(x.label) }))}
        onAssistant={() => setAssistantOpen(true)}
        options={{
          sourceLabel: t('sc.script'),
          createText: t('sc.newScript'),
          emptyText: t('sc.emptySaved'),
          rerunLabel: t('sc.run'),
          onRefresh: refresh,
          /* 重跑改为进新建页预填原任务参数（?from= 链）：可改参数再启动，不再一键直跑 */
          onRerun: async (id) => {
            navigate(`/scripts/new?from=${encodeURIComponent(id)}`);
          },
          onRename: async (id, name) => {
            await renameScript(id, name);
            /* 侧栏「最近」存的是启动时的标签快照，改名后同步跟手 */
            renameRecent(`scripts:${id}`, name);
            await refresh();
          },
          onStop: async (id) => {
            await stopScript(id);
            await new Promise((r) => setTimeout(r, 1000));
            await refresh();
          },
          /* 删除 = 取消保存：任务从列表消失，记录与日志留盘（research 关联的可
           * 在研究面板重新勾选）；server 三处同步（内存/history/meta）重启不复活 */
          onDelete: async (id) => {
            await setScriptSaved(id, false);
            await refresh();
          },
          deleteDesc: t('sc.removeSavedDesc'),
        }}
      />
      <PageAssistant
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        module={MODULES.scripts.key}
        toolNames={['task:script']}
        confirmBeforeApply={settings.aiConfirmBeforeApply}
      />
    </>
  );
}
