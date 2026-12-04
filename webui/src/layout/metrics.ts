// Copyright (c) ModelScope Contributors. All rights reserved.

/** Shell metrics. Height is a CSS variable: AppLayout computes it once and writes it on the window node, pages only reference contentHeight(), and the height follows automatically when the tips bar toggles. */

/** Titlebar height, see Titlebar.tsx */
export const TITLEBAR_H = 40;
/** Padding between the window and the screen edges. 0: a tool UI fills the viewport, like VS Code / Linear. To restore a floating window set this to 14 and add padding plus a border on AppLayout's outer layer; all page heights follow automatically. --radius is for cards, buttons and overlays only — the shell itself needs no radius. */
export const WINDOW_PAD = 0;
/** Bottom tips bar height */
export const TIPSBAR_H = 26;

/** CSS variable name for the content area's available height, written by AppLayout */
export const CONTENT_H_VAR = '--app-content-h';

/** Height of full-screen pages. extra subtracts a page's own header etc. Uses the CSS variable rather than 100vh: the tips bar can be dismissed, so the height changes at runtime and only AppLayout knows whether to subtract those 26px. */
export function contentHeight(extra = 0): string {
  const base = `var(${CONTENT_H_VAR})`;
  return extra ? `calc(${base} - ${extra}px)` : base;
}

/** For AppLayout: the value to write into the available-height CSS variable */
export function contentHeightValue(tipsVisible: boolean): string {
  const fixed = WINDOW_PAD * 2 + TITLEBAR_H + (tipsVisible ? TIPSBAR_H : 0);
  return `calc(100vh - ${fixed}px)`;
}
