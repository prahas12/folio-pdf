import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HistoryStore } from '../src/main/historyStore';

const tempDirs: string[] = [];

function makeTempStore(existsFn?: (p: string) => boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-history-test-'));
  tempDirs.push(dir);
  const jsonPath = path.join(dir, 'history.json');
  return { dir, jsonPath, store: new HistoryStore(jsonPath, existsFn) };
}

afterEach(() => {
  for (const d of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('HistoryStore', () => {
  it('persists opened files, stars, page counts, and missing state across reloads', () => {
    const existing = new Set<string>();
    const { dir, jsonPath, store } = makeTempStore((p) => existing.has(p));
    const fileA = path.join(dir, 'Alpha.pdf');
    const fileB = path.join(dir, 'Beta.pdf');
    existing.add(fileA);

    const a = store.recordOpen(fileA, 3, 1000);
    const b = store.recordOpen(fileB, 5, 2000);
    store.toggleStar(a.id);

    const reloaded = new HistoryStore(jsonPath, (p) => existing.has(p));
    const list = reloaded.list();
    expect(list.map((i) => i.name)).toEqual(['Beta.pdf', 'Alpha.pdf']);
    expect(list[0].exists).toBe(false);
    expect(list[1].exists).toBe(true);
    expect(list[1].starred).toBe(true);
    expect(list[1].pageCount).toBe(3);

    // Relink missing file
    const fileBNew = path.join(dir, 'Beta-Moved.pdf');
    existing.add(fileBNew);
    const relinked = reloaded.relink(b.id, fileBNew, 3000);
    expect(relinked?.name).toBe('Beta-Moved.pdf');
    expect(relinked?.exists).toBe(true);

    // Remove entry
    const afterRemove = reloaded.remove(a.id);
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].name).toBe('Beta-Moved.pdf');
  });

  it('deduplicates re-opened paths case-insensitively on Windows', () => {
    const { store, dir } = makeTempStore(() => true);
    const p1 = path.join(dir, 'Sample.pdf');
    store.recordOpen(p1, 2, 100);
    store.recordOpen(p1.toUpperCase(), 4, 200);
    const list = store.list();
    expect(list).toHaveLength(1);
    expect(list[0].pageCount).toBe(4);
    expect(list[0].lastOpenedAt).toBe(200);
  });
});
