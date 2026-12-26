import type { HistoryItem } from './types';

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

export function isSafeExternalUrl(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return false;
  // Reject control characters
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function isPdfExtension(filePath: string): boolean {
  if (typeof filePath !== 'string') return false;
  return filePath.trim().toLowerCase().endsWith('.pdf');
}

export function parsePageInput(raw: string, numPages: number): number | null {
  if (!Number.isInteger(numPages) || numPages < 1) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 1 || parsed > numPages) return null;
  return parsed;
}

export function formatRelativeDate(timestamp: number, now: number = Date.now()): string {
  const diffMs = Math.max(0, now - timestamp);
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function normalizeHistoryKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').toLowerCase();
}

export function sanitizeHistoryItem(raw: unknown): Omit<HistoryItem, 'exists'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== 'string' ||
    typeof obj.path !== 'string' ||
    typeof obj.name !== 'string' ||
    typeof obj.directory !== 'string' ||
    typeof obj.lastOpenedAt !== 'number' ||
    typeof obj.starred !== 'boolean'
  ) {
    return null;
  }
  const pageCount =
    typeof obj.pageCount === 'number' && Number.isInteger(obj.pageCount) && obj.pageCount > 0
      ? obj.pageCount
      : undefined;
  return {
    id: obj.id,
    path: obj.path,
    name: obj.name,
    directory: obj.directory,
    lastOpenedAt: obj.lastOpenedAt,
    pageCount,
    starred: obj.starred
  };
}
