import { memo, useEffect, useRef } from 'react';
import { cn } from 'cn';
import { contentHeight } from '@/layout/metrics';

/**
 * 日志视图。真实实现是按字节 offset 增量拉 output.log（SSE），
 * 这里只渲染给定的行数组，滚动与着色逻辑先定下来。
 *
 * 着色改成取 --state-* 和 --chart-*：原来四个色值是写死的十六进制，
 * 深色模式下 ERROR 那个红会发暗、行号那个 #c9d1d9 会白得刺眼。
 * 走变量之后深浅两套自动成立。
 */
export function LogViewer({
  lines,
  follow = true,
  /* 192px 是详情页自己的页头和 Tab 条；底部 tips 条开关时高度自动跟着变 */
  height = contentHeight(192),
  id,
  className,
}: {
  lines: string[];
  follow?: boolean;
  height?: string | number;
  /** 根元素锚点 id：列表入口带 #log hash 跳进来时 scrollIntoView 用 */
  id?: string;
  /** 追加到根元素，如 scroll-mt-*（滚动定位时给上方 tab 条留位） */
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  /*
   * stick-to-bottom：无条件跟随的话，日志高频追加时用户一上划就被拽回底部，
   * 历史根本看不了。解除判定用 scrollTop 变小（用户上划），恢复判定用距底
   * 24px 内——不能用「不在底部」当解除条件：内容追加触发的 scroll 事件里
   * scrollTop 不动、scrollHeight 变大，会被误判成用户离开了底部。
   *
   * 两个判定有先后：贴底必须先看。beginRun 会把日志整体替换成 1 行占位，
   * DOM 缩水让浏览器把 scrollTop clamp 回 0——这个 clamp 也派 scroll 事件，
   * 若先看「scrollTop 变小」就会把跟随误解除，之后真正追加时再也不拉底
   * （表现为日志永远停在顶上）。贴底优先则 clamp 场景照样算跟随。
   */
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    const prev = lastTopRef.current;
    lastTopRef.current = el.scrollTop;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) {
      stickRef.current = true;
    } else if (el.scrollTop < prev - 1) {
      stickRef.current = false;
    }
  };

  useEffect(() => {
    if (follow && stickRef.current && boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight;
    }
  }, [lines, follow]);

  return (
    <div
      ref={boxRef}
      onScroll={onScroll}
      id={id}
      className={cn(
        'bg-muted border-border overflow-auto border py-3 font-mono text-[12.5px] leading-5',
        className,
      )}
      style={{ height }}
    >
      {lines.map((line, i) => <LogLine key={i} line={line} number={i + 1} />)}
    </div>
  );
}

// 追加日志不重新着色历史行；主题仍由 CSS 变量实时切换。
const LogLine = memo(function LogLine({ line, number }: { line: string; number: number }) {
  return (
    <div className="flex px-3.5 whitespace-pre-wrap break-all">
      <span className="text-muted-foreground/60 w-10 flex-none pr-3.5 text-right select-none tabular">{number}</span>
      <span style={{ color: colorOf(line) }}>{line}</span>
    </div>
  );
});

/** ERROR 先于 WARN，时间戳最后判断；workflow 节段仍优先突出。 */
function colorOf(line: string): string {
  if (line.startsWith('[workflow]')) return 'var(--chart-2)';
  if (/\b(ERROR|Traceback|CUDA out of memory|FAILED)\b/.test(line) || line.includes('运行失败')) return 'var(--state-failed)';
  if (/\bWARN(ING)?\b/.test(line)) return 'var(--state-paused)';
  if (line.startsWith('{')) return 'var(--chart-3)';
  if (/^\[\d{4}-/.test(line) || line.includes('run.sh')) return 'var(--muted-foreground)';
  return 'var(--foreground)';
}
