import { describe, expect, it } from 'vitest';
import type { DocumentTabState } from '../src/shared/types';
import {
  computePageTextDiff,
  formatBytes,
  normalizeRect,
  pushEditSnapshot,
  redoEdit,
  undoEdit
} from '../src/shared/editState';

function makeTab(): DocumentTabState {
  return {
    tabId: 't1',
    docId: 'd1',
    historyId: null,
    name: 'Test.pdf',
    path: null,
    starred: false,
    currentPage: 1,
    numPages: 1,
    zoomScale: 1,
    fitMode: 'fit-page',
    rotation: 0,
    scrollTop: 0,
    scrollLeft: 0,
    thumbnailScale: 1,
    findOpen: false,
    findQuery: '',
    findCaseSensitive: false,
    findActiveIndex: -1,
    status: 'ready',
    pageDimensions: [{ width: 612, height: 792, rotation: 0 }],
    outline: [],
    activeBookmarkId: null,
    quickTool: 'select',
    activeColor: '#facc15',
    hasSignatures: false,
    isEncrypted: false,
    annotations: [],
    deletedAnnotationIds: [],
    formWidgets: [],
    formValues: { observer: '' },
    redactions: [],
    undoStack: [],
    redoStack: [],
    dirty: false
  };
}

describe('editState undo/redo and diff helpers', () => {
  it('supports undo and redo across annotations and form edits', () => {
    let tab = makeTab();
    tab = pushEditSnapshot(tab, (s) => ({
      ...s,
      annotations: [
        { id: 'a1', pageIndex: 0, type: 'highlight', color: '#facc15', content: '', author: 'Me', createdAt: 1, rects: [[10, 10, 50, 20]] }
      ]
    }));
    expect(tab.dirty).toBe(true);
    expect(tab.annotations).toHaveLength(1);

    tab = pushEditSnapshot(tab, (s) => ({ ...s, formValues: { observer: 'Jordan' } }));
    expect(tab.formValues.observer).toBe('Jordan');
    expect(tab.undoStack).toHaveLength(2);

    tab = undoEdit(tab);
    expect(tab.formValues.observer).toBe('');
    expect(tab.annotations).toHaveLength(1);
    expect(tab.redoStack).toHaveLength(1);

    tab = undoEdit(tab);
    expect(tab.annotations).toHaveLength(0);
    expect(tab.dirty).toBe(false);

    tab = redoEdit(tab);
    expect(tab.annotations).toHaveLength(1);
    expect(tab.dirty).toBe(true);
  });

  it('computes accurate text diffs for Compare PDFs', () => {
    const identical = computePageTextDiff('Morning readings. Clear sky.', 'Morning readings. Clear sky.');
    expect(identical.identical).toBe(true);
    expect(identical.addedCount).toBe(0);
    expect(identical.removedCount).toBe(0);

    const changed = computePageTextDiff(
      'Morning readings. Wind 4 knots.',
      'Harbor summary. Wind 4 knots. Tide rising.'
    );
    expect(changed.identical).toBe(false);
    expect(changed.removedCount).toBe(1);
    expect(changed.addedCount).toBe(2);
  });

  it('formats byte sizes and normalizes rects', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.00 MB');
    expect(normalizeRect(50, 80, 10, 20)).toEqual([10, 20, 50, 80]);
  });
});
