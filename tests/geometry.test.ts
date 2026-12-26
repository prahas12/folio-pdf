import { describe, expect, it } from 'vitest';
import {
  computeAvailableViewport,
  computeFitScale,
  computePageLayout,
  computeResponsiveLayout,
  findPageAtScrollTop,
  formatZoomPercent,
  getEffectivePageSize,
  LAYOUT,
  rotateClockwise,
  stepZoom
} from '../src/shared/geometry';

describe('geometry and fit calculations', () => {
  const portrait = { width: 612, height: 792, rotation: 0 };
  const landscape = { width: 792, height: 612, rotation: 0 };

  it('centers pages identically to the Acrobat 1440x852 reference measurements', () => {
    // All tools (288) + Inspector (400) + Rail (48) = 736 => viewport clientWidth = 704 - 12 = 692
    const openBoth = computeAvailableViewport(1440 - 288 - 400 - 48 - LAYOUT.scrollbarWidth, 852 - 83);
    expect(openBoth.availW).toBe(622);
    expect(openBoth.availH).toBe(765);

    const p1Fit = computeFitScale(portrait, 0, openBoth.availW, openBoth.availH, 'fit-page');
    expect(Math.round(portrait.width * p1Fit)).toBe(591);
    expect(Math.round(portrait.height * p1Fit)).toBe(765);

    const p2Fit = computeFitScale(landscape, 0, openBoth.availW, openBoth.availH, 'fit-page');
    expect(Math.round(landscape.width * p2Fit)).toBe(622);
    expect(Math.round(landscape.height * p2Fit)).toBe(481);

    // Center line with both panels open: 288 + 64 + 622/2 = 663
    expect(288 + LAYOUT.viewportPadLeft + openBoth.availW / 2).toBe(663);
    // Center line with All tools collapsed, Inspector open: 64 + 910/2 = 519
    const collapsedLeftW = 1440 - 400 - 48 - LAYOUT.scrollbarWidth;
    expect(LAYOUT.viewportPadLeft + (collapsedLeftW - LAYOUT.viewportPadLeft - LAYOUT.viewportPadRight) / 2).toBe(519);
    // Center line with All tools open, Inspector closed: 288 + 64 + 1022/2 = 863
    const closedRightW = 1440 - 288 - 48 - LAYOUT.scrollbarWidth;
    expect(288 + LAYOUT.viewportPadLeft + (closedRightW - LAYOUT.viewportPadLeft - LAYOUT.viewportPadRight) / 2).toBe(863);
  });

  it('swaps effective page dimensions on 90 and 270 degree rotation', () => {
    expect(getEffectivePageSize(portrait, 0)).toEqual({ width: 612, height: 792 });
    expect(getEffectivePageSize(portrait, 90)).toEqual({ width: 792, height: 612 });
    expect(getEffectivePageSize(portrait, 180)).toEqual({ width: 612, height: 792 });
    expect(getEffectivePageSize(portrait, 270)).toEqual({ width: 792, height: 612 });
  });

  it('rotates clockwise through full 360 cycle', () => {
    expect(rotateClockwise(0)).toBe(90);
    expect(rotateClockwise(90)).toBe(180);
    expect(rotateClockwise(180)).toBe(270);
    expect(rotateClockwise(270)).toBe(0);
  });

  it('steps zoom deterministically and clamps bounds', () => {
    expect(stepZoom(1, 'in')).toBe(1.1);
    expect(stepZoom(1, 'out')).toBe(0.9);
    expect(stepZoom(5, 'in')).toBe(5);
    expect(stepZoom(0.25, 'out')).toBe(0.25);
    expect(formatZoomPercent(4 / 3)).toBe(100);
  });

  it('computes vertical offsets with 7 px gap and detects active page on scroll', () => {
    const layout = computePageLayout([portrait, landscape, portrait], 0, 1, 7);
    expect(layout.tops).toEqual([0, 799, 1418]);
    expect(layout.totalHeight).toBe(792 + 7 + 612 + 7 + 792);
    expect(findPageAtScrollTop(layout.tops, layout.heights, 0, 769)).toBe(1);
    expect(findPageAtScrollTop(layout.tops, layout.heights, 800, 769)).toBe(2);
    expect(findPageAtScrollTop(layout.tops, layout.heights, 1500, 769)).toBe(3);
  });

  it('adapts panels cleanly on narrow windows without dropping below usable width', () => {
    const at1440 = computeResponsiveLayout(1440, true, 'pages');
    expect(at1440.allToolsWidth).toBe(288);
    expect(at1440.inspectorWidth).toBe(400);
    expect(at1440.inspectorOverlay).toBe(false);

    const at1024 = computeResponsiveLayout(1024, true, 'pages');
    expect(at1024.inspectorWidth).toBeLessThan(400);
    expect(at1024.inspectorWidth).toBeGreaterThanOrEqual(280);

    const at800 = computeResponsiveLayout(800, true, 'pages');
    expect(at800.inspectorOverlay).toBe(true);
  });
});
