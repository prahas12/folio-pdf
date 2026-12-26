import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HistoryItem } from '../shared/types';
import { normalizeHistoryKey, sanitizeHistoryItem } from '../shared/validation';

type StoredHistoryItem = Omit<HistoryItem, 'exists'>;

const MAX_HISTORY_ITEMS = 100;

export class HistoryStore {
  private readonly filePath: string;
  private readonly existsFn: (p: string) => boolean;
  private items: StoredHistoryItem[] = [];

  constructor(filePath: string, existsFn: (p: string) => boolean = (p) => fs.existsSync(p)) {
    this.filePath = filePath;
    this.existsFn = existsFn;
    this.load();
  }

  load(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.items = [];
        return;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        this.items = [];
        return;
      }
      this.items = parsed
        .map(sanitizeHistoryItem)
        .filter((x): x is StoredHistoryItem => x !== null)
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
        .slice(0, MAX_HISTORY_ITEMS);
    } catch {
      this.items = [];
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  list(): HistoryItem[] {
    return this.items
      .slice()
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .map((item) => ({
        ...item,
        exists: this.existsFn(item.path)
      }));
  }

  getById(id: string): StoredHistoryItem | undefined {
    return this.items.find((item) => item.id === id);
  }

  recordOpen(filePath: string, pageCount?: number, now: number = Date.now()): HistoryItem {
    const resolved = path.resolve(filePath);
    const key = normalizeHistoryKey(resolved);
    const existing = this.items.find((i) => normalizeHistoryKey(i.path) === key);
    if (existing) {
      existing.path = resolved;
      existing.name = path.basename(resolved);
      existing.directory = path.dirname(resolved);
      existing.lastOpenedAt = now;
      if (typeof pageCount === 'number' && pageCount > 0) {
        existing.pageCount = pageCount;
      }
      this.items = [existing, ...this.items.filter((i) => i.id !== existing.id)];
      this.persist();
      return { ...existing, exists: this.existsFn(existing.path) };
    }

    const created: StoredHistoryItem = {
      id: crypto.randomUUID(),
      path: resolved,
      name: path.basename(resolved),
      directory: path.dirname(resolved),
      lastOpenedAt: now,
      pageCount: typeof pageCount === 'number' && pageCount > 0 ? pageCount : undefined,
      starred: false
    };
    this.items = [created, ...this.items].slice(0, MAX_HISTORY_ITEMS);
    this.persist();
    return { ...created, exists: this.existsFn(created.path) };
  }

  updatePageCount(historyId: string, pageCount: number): void {
    if (!Number.isInteger(pageCount) || pageCount < 1) return;
    const item = this.items.find((i) => i.id === historyId);
    if (!item || item.pageCount === pageCount) return;
    item.pageCount = pageCount;
    this.persist();
  }

  toggleStar(historyId: string): HistoryItem[] {
    const item = this.items.find((i) => i.id === historyId);
    if (item) {
      item.starred = !item.starred;
      this.persist();
    }
    return this.list();
  }

  remove(historyId: string): HistoryItem[] {
    const next = this.items.filter((i) => i.id !== historyId);
    if (next.length !== this.items.length) {
      this.items = next;
      this.persist();
    }
    return this.list();
  }

  relink(historyId: string, newPath: string, now: number = Date.now()): HistoryItem | null {
    const item = this.items.find((i) => i.id === historyId);
    if (!item) return null;
    const resolved = path.resolve(newPath);
    const key = normalizeHistoryKey(resolved);
    // Deduplicate if target path already exists under another entry
    const duplicate = this.items.find((i) => i.id !== historyId && normalizeHistoryKey(i.path) === key);
    if (duplicate) {
      duplicate.starred = duplicate.starred || item.starred;
      duplicate.lastOpenedAt = now;
      this.items = [duplicate, ...this.items.filter((i) => i.id !== duplicate.id && i.id !== historyId)];
      this.persist();
      return { ...duplicate, exists: this.existsFn(duplicate.path) };
    }
    item.path = resolved;
    item.name = path.basename(resolved);
    item.directory = path.dirname(resolved);
    item.lastOpenedAt = now;
    this.persist();
    return { ...item, exists: this.existsFn(item.path) };
  }
}
