// Copyright (c) ModelScope Contributors. All rights reserved.

import { useId } from 'react';
import { neutral } from '@/theme/theme';

/** Minimal line chart. Deliberately no chart library: only trends are needed, and swapping to echarts later means replacing this one component without changing caller props. */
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
  /** Target line (e.g. research pass threshold): merged into the y domain so it stays visible; dashed horizontal line + end label */
  thresholdY?: number;
  thresholdLabel?: string;
  /** Pass true when x is discrete integers (rounds/steps): integer-step ticks land on data points instead of drifting off evenly approximated ones */
  xInteger?: boolean;
}) {
  const W = 720;
  const H = height;
  const pad = { top: 16, right: 16, bottom: 28, left: 48 };
  /** The gradient id must come from useId, not the color. With var(--chart-1) a color-derived id becomes grad-var(--chart-1) and url(#...) resolves to nothing - a failed SVG fill reference falls back to black, filling the whole chart black. tsc and build cannot catch this. */
  const gradId = `chart-grad-${useId().replace(/:/g, '')}`;

  if (points.length === 0) return null;

  const xs = points.map((p) => p.x);
  /* Threshold line merged into the y domain: the line always lands inside the chart (curve flattens when scores are far below, but the target stays visible) */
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

  /* Nice y ticks: step rounded to 1/2/5 x 10^n so ticks land on whole grid lines - coarse granularity, clean values, precision derived from the rounded step, and adjacent ticks never collide (old behavior: five equal parts + fixed two decimals collided into '0.49' on narrow ranges). */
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
  /* x axis: integer mode takes ticks at integer steps (every point labeled when span <= 9, step grows automatically for larger spans), aligned with data points; non-integer mode keeps the old five-way approximation (compatible with the training page) */
  const xSpan = xMax - xMin;
  const xStep = Math.max(1, Math.ceil(xSpan / 4));
  const xRelaxed = xStep <= 2 ? 1 : xStep;
  const xTicks = xInteger
    ? Array.from({ length: Math.floor(xSpan / xRelaxed) + 1 }, (_, i) => xMin + i * xRelaxed)
    : Array.from({ length: 5 }, (_, i) => xMin + (xSpan / 4) * i);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
      <defs>
        {/* Color goes through style rather than the stopColor attribute: attribute-form stop-color has inconsistent var() support across engines, while a CSS declaration reliably works. */}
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

      {/* Target line (dashed) and endpoint labels: drawn above the data layer, below the text layer */}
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
