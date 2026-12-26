import { describe, expect, it } from 'vitest';
import {
  buildPageSearchMatches,
  pickInitialSearchMatch,
  stepSearchMatch
} from '../src/shared/search';

describe('search matching and wraparound', () => {
  it('matches case-insensitively and preserves exact item offsets', () => {
    const matches = buildPageSearchMatches(
      [{ str: 'Beacon watch', hasEOL: true }, { str: 'Three readings', hasEOL: false }],
      'beacon',
      false,
      0
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual({
      pageIndex: 0,
      text: 'Beacon',
      slices: [{ itemIndex: 0, startOffset: 0, endOffset: 6 }]
    });
  });

  it('supports case-sensitive queries', () => {
    const items = [{ str: 'Beacon and beacon' }];
    expect(buildPageSearchMatches(items, 'Beacon', true, 0)).toHaveLength(1);
    expect(buildPageSearchMatches(items, 'Beacon', false, 0)).toHaveLength(2);
  });

  it('matches phrases spanning adjacent PDF text items', () => {
    const items = [
      { str: 'North', hasEOL: false },
      { str: 'Pier', hasEOL: true }
    ];
    const matches = buildPageSearchMatches(items, 'North Pier', false, 0);
    expect(matches).toHaveLength(1);
    expect(matches[0].slices).toEqual([
      { itemIndex: 0, startOffset: 0, endOffset: 5 },
      { itemIndex: 1, startOffset: 0, endOffset: 4 }
    ]);
  });

  it('finds multiple hits on the same page', () => {
    const matches = buildPageSearchMatches([{ str: 'tide rose, tide fell, TIDE' }], 'tide', false, 1);
    expect(matches).toHaveLength(3);
  });

  it('wraps forward and backward and handles zero matches', () => {
    expect(stepSearchMatch(0, -1, 'next')).toBe(-1);
    expect(stepSearchMatch(0, 0, 'prev')).toBe(-1);
    expect(stepSearchMatch(2, 0, 'next')).toBe(1);
    expect(stepSearchMatch(2, 1, 'next')).toBe(0);
    expect(stepSearchMatch(2, 0, 'prev')).toBe(1);
    expect(stepSearchMatch(2, 1, 'prev')).toBe(0);
  });

  it('wraps initial match to index 0 when searching from after the last hit (page 3 -> page 1)', () => {
    const matches = [{ pageIndex: 0 }, { pageIndex: 1 }];
    expect(pickInitialSearchMatch(matches, 2)).toBe(0);
    expect(pickInitialSearchMatch(matches, 1)).toBe(1);
    expect(pickInitialSearchMatch(matches, 0)).toBe(0);
    expect(pickInitialSearchMatch([], 0)).toBe(-1);
  });
});
