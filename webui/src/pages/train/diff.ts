// Copyright (c) ModelScope Contributors. All rights reserved.

/** Line-level diff (code diff blocks on the compare page). Pure function, no side effects: takes two code texts, returns a per-line diff sequence. Textbook LCS dynamic programming: training scripts are tens to hundreds of lines, so O(n*m) is plenty and Myers-style optimizations aren't needed. Empty lines participate in the comparison (ablations often change a single line parameter, so line order must be stable); trailing \r is normalized away (files written by Windows editors). */

export type DiffOp = 'same' | 'add' | 'del';

export interface DiffLine {
  type: DiffOp;
  text: string;
}

/** Split into lines and normalize \r; a final line without a trailing newline counts as a line */
function toLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/** Line-level diff of base -> target. Invariants (hold for any input; the verification script asserts on them): same + del count = base line count; same + add count = target line count. Output order: unchanged lines interleaved, deletions before additions (standard diff display convention). */
export function diffLines(base: string, target: string): DiffLine[] {
  const a = toLines(base);
  const b = toLines(target);
  const n = a.length;
  const m = b.length;

  /* dp[i][j] = LCS length of a[i:] and b[j:] */
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: a[i] });
      i++;
    } else {
      out.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < n) out.push({ type: 'del', text: a[i++] });
  while (j < m) out.push({ type: 'add', text: b[j++] });
  return out;
}
