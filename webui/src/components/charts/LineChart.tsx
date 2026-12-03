import { useId } from 'react';
import { neutral } from '@/theme/theme';

/**
 * 极简折线图。刻意不引图表库：原型阶段只要能看出趋势，
 * 后续要换 echarts 只替换这一个组件，调用方 props 不变。
 */
export function LineChart({
  points,
  color,
  height = 240,
  yLabel,
  xLabel = 'step',
  thresholdY,
  thresholdLabel,
  xInteger,
}: {
  points: Array<{ x: number; y: number }>;
  color: string;
  height?: number;
  yLabel?: string;
  xLabel?: string;
  /** 目标线（如研究达标阈值）：并入 y 域保证可见，虚线横线 + 端点标签 */
  thresholdY?: number;
  thresholdLabel?: string;
  /** x 为离散整数（轮次/步数）时传 true：整数步长刻度落在数据点上，不再均匀近似错位 */
  xInteger?: boolean;
}) {
  const W = 720;
  const H = height;
  const pad = { top: 16, right: 16, bottom: 28, left: 48 };
  /**
   * 渐变的 id 必须是 useId 算出来的，不能拿颜色拼。
   *
   * 原来写的是 `grad-${color.replace('#','')}`，在色值是十六进制时没问题；
   * 但现在色值是 var(--chart-1) 这种 CSS 函数，id 就变成了 grad-var(--chart-1)，
   * fill="url(#grad-var(--chart-1))" 引用不到任何节点——SVG 里 fill 引用失败会退回初始值
   * 也就是纯黑，于是整张图被填成一块黑疴。这类错误 tsc 和 build 都查不出来。
   */
  const gradId = `chart-grad-${useId().replace(/:/g, '')}`;

  if (points.length === 0) return null;

  const xs = points.map((p) => p.x);
  /* 阈值线并入 y 域：线永远落在图内（分数远低于阈值时曲线压扁但目标可见） */
  const ys = points.map((p) => p.y).concat(thresholdY !== undefined ? [thresholdY] : []);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const yPad = (yMax - yMin) * 0.12 || 0.1;

  const sx = (x: number) =>
    pad.left + ((x - xMin) / (xMax - xMin || 1)) * (W - pad.left - pad.right);
  const sy = (y: number) =>
    H - pad.bottom - ((y - (yMin - yPad)) / (yMax + yPad - (yMin - yPad) || 1)) * (H - pad.top - pad.bottom);

  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x)},${sy(p.y)}`).join(' ');
  const area = `${path} L${sx(xMax)},${H - pad.bottom} L${sx(xMin)},${H - pad.bottom} Z`;

  /*
   * y 轴漂亮刻度：步长圆整到 1/2/5×10ⁿ，刻度落在整网格上——粒度粗、值干净，
   * 显示精度由圆整后的步长决定，相邻刻度不会撞成同一个值（旧行为：五等分均分
   * 刻度 + 固定两位小数，窄域时步长 < 0.01 相邻刻度同撞成「0.49」）。
   */
  const rawYStep = (yMax + yPad - (yMin - yPad)) / 4;
  const yMag = Math.pow(10, Math.floor(Math.log10(rawYStep)));
  const yNorm = rawYStep / yMag;
  const yStep = (yNorm <= 1 ? 1 : yNorm <= 2 ? 2 : yNorm <= 5 ? 5 : 10) * yMag;
  const yDecimals = Math.max(2, Math.min(6, Math.ceil(-Math.log10(yStep))));
  const yStart = Math.ceil((yMin - yPad) / yStep) * yStep;
  const yTicks = Array.from(
    { length: Math.floor((yMax + yPad - yStart) / yStep) + 1 },
    (_, i) => yStart + i * yStep,
  );
  /* x 轴：整数模式按整数步长取刻度（跨幅 ≤ 9 时逐点全标，大跨幅自动放大步长），
   * 刻度与数据点对齐；非整数模式保持旧的五等分近似（与训练页现状兼容） */
  const xSpan = xMax - xMin;
  const xStep = Math.max(1, Math.ceil(xSpan / 4));
  const xRelaxed = xStep <= 2 ? 1 : xStep;
  const xTicks = xInteger
    ? Array.from({ length: Math.floor(xSpan / xRelaxed) + 1 }, (_, i) => xMin + i * xRelaxed)
    : Array.from({ length: 5 }, (_, i) => xMin + (xSpan / 4) * i);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
      <defs>
        {/*
          颜色走 style 而不是 stopColor 属性：stop-color 作为属性写时对 var() 的支持
          各引擎不一致，当成 CSS 声明写则是确定生效的。
        */}
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: color, stopOpacity: 0.16 }} />
          <stop offset="100%" style={{ stopColor: color, stopOpacity: 0 }} />
        </linearGradient>
      </defs>

      {yTicks.map((t, i) => (
        <g key={i}>
          <line
            x1={pad.left}
            y1={sy(t)}
            x2={W - pad.right}
            y2={sy(t)}
            stroke={neutral.borderLight}
            strokeWidth={1}
          />
          <text x={pad.left - 8} y={sy(t) + 4} textAnchor="end" fontSize={11} fill={neutral.textTertiary}>
            {t.toFixed(yDecimals)}
          </text>
        </g>
      ))}

      {xTicks.map((t, i) => (
        <text
          key={i}
          x={sx(t)}
          y={H - pad.bottom + 18}
          textAnchor="middle"
          fontSize={11}
          fill={neutral.textTertiary}
        >
          {Math.round(t)}
        </text>
      ))}

      <path d={area} fill={`url(#${gradId})`} />
      <path d={path} fill="none" style={{ stroke: color }} strokeWidth={1.8} strokeLinejoin="round" />
      <circle
        cx={sx(points[points.length - 1].x)}
        cy={sy(points[points.length - 1].y)}
        r={3.5}
        style={{ fill: color }}
      />

      {/* 目标线（虚线）与端点标签：画在数据层之上、文案层之下 */}
      {thresholdY !== undefined && (
        <g>
          <line
            x1={pad.left}
            y1={sy(thresholdY)}
            x2={W - pad.right}
            y2={sy(thresholdY)}
            style={{ stroke: neutral.textTertiary }}
            strokeWidth={1}
            strokeDasharray="5 4"
          />
          {thresholdLabel && (
            <text x={W - pad.right} y={sy(thresholdY) - 6} textAnchor="end" fontSize={11} fill={neutral.textSecondary}>
              {thresholdLabel}
            </text>
          )}
        </g>
      )}

      {yLabel && (
        <text x={pad.left} y={12} fontSize={11} fill={neutral.textSecondary}>
          {yLabel}
        </text>
      )}
      <text x={W - pad.right} y={H - 4} textAnchor="end" fontSize={11} fill={neutral.textTertiary}>
        {xLabel}
      </text>
    </svg>
  );
}
