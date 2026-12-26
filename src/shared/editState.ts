import type { DocumentTabState, EditableSnapshot, PdfRect } from './types';

export const MAX_UNDO_HISTORY = 40;

export function takeSnapshot(tab: DocumentTabState): EditableSnapshot {
  return {
    annotations: tab.annotations.map((a) => ({
      ...a,
      rects: a.rects ? a.rects.map((r) => [...r] as PdfRect) : undefined,
      strokes: a.strokes ? a.strokes.map((s) => s.map((p) => [...p] as [number, number])) : undefined,
      point: a.point ? ([...a.point] as [number, number]) : undefined
    })),
    deletedAnnotationIds: [...tab.deletedAnnotationIds],
    formValues: { ...tab.formValues },
    redactions: tab.redactions.map((r) => ({ ...r, rect: [...r.rect] as PdfRect }))
  };
}

export function pushEditSnapshot(
  tab: DocumentTabState,
  mutate: (snap: EditableSnapshot) => EditableSnapshot
): DocumentTabState {
  const before = takeSnapshot(tab);
  const after = mutate(takeSnapshot(tab));
  const undoStack = [...tab.undoStack.slice(-(MAX_UNDO_HISTORY - 1)), before];
  return {
    ...tab,
    ...after,
    undoStack,
    redoStack: [],
    dirty: true
  };
}

export function undoEdit(tab: DocumentTabState): DocumentTabState {
  if (tab.undoStack.length === 0) return tab;
  const previous = tab.undoStack[tab.undoStack.length - 1];
  const current = takeSnapshot(tab);
  const undoStack = tab.undoStack.slice(0, -1);
  return {
    ...tab,
    ...previous,
    undoStack,
    redoStack: [...tab.redoStack, current],
    dirty: undoStack.length > 0 || previous.annotations.some((a) => !a.fromPdf) || previous.redactions.length > 0
  };
}

export function redoEdit(tab: DocumentTabState): DocumentTabState {
  if (tab.redoStack.length === 0) return tab;
  const next = tab.redoStack[tab.redoStack.length - 1];
  const current = takeSnapshot(tab);
  return {
    ...tab,
    ...next,
    undoStack: [...tab.undoStack, current],
    redoStack: tab.redoStack.slice(0, -1),
    dirty: true
  };
}

export interface TextDiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/**
 * Computes a simple word/sentence diff between two page texts for Compare PDFs.
 */
export function computePageTextDiff(textA: string, textB: string): {
  lines: TextDiffLine[];
  addedCount: number;
  removedCount: number;
  identical: boolean;
} {
  const splitTokens = (t: string) =>
    t
      .split(/(?<=[.!?\n])\s+|\s*\n+\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

  const a = splitTokens(textA);
  const b = splitTokens(textB);
  const m = a.length;
  const n = b.length;

  // Guard LCS memory for very large pages by falling back to line-set diff
  if (m * n > 250000) {
    const setB = new Set(b);
    const setA = new Set(a);
    const lines: TextDiffLine[] = [];
    let added = 0;
    let removed = 0;
    for (const s of a) {
      if (setB.has(s)) lines.push({ kind: 'same', text: s });
      else {
        lines.push({ kind: 'removed', text: s });
        removed += 1;
      }
    }
    for (const s of b) {
      if (!setA.has(s)) {
        lines.push({ kind: 'added', text: s });
        added += 1;
      }
    }
    return { lines, addedCount: added, removedCount: removed, identical: added === 0 && removed === 0 };
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: TextDiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'removed', text: a[i] });
      removed++;
      i++;
    } else {
      lines.push({ kind: 'added', text: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    lines.push({ kind: 'removed', text: a[i++] });
    removed++;
  }
  while (j < n) {
    lines.push({ kind: 'added', text: b[j++] });
    added++;
  }

  return { lines, addedCount: added, removedCount: removed, identical: added === 0 && removed === 0 };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function normalizeRect(x0: number, y0: number, x1: number, y1: number): PdfRect {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}
