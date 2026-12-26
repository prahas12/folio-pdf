import type { PageSearchMatch, TextItemSlice } from './types';

export interface SearchableTextItem {
  str: string;
  hasEOL?: boolean;
}

interface CharMapEntry {
  itemIndex: number;
  charIndex: number;
}

/**
 * Builds page-level search matches across PDF.js text items, supporting queries
 * that span multiple adjacent text spans.
 */
export function buildPageSearchMatches(
  items: SearchableTextItem[],
  query: string,
  caseSensitive: boolean,
  pageIndex: number
): PageSearchMatch[] {
  const trimmedQuery = query;
  if (!trimmedQuery || trimmedQuery.length === 0) return [];

  const parts: string[] = [];
  const charMap: CharMapEntry[] = [];

  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex];
    const text = item.str ?? '';
    for (let c = 0; c < text.length; c++) {
      parts.push(text[c]);
      charMap.push({ itemIndex, charIndex: c });
    }
    if (item.hasEOL) {
      parts.push(' ');
      charMap.push({ itemIndex: -1, charIndex: -1 });
    } else if (itemIndex < items.length - 1) {
      const nextText = items[itemIndex + 1]?.str ?? '';
      const endsWithSpace = text.length > 0 && /\s$/.test(text);
      const startsWithSpace = nextText.length > 0 && /^\s/.test(nextText);
      if (text.length > 0 && nextText.length > 0 && !endsWithSpace && !startsWithSpace) {
        parts.push(' ');
        charMap.push({ itemIndex: -1, charIndex: -1 });
      }
    }
  }

  const rawJoined = parts.join('');
  const haystack = caseSensitive ? rawJoined : rawJoined.toLowerCase();
  const needle = caseSensitive ? trimmedQuery : trimmedQuery.toLowerCase();
  if (!needle) return [];

  const matches: PageSearchMatch[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx === -1) break;
    const end = idx + needle.length;
    const sliceMap = new Map<number, { start: number; end: number }>();
    for (let p = idx; p < end; p++) {
      const entry = charMap[p];
      if (!entry || entry.itemIndex < 0) continue;
      const existing = sliceMap.get(entry.itemIndex);
      if (!existing) {
        sliceMap.set(entry.itemIndex, { start: entry.charIndex, end: entry.charIndex + 1 });
      } else {
        existing.end = Math.max(existing.end, entry.charIndex + 1);
      }
    }
    const slices: TextItemSlice[] = Array.from(sliceMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([itemIndex, range]) => ({
        itemIndex,
        startOffset: range.start,
        endOffset: range.end
      }));
    if (slices.length > 0) {
      matches.push({
        pageIndex,
        text: rawJoined.slice(idx, end),
        slices
      });
    }
    cursor = idx + Math.max(1, needle.length);
  }
  return matches;
}

export function stepSearchMatch(
  total: number,
  currentIndex: number,
  direction: 'next' | 'prev'
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return direction === 'next' ? 0 : total - 1;
  }
  if (direction === 'next') {
    return (currentIndex + 1) % total;
  }
  return (currentIndex - 1 + total) % total;
}

/**
 * Picks the first match on or after currentPageIndex, wrapping to index 0 when
 * no later match exists (matches Acrobat's Find wrap behavior).
 */
export function pickInitialSearchMatch(
  matches: ReadonlyArray<{ pageIndex: number }>,
  currentPageIndex: number
): number {
  if (matches.length === 0) return -1;
  const forward = matches.findIndex((m) => m.pageIndex >= currentPageIndex);
  return forward >= 0 ? forward : 0;
}
