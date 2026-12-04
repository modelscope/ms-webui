// Copyright (c) ModelScope Contributors. All rights reserved.

/** Color values for JS. The palette is defined in index.css CSS variables (Nature's paper + SWIFT logo's ink), and pages use Tailwind semantic classes exclusively. This file has one remaining job: expose a few of those values as JS strings for hand-drawn SVG. Why SVG needs it: line and radar charts draw their own `<path stroke={...}>` and `<text fill={...}>`, with colors passed in as component props (the same LineChart draws loss and lr lines in different colors), so they cannot switch to classes. The values are still var(), so light/dark switching keeps working automatically. Do not add anything new here; reach for a Tailwind class first when a color is needed. */

/** Chart colors. These three names were taken from the logo's three color segments, and now the names match the values: chart-1/2/3 are the indigo, blue and violet sampled from the logo gradient (see the index.css file header). */
export const logo = {
  blue: 'var(--chart-2)',
  indigo: 'var(--chart-1)',
  plum: 'var(--chart-3)',
};

/** Grid lines and axis text for charts. Read only by LineChart / RadarChart */
export const neutral = {
  /** The skin provides only foreground and muted-foreground; this middle tier is mixed by hand. color-mix instead of a hardcoded gray keeps it working across light/dark switches. */
  textSecondary: 'color-mix(in oklab, var(--foreground) 68%, var(--background))',
  textTertiary: 'var(--muted-foreground)',
  /** Grid lines must be fainter than --border, otherwise a dozen horizontal lines per screen overpower the data itself */
  borderLight: 'color-mix(in oklab, var(--border) 60%, var(--background))',
};
