/**
 * 部署并行规划弹窗（训练 ParallelPlanner 的部署版，展示形态一致）：
 * 部署只有一组卡——TP/PP 步进器（上限吃声明卡数，TP×PP ≤ 卡数，余量自动
 * 构成隐式数据并行副本）、EP 布尔开关（MoE 专家并行，旗标随引擎映射）；
 * 右侧 SVG 卡连接拓扑（TP 互联线、PP 流水箭头、副本边界虚线）。弹窗内
 * 草稿态：确认写回表单，取消/关闭还原；引擎切换与页面表单同步。
 */
import { useState } from 'react';
import { Cpu } from 'lucide-react';
import { useT } from '@/i18n';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/FormField';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

/** 部署并行度抽象值：TP/PP 数字（>1 生效）、EP 布尔（MoE 专家并行） */
export type ParallelValue = { tp: number; pp: number; ep: boolean };

/* ---------- 小步进器（维度行内调节，与训练规划器同形态） ---------- */

function DimStepper({
  label, value, max, disabled, title, onChange,
}: {
  label: string;
  value: number;
  max: number;
  disabled?: boolean;
  title?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-1" title={title}>
      <span className={`w-12 font-mono text-[11px] ${disabled ? 'text-muted-foreground/40 line-through' : 'text-muted-foreground'}`}>{label}</span>
      <Button
        variant="outline" size="sm" className="h-5 w-5 p-0" disabled={disabled || value <= 1}
        onClick={() => onChange(value - 1)}
      >−</Button>
      <span className={`w-7 rounded border py-0 text-center font-mono text-[12px] ${disabled ? 'bg-muted/30 border-border/40 text-muted-foreground/40' : 'bg-muted/60 border-border/60'}`}>{value}</span>
      <Button
        variant="outline" size="sm" className="h-5 w-5 p-0" disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >+</Button>
    </div>
  );
}

/* ---------- SVG 卡连接拓扑（部署单组）：TP 互联线 + PP 流水箭头 ---------- */

const CARD_W = 46;
const CARD_H = 30;
const CARD_GAP = 10;

/* SVG 文本宽估算（无 DOM 测量）：中文/全角 ≈1em、ASCII ≈0.55em（与训练版同法） */
const estTextW = (s: string, size: number): number =>
  [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0xff ? size : size * 0.55), 0);

function DeployTopology({ tp, pp, ep, n, cards, totalCards, color }: {
  tp: number;
  pp: number;
  ep: boolean;
  /** 声明卡数（TP×PP world 之外的多余卡 = 隐式数据并行副本） */
  n: number;
  /** 本机勾选卡号（CUDA_VISIBLE_DEVICES 顺序即 rank 顺序）；集群为空显示 rank */
  cards: number[];
  totalCards: number;
  color: string;
}) {
  const { t } = useT();
  const world = tp * pp;
  const drep = world > 0 ? Math.floor(n / world) : 0;
  /* 行说明文案：渲染与标签列估宽共用同一函数，保证所见即所测 */
  const note = `${t('planner.rowCards', { n })}${tp > 1 ? ` · tp${tp}` : ''}${pp > 1 ? ` ×pp${pp}` : ''}${ep ? ' · ep' : ''}`;
  const labelW = Math.max(estTextW(note, 10) + 20, 110);
  /* 图例：单行整体水平居中，各项按文案宽累积排布（与训练版同法） */
  const legMarks = [18, 6];
  const legTexts = [t('planner.legendTp'), t('planner.legendPp')];
  const legX: number[] = [];
  let legCursor = 0;
  for (let i = 0; i < legMarks.length; i++) {
    legX.push(legCursor);
    legCursor += legMarks[i] + 4 + estTextW(legTexts[i], 9) + (i < legMarks.length - 1 ? 14 : 0);
  }
  const width = Math.max(Math.max(n, 1) * (CARD_W + CARD_GAP) + labelW + 12, legCursor + 16);
  const height = CARD_H + 52;
  return (
    /*
     * 固定像素渲染（width/height = viewBox 尺寸），不用 w-full 等比缩放：
     * 缩放会让标注字随卡数变大变小，固定后字永远是真实大小，宽了走容器的
     * overflow-x 滚动（与训练版同法）。
     */
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      <g>
        <rect x={labelW - 4} y={6} width={Math.max(n, 1) * (CARD_W + CARD_GAP) - CARD_GAP + 8} height={CARD_H + 16} rx={8}
          fill={color + '14'} stroke={color} strokeWidth={1.2} />
        <text x={8} y={22} className="fill-foreground" style={{ fontSize: 11, fontWeight: 600 }}>{note}</text>
        {Array.from({ length: n }, (_, i) => {
          const x = labelW + i * (CARD_W + CARD_GAP);
          const cardNo = cards.length > i ? cards[i] : null;
          const sub = drep > 1 && i < world * drep ? `d${Math.floor(i / world)}` : '';
          return (
            <g key={i}>
              {/* 隐式数据并行副本边界（虚竖线）：TP×PP world 放不满声明卡数时，多余卡按副本分组 */}
              {drep > 1 && i > 0 && i % world === 0 && (
                <line x1={x - CARD_GAP / 2} y1={-2} x2={x - CARD_GAP / 2} y2={CARD_H + 10}
                  stroke="currentColor" strokeDasharray="3 3" strokeWidth={1} opacity={0.25} />
              )}
              <rect x={x} y={8} width={CARD_W} height={CARD_H} rx={4}
                fill={color + '33'} stroke={color} strokeWidth={1} />
              <text x={x + CARD_W / 2} y={8 + CARD_H / 2 - (sub ? 4 : 2)} textAnchor="middle" className="fill-foreground" style={{ fontSize: 10, fontWeight: 600 }}>
                {cardNo !== null ? t('planner.cardLabel', { no: cardNo }) : `r${i}`}
              </text>
              {sub && (
                <text x={x + CARD_W / 2} y={8 + CARD_H / 2 + 7} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 7 }}>{sub}</text>
              )}
              {/* TP 组内互联线：tp 最内分组，跨段/跨副本不画 */}
              {tp > 1 && (i + 1) % tp !== 0 && i < n - 1 && (
                <line x1={x + CARD_W} y1={8 + CARD_H / 2} x2={x + CARD_W + CARD_GAP} y2={8 + CARD_H / 2} stroke={color} strokeWidth={1.6} />
              )}
              {/* PP 流水箭头：段宽 = tp，段尾且非副本尾处画 */}
              {pp > 1 && (i + 1) % tp === 0 && (i + 1) % world !== 0 && i < n - 1 && (
                <path d={`M ${x + CARD_W + 2} ${8 + CARD_H / 2} l 6 -3 l 0 6 z`} fill={color} />
              )}
            </g>
          );
        })}
      </g>
      {n > 0 && totalCards > n && (
        <g>
          <rect x={labelW + n * (CARD_W + CARD_GAP)} y={8} width={(totalCards - n) * (CARD_W + CARD_GAP) - CARD_GAP} height={CARD_H} rx={4}
            fill="none" stroke="currentColor" strokeDasharray="4 3" opacity={0.3} />
          <text x={labelW + n * (CARD_W + CARD_GAP) + 12} y={28} className="fill-muted-foreground" style={{ fontSize: 10 }}>
            {t('planner.unassigned', { n: totalCards - n })}
          </text>
        </g>
      )}
      {/* 图例：单行整体水平居中（x 居中、y 贴底） */}
      <g transform={`translate(${(width - legCursor) / 2}, ${height - 14})`}>
        <line x1={legX[0]} y1={0} x2={legX[0] + legMarks[0]} y2={0} stroke="currentColor" strokeWidth={1.6} opacity={0.6} />
        <text x={legX[0] + legMarks[0] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[0]}</text>
        <path d={`M ${legX[1]} -3 l ${legMarks[1]} -3 l 0 6 z`} fill="currentColor" opacity={0.6} />
        <text x={legX[1] + legMarks[1] + 4} y={3} className="fill-muted-foreground" style={{ fontSize: 9 }}>{legTexts[1]}</text>
      </g>
    </svg>
  );
}

/* ---------- 部署并行规划弹窗 ---------- */

const PLANNER_COLOR = '#3b82f6';

/* TP 步进上限吃声明卡数；pp 上限跟随 tp（TP×PP ≤ 卡数） */
const ppMaxOf = (n: number, tp: number): number => Math.max(1, Math.floor(n / Math.max(1, tp)));

/* tp 变化时 pp 自动吸收（自动 worldsize，与训练版同思想）：从上限往下找第一个
 * 能整除 n 的段数（n % (tp×pp) = 0 才组得满完整副本），找不到回落 1——
 * 不整除组合不再硬拦，交由弹窗内告警与确认门禁提示 */
const ppFor = (n: number, tp: number): number => {
  for (let p = ppMaxOf(n, tp); p > 1; p--) {
    if (n % (tp * p) === 0) return p;
  }
  return 1;
};

export function ParallelPlanner({
  model,
  engine,
  onEngineChange,
  value,
  onChange,
  cards,
  nproc,
  totalCards,
}: {
  model: string;
  engine: string;
  /** 引擎切换：与页面表单的引擎选择同步（弹窗内可改，旗标名随引擎映射） */
  onEngineChange: (e: string) => void;
  value: ParallelValue;
  onChange: (v: ParallelValue) => void;
  /** 本机勾选卡号（CUDA_VISIBLE_DEVICES 顺序即 rank 顺序）；集群为空显示 rank */
  cards: number[];
  /** 声明卡数（本机勾选数或集群声明数）：步进上限与拓扑行卡数 */
  nproc: number;
  /** 本机探测总卡数：拓扑显示未分配余量；缺省不显示 */
  totalCards?: number;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  /* 草稿态：开弹窗时快照，所有调节只改草稿——确认才写回表单，取消/关闭即还原 */
  const [draft, setDraft] = useState<ParallelValue>(value);
  const handleOpenChange = (next: boolean): void => {
    if (next) setDraft({ ...value });
    setOpen(next);
  };
  const n = Math.max(0, nproc);
  /* 旗标预览：与 api/deploy.ts parallelFlags 同源映射（展示用 · 连接） */
  const m = engine === 'vllm'
    ? { tp: '--vllm_tensor_parallel_size', pp: '--vllm_pipeline_parallel_size', ep: '--vllm_enable_expert_parallel' }
    : { tp: '--sglang_tp_size', pp: '--sglang_pp_size', ep: '--sglang_enable_ep_moe' };
  const flagParts = [
    ...(draft.tp > 1 ? [`${m.tp} ${draft.tp}`] : []),
    ...(draft.pp > 1 ? [`${m.pp} ${draft.pp}`] : []),
    ...(draft.ep ? [`${m.ep} true`] : []),
  ];
  const flagText = flagParts.join(' · ') || t('dp.plannerFlagsNone');
  const world = draft.tp * draft.pp;
  const drep = world > 0 ? Math.floor(n / world) : 0;
  /* 放不满告警：world 不整除卡数时组不成完整副本（引擎侧无效配置），禁确认 */
  const remainder = n > 0 && world > 0 && n % world !== 0 ? n % world : 0;
  const commit = (): void => {
    onChange(draft);
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-[12px]">
          <Cpu className="size-3.5" /> {t('dp.plannerTrigger')}
          {(value.tp > 1 || value.pp > 1 || value.ep) && (
            <span className="font-mono text-[10px] text-muted-foreground">
              {value.tp > 1 ? `tp${value.tp}` : ''}{value.pp > 1 ? ` · pp${value.pp}` : ''}{value.ep ? ' · ep' : ''}
            </span>
          )}
        </Button>
      </DialogTrigger>
      {/* sm: 变体必须显式覆盖（基类 sm:max-w-lg 与 max-w-* 不同断点，cn 不会互相顶掉），
          否则桌面端弹窗被钉在 32rem 宽，内容撑破背景框（与训练版同款注释） */}
      <DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto sm:max-w-6xl">
        <DialogHeader>
<DialogTitle>
            {model.trim()
              ? t('planner.title', { model: model.trim().split('/').pop() || '' })
              : t('planner.titlePlain')}
          </DialogTitle>
          <DialogDescription>{t('dp.plannerDesc')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {/* 引擎切换（与页面表单同步）：旗标名随引擎映射 */}
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              value={engine}
              onChange={onEngineChange}
              options={[
                { value: 'vllm', label: 'vLLM' },
                { value: 'sglang', label: 'SGLang' },
              ]}
            />
            <span className="text-muted-foreground text-[11px]">{t('dp.parallelHint')}</span>
          </div>

          {/* 主体两栏：左为调节区、右为卡连接拓扑（窄屏退化为堆叠） */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* 部署服务单组调节区 */}
            <div className="min-w-0 space-y-2.5">
              <div className="border-border/60 rounded-lg border p-3" style={{ borderLeft: `3px solid ${PLANNER_COLOR}` }}>
                {/* 头部单行自适应：左为组名 + 卡数，右侧旗标预览（超长截断、悬停看全文） */}
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-[13px] font-semibold">{t('dp.plannerGroup')}</span>
                    <span className="text-muted-foreground text-[11px]">{t('planner.cardsPerGroup', { n })}</span>
                  </div>
                  <code className="bg-muted/60 min-w-0 truncate rounded px-1.5 py-0.5 font-mono text-[11px]" title={flagText}>{flagText}</code>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-x-3">
                  {/* tp 步进上限 = 卡数；tp 变大时 pp 自动收敛（TP×PP ≤ 卡数） */}
                  <DimStepper
                    label="tp"
                    value={draft.tp}
                    max={Math.max(1, n)}
                    onChange={(v) => setDraft({ ...draft, tp: v, pp: ppFor(n, v) })}
                    title="vllm_tensor_parallel_size / sglang_tp_size"
                  />
                  <DimStepper
                    label="pp"
                    value={draft.pp}
                    max={ppMaxOf(n, draft.tp)}
                    onChange={(v) => setDraft({ ...draft, pp: v })}
                    title="vllm_pipeline_parallel_size / sglang_pp_size"
                  />
                  {/* EP 布尔维度：MoE 专家并行，不改变卡拓扑（行说明与旗标体现） */}
                  <div className="flex items-center gap-1" title={t('dp.parallelEp')}>
                    <span className="w-12 font-mono text-[11px] text-muted-foreground">ep</span>
                    <Switch checked={draft.ep} onCheckedChange={(v) => setDraft({ ...draft, ep: v })} />
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {n > 0 ? (
                    <>
                      {t('dp.plannerWorld', { tp: draft.tp, pp: draft.pp, world, cards: n })}
                      {drep > 1 && <> · {t('dp.plannerReplicas', { n: drep })}</>}
                    </>
                  ) : t('dp.plannerNoCards')}
                </p>
                {remainder > 0 && (
                  <p className="mt-0.5 text-[11px] font-medium text-destructive">
                    {t('dp.plannerWorldRemainder', { world, cards: n, rem: remainder })}
                  </p>
                )}
              </div>
            </div>

            {/* SVG 卡连接拓扑（容器内横向滚动）：吃草稿值与卡号清单 */}
            <div className="min-w-0">
              <div className="text-muted-foreground mb-1 text-[11px] font-medium tracking-[0.08em] uppercase">{t('planner.topologyTitle')}</div>
              <div className="bg-muted/30 overflow-x-auto rounded-lg border p-2">
                <DeployTopology tp={draft.tp} pp={draft.pp} ep={draft.ep} n={n} cards={cards} totalCards={Math.max(0, totalCards ?? 0)} color={PLANNER_COLOR} />
              </div>
            </div>
          </div>

          {/* 确认 / 取消：草稿写回表单或还原（Esc / 右上角关闭同取消） */}
          <div className="border-border/60 flex items-center justify-end gap-2 border-t pt-3">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>{t('planner.cancelBtn')}</Button>
            <Button size="sm" disabled={remainder > 0} onClick={commit}>{t('planner.confirmBtn')}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
