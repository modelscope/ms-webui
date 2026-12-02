import { useEffect, useState } from 'react';
import { Loader2, Play, RotateCw, X } from 'lucide-react';
import { cn } from 'cn';
import { Hint } from '@/components/Hint';
import { AiChatPanel } from '@/components/AiChatPanel';
import { EngineApprovalCard } from '@/components/EngineApprovalCard';
import { SegmentedControl } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { GraphEdge, GraphFrame, GraphNode } from './nodeTypes';
import { NODE_TYPES, nodeDefOf, nodeDisplayName, nodeLabel } from './nodeTypes';
import { OutputPreview, OutputPreviewDialog } from './OutputPreview';
import { ModelStructurePanel } from './ModelStructurePanel';

import type { AiAction, FlowMessage } from './aiAssist';
import { describeAction, nodeIntro, paramsOf, useFlowAiChat } from './aiAssist';
import { useT } from '@/i18n';
import type { MessageKey } from '@/i18n';

export type InspectorTab = 'params' | 'structure' | 'output' | 'ai';
type Tab = InspectorTab;

/**
 * 运行状态的说法和颜色。
 * 用 Tailwind 调色板里的 amber/emerald/red 而不是主题色：
 * 这几个是「跑得怎么样」的通用信号，跟品牌色换不换没关系。
 */
const STATUS: Record<GraphNode['status'], { text: MessageKey; tone: string }> = {
  idle: { text: 'wf.stIdle', tone: 'text-muted-foreground' },
  running: { text: 'task.running', tone: 'text-amber-500' },
  done: { text: 'task.done', tone: 'text-emerald-500' },
  failed: { text: 'task.failed', tone: 'text-red-500' },
};

/**
 * 节点检查面板。功能 1（看输出）和功能 2（问 AI）都落在这里。
 *
 * 三个 tab 的顺序是有意的：参数 → 输出 → 问 AI，
 * 正好是「我设了什么 → 它跑出了什么 → 这跟我想的不一样，帮我看看」这条路径。
 *
 * AI 会话由这个面板自己持有，切到别的节点就重置——
 * 问「这个参数为什么这么设」时，上一个节点的上下文留着只会误导。
 */
export function NodeInspector({
  node,
  nodes,
  edges,
  frames,
  presetLabel,
  running,
  submitting = false,
  confirmBeforeApply,
  tab,
  sessionId,
  onClose,
  onRun,
  onParamChange,
  onAction,
  onTabChange,
  onRename,
  baseConv,
  model,
  apiKey,
}: {
  node: GraphNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** 循环框：进 AI 上下文（与整图助手同会话，节点级提问也能提议进环） */
  frames?: GraphFrame[];
  presetLabel: string;
  running: boolean;
  /** 本节点的提交还在等会话回执（冷启动/图更新）：按钮转圈并禁点，
   * 与画布节点上的运行入口同一份反馈 */
  submitting?: boolean;
  confirmBeforeApply: boolean;
  /**
   * 开在哪一页。它由外面持有，而不是这里自己存一份再跟着 prop 同步——
   * 同一个东西两处各存一份，就会出现「点节点上的问 AI，面板却停在参数页」这种事。
   */
  tab: Tab;
  /** 常驻会话 id：输出页的 preview（lane 分页 + 拷贝）打这个会话；空 = 尚无会话 */
  sessionId?: string;
  onClose: () => void;
  onRun: (nodeId: string) => void;
  /**
   * 改参数。给的是下标而不是参数名——
   * traj_filter 那两个 drop_if 同名，按名字改会一次改掉两个。
   */
  onParamChange: (nodeId: string, index: number, value: string) => void;
  /** AI 提议被应用时上报。面板自己不改图 */
  onAction: (a: AiAction) => void;
  onTabChange: (t: Tab) => void;
  /** 改自定义组件名。空串 = 清除，显示回落类型默认名 */
  onRename: (nodeId: string, name: string) => void;
  /** 会话锚点（wf-<flowId>）：与整图助手同一会话同一列，节点级与整图级上下文互通 */
  baseConv: string;
  /** 当前模型 id（'' = 无可用模型，发送回落离线剧本）；与整图助手共用一列 */
  model: string;
  /** MS 默认模型的会话令牌（随回合提交鉴权）；models.json 条目不传 */
  apiKey?: string;
}) {
  const def = nodeDefOf(node) ?? NODE_TYPES[node.type];
  const { t } = useT();

  const active: Tab = tab === 'structure' && node.type !== 'model' ? 'params' : tab;

  const [draft, setDraft] = useState('');
  /* 输出预览的大窗：内容与内嵌版同一个组件，只是舞台更大 */
  const [previewOpen, setPreviewOpen] = useState(false);

  /*
   * 引擎式会话（与整图抽屉同一 hook 同一列）：回合由 server 引擎执行，
   * 节点级上下文经 ctx().node 点名。面板自己持会话内消息 state，切节点重置
   * ——问「这个参数为什么这么设」时，上一个节点的上下文留着只会误导。
   */
  const { messages, setMessages, streaming, send, stop, approvals, engineAlways, setEngineAlways, resolveEngineApproval } =
    useFlowAiChat({
      baseConv,
      model,
      apiKey,
      ctx: () => ({ node, nodes, edges, frames, presetLabel, running }),
      t,
      onControl: () => undefined,
      confirmBeforeApply,
      onAction,
    });

  // 换节点才重开会话。只认 node.id：拖动节点位置、切 tab 都不该把对话清掉
  useEffect(() => {
    setMessages([nodeIntro(node, { node, nodes, edges, presetLabel, running }, t)]);
    setDraft('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const params = paramsOf(node);
  /*
   * 分区渲染：带 group 的连续参数聚成一节、共用一个小标题。
   * 分区本身是定义在节点类型上的（主链 / 旋钮 / 观察），这里只负责把它画出来。
   */
  const sections: { name: MessageKey | ''; items: { p: (typeof params)[number]; i: number }[] }[] = [];
  params.forEach((p, i) => {
    const name = p.group ?? '';
    if (sections.length === 0 || sections[sections.length - 1].name !== name) {
      sections.push({ name, items: [] });
    }
    sections[sections.length - 1].items.push({ p, i });
  });

  const sendNow = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void send(text);
  };

  const handleAction = (msgId: string, index: number, next: 'applied' | 'ignored') => {
    const msg = messages.find((m) => m.id === msgId);
    const action = msg?.actions?.[index];
    if (next === 'applied' && action) onAction(action);
    setMessages((ms) =>
      ms.map((m) =>
        m.id === msgId
          ? { ...m, states: m.states?.map((s, i) => (i === index ? next : s)) }
          : m,
      ),
    );
  };

  const tabs = [
    { label: t('wf.tabParams'), value: 'params' },
    ...(node.type === 'model' ? [{ label: t('wf.tabStructure'), value: 'structure' }] : []),
    { label: t('wf.tabOutput'), value: 'output' },
    { label: t('wf.tabAi'), value: 'ai' },
  ];

  const status = STATUS[node.status];

  return (
    <div className={cn(
      'bg-background border-border flex h-full flex-none flex-col border-s',
      active === 'structure' ? 'w-[560px] max-w-[65vw]' : 'w-87',
    )}>
      {/* 头部：节点是谁 + 现在什么状态 */}
      <div className="border-border/60 border-b px-3 pt-3 pb-2.5">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex size-5.5 flex-none items-center justify-center rounded-[7px] text-white [&>svg]:size-3.5"
            style={{ background: def.color }}
          >
            {def.icon}
          </span>
          <span className="text-foreground min-w-0 flex-1 truncate text-sm font-semibold">
            {nodeDisplayName(node, def, t)}
          </span>
          <Button variant="ghost" size="icon" className="size-7" onClick={onClose}>
            <X />
          </Button>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <span className={cn('inline-flex items-center gap-1.5 text-xs', status.tone)}>
            {/* bg-current：点跟着文字同色，状态色只写一处 */}
            <span className="size-1.5 rounded-full bg-current" />
            {t(status.text)}
          </span>
          {/*
            所有节点都能单独跑。声明式节点（模型、优化器）跑一次的意思是
            「把它准备好」——加载权重、把生效配置定下来，这也是有输出可看的。
          */}
          <Hint
            title={
              def.runnable
                ? undefined
                : t('wf.declaredRunHint')
            }
          >
            <Button
              size="sm"
              variant={node.status === 'done' ? 'outline' : 'default'}
              className="ms-auto h-7 text-xs"
              disabled={node.status === 'running' || submitting}
              onClick={() => onRun(node.id)}
            >
              {node.status === 'running' || submitting ? (
                <Loader2 className="animate-spin" />
              ) : node.status === 'idle' ? (
                <Play />
              ) : (
                <RotateCw />
              )}
              {node.status === 'running' || submitting ? t('task.running') : node.status === 'idle' ? t('wf.runBtn') : t('wf.rerunBtn')}
            </Button>
          </Hint>
        </div>
      </div>

      <div className="px-3 pt-2.5">
        <SegmentedControl block value={active} onChange={(v) => onTabChange(v as Tab)} options={tabs} />
      </div>

      {active === 'params' && (
        <div className="min-h-0 flex-1 overflow-auto px-3 pt-3 pb-4">
          {/* 自定义组件名：无参数的声明式节点也要能改，所以放在两分支之前 */}
          <label className="mb-3.5 block">
            <span className="text-muted-foreground mb-1 block text-xs">{t('wf.nodeName')}</span>
            <Input
              className="h-8"
              value={node.name ?? ''}
              placeholder={nodeLabel(def, t)}
              onChange={(e) => onRename(node.id, e.target.value)}
            />
            <span className="text-muted-foreground/70 mt-1 block text-[11px]">{t('wf.nodeNameHint')}</span>
          </label>
          {params.length === 0 ? (
            <EmptyHint>{t('wf.noParams')}</EmptyHint>
          ) : (
            <div className="flex flex-col gap-3.5">
              {sections.map((s, si) => (
                <div key={si} className="flex flex-col gap-2.5">
                  {s.name && (
                    <div className="text-muted-foreground/80 border-b border-b-border/60 pb-1 text-[11px] font-medium tracking-wide">
                      {t(s.name)}
                    </div>
                  )}
                  {s.items.map(({ p, i }) => (
                    <label key={`${p.label}-${i}`} className="block">
                      <span className="text-muted-foreground mb-1 block text-xs">{p.label}</span>
                      {p.ptype === 'dict' || p.ptype === 'list' ? (
                        /* JSON 参数（编码配置、生成配置这类）给多行编辑：
                         * 单行输入框里改 JSON 是反人类操作，system 定制也走这里 */
                        <Textarea
                          className="min-h-[64px] resize-y font-mono text-[11.5px]"
                          value={p.value}
                          onChange={(e) => onParamChange(node.id, i, e.target.value)}
                        />
                      ) : p.options?.length ? (
                        /* registry 声明了枚举的参数（数据格式、损失 kind、估计器…）给下拉：
                         * 手敲字面量既容易拼错，也看不出有哪些合法值 */
                        <Select
                          value={p.value}
                          onValueChange={(v) => onParamChange(node.id, i, v)}
                        >
                          <SelectTrigger className="h-8 w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {p.options.map((o) => (
                              <SelectItem key={o} value={o}>
                                {o}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          className="h-8"
                          value={p.value}
                          onChange={(e) => onParamChange(node.id, i, e.target.value)}
                        />
                      )}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
          {def.hint && (
            <div className="bg-secondary text-muted-foreground mt-3.5 rounded-[10px] px-3 py-2.5 text-xs leading-[19px]">
              {t(def.hint)}
            </div>
          )}
        </div>
      )}

      {active === 'structure' && <ModelStructurePanel node={node} />}

      {active === 'output' && (
        <div className="flex min-h-0 flex-1 flex-col px-3 pt-3 pb-4">
          {node.status === 'running' && (
            <div className="text-muted-foreground flex items-center justify-center gap-1.5 py-5 text-xs">
              <Loader2 className="size-3.5 animate-spin" /> {t('wf.runningOutput')}
            </div>
          )}
          {/* 输出的真相源是会话 preview 通道，不是节点灯：会话恢复（刷新/
             重进）后 nodesDone 只含最近一次 run 的节点，其余灯回到 idle，
             拿灯当门槛会把恢复会话里明明可物化的输出挡成「还没跑过」。
             放行 idle（含 failed）交给 preview 自己回答——没跑过/没产出
             的节点 preview 报错，面板原样显示错误。 */}
          {node.status !== 'running' && !sessionId && (
            <EmptyHint>{t('wf.noOutputHint')}</EmptyHint>
          )}
          {node.status !== 'running' && sessionId && (
            <OutputPreview
              sessionId={sessionId}
              nodeId={node.id}
              node={node}
              onPopup={() => setPreviewOpen(true)}
            />
          )}
        </div>
      )}

      {active === 'ai' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <AiChatPanel
            messages={messages}
            describe={(a) => describeAction(a, nodes, t)}
            draft={draft}
            onDraftChange={setDraft}
            onSend={sendNow}
            onStop={streaming ? stop : undefined}
            onAction={handleAction}
            confirmBeforeApply={confirmBeforeApply}
            accent={def.color}
            suggestions={suggestionsFor(node.type).map((s) => t(s))}
            placeholder={t('wf.aiPlaceholder', { label: nodeDisplayName(node, def, t) })}
          />
          {/* 引擎回合挂起的审批（flow_control 等）：决定后引擎恢复回合 */}
          {approvals.map((a) => (
            <EngineApprovalCard
              key={a.id}
              approval={a}
              checked={engineAlways[a.id] === true}
              onCheck={(v) => setEngineAlways((prev) => ({ ...prev, [a.id]: v }))}
              onResolve={resolveEngineApproval}
            />
          ))}
        </div>
      )}
      {sessionId && (
        <OutputPreviewDialog
          sessionId={sessionId}
          nodeId={node.id}
          node={node}
          nodeLabel={nodeDisplayName(node, def, t)}
          open={previewOpen}
          onOpenChange={setPreviewOpen}
        />
      )}
    </div>
  );
}

/** 空状态就一行字。这里的空是「还没到时候」，不值得画一张插图去强调 */
function EmptyHint({ children }: { children: React.ReactNode }) {
  return <div className="text-muted-foreground py-6 text-center text-xs">{children}</div>;
}

/** 按节点类型给几个像样的追问。问不出问题的时候，这几个按钮就是入口 */
function suggestionsFor(type: string): MessageKey[] {
  if (type === 'train_step') return ['wf.sugOom', 'wf.sugSlow', 'wf.sugLr'];
  if (type === 'streaming_driver') return ['wf.sugStaleness', 'wf.sugRewardWire', 'wf.sugBatchFill'];
  if (type === 'advantage') return ['wf.sugGae', 'wf.sugQuad', 'wf.sugTeacherWire'];
  if (type === 'select') return ['wf.sugSelect', 'wf.sugSurvivors'];
  if (type === 'rollout' || type === 'generate') return ['wf.sugSlow', 'wf.sugTurns'];
  return ['wf.sugWhatIs', 'wf.sugHowToTune'];
}
