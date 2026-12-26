import type { FitMode, InspectorPanel, PageDimension, Rotation } from './types';

export const LAYOUT = {
  tabStripHeight: 35,
  commandRowHeight: 48,
  headerTotalHeight: 83,
  allToolsWidth: 288,
  inspectorWidth: 400,
  railWidth: 48,
  quickActionsWidth: 40,
  quickActionsOffset: 12,
  viewportPadLeft: 64, // 12px margin + 40px quick actions + 12px gap
  viewportPadRight: 6, // + 12px scrollbar gutter = 18px right, giving exact centers 663 / 519 / 863
  scrollbarWidth: 12,
  viewportPadTop: 2,
  viewportPadBottom: 12,
  pageGap: 7,
  minViewportPaperWidth: 360
} as const;

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5.0;

export const ZOOM_STEPS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0
] as const;

export function rotateClockwise(rotation: Rotation): Rotation {
  return (((rotation + 90) % 360) as Rotation);
}

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

export function stepZoom(currentScale: number, direction: 'in' | 'out'): number {
  const eps = 0.005;
  if (direction === 'in') {
    for (const s of ZOOM_STEPS) {
      if (s > currentScale + eps) return s;
    }
    return MAX_ZOOM;
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < currentScale - eps) return ZOOM_STEPS[i];
  }
  return MIN_ZOOM;
}

export function getEffectivePageSize(
  dim: PageDimension,
  viewRotation: Rotation
): { width: number; height: number } {
  if (viewRotation === 90 || viewRotation === 270) {
    return { width: dim.height, height: dim.width };
  }
  return { width: dim.width, height: dim.height };
}

export function computeAvailableViewport(
  containerWidth: number,
  containerHeight: number
): { availW: number; availH: number } {
  // Note: containerWidth is the inner clientWidth of the scrollable viewport (already excludes vertical scrollbar when present).
  const availW = Math.max(120, containerWidth - LAYOUT.viewportPadLeft - LAYOUT.viewportPadRight);
  const availH = Math.max(120, containerHeight - LAYOUT.viewportPadTop * 2);
  return { availW, availH };
}

export function computeFitScale(
  pageDim: PageDimension,
  viewRotation: Rotation,
  availW: number,
  availH: number,
  fitMode: Exclude<FitMode, 'custom'>
): number {
  const eff = getEffectivePageSize(pageDim, viewRotation);
  if (eff.width <= 0 || eff.height <= 0) return 1;
  const widthScale = availW / eff.width;
  if (fitMode === 'fit-width') {
    return clampZoom(widthScale);
  }
  const heightScale = availH / eff.height;
  return clampZoom(Math.min(widthScale, heightScale));
}

export interface PageLayoutMetrics {
  widths: number[];
  heights: number[];
  tops: number[];
  totalHeight: number;
  maxWidth: number;
}

export function computePageLayout(
  pageDimensions: PageDimension[],
  viewRotation: Rotation,
  zoomScale: number,
  pageGap: number = LAYOUT.pageGap
): PageLayoutMetrics {
  const widths: number[] = [];
  const heights: number[] = [];
  const tops: number[] = [];
  let cursor = 0;
  let maxWidth = 0;
  for (let i = 0; i < pageDimensions.length; i++) {
    const eff = getEffectivePageSize(pageDimensions[i], viewRotation);
    const w = Math.max(1, Math.round(eff.width * zoomScale));
    const h = Math.max(1, Math.round(eff.height * zoomScale));
    widths.push(w);
    heights.push(h);
    tops.push(cursor);
    if (w > maxWidth) maxWidth = w;
    cursor += h + (i < pageDimensions.length - 1 ? pageGap : 0);
  }
  return {
    widths,
    heights,
    tops,
    totalHeight: cursor,
    maxWidth
  };
}

export function findPageAtScrollTop(
  tops: number[],
  heights: number[],
  scrollTop: number,
  viewportHeight: number
): number {
  if (tops.length === 0) return 1;
  const probe = scrollTop + Math.min(viewportHeight * 0.42, 320);
  // Binary search for last page whose top <= probe
  let lo = 0;
  let hi = tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= probe) lo = mid;
    else hi = mid - 1;
  }
  // Only snap to the final page at the very bottom if it occupies a substantial share of the viewport
  const lastIdx = tops.length - 1;
  if (
    scrollTop > 0 &&
    scrollTop + viewportHeight >= tops[lastIdx] + heights[lastIdx] - 4 &&
    tops[lastIdx] <= scrollTop + viewportHeight * 0.5
  ) {
    return lastIdx + 1;
  }
  return lo + 1;
}

export interface ResponsivePanelState {
  showAllTools: boolean;
  showInspector: boolean;
  allToolsWidth: number;
  inspectorWidth: number;
  inspectorOverlay: boolean;
  allToolsOverlay: boolean;
}

/**
 * Ensures narrow windows (e.g., 1280x720 or smaller) never crush the document
 * below usable width or overlap window controls.
 */
export function computeResponsiveLayout(
  windowWidth: number,
  allToolsOpen: boolean,
  inspectorPanel: InspectorPanel
): ResponsivePanelState {
  const showInspector = inspectorPanel !== 'none';
  const showAllTools = allToolsOpen;
  const baseRest = LAYOUT.railWidth + LAYOUT.viewportPadLeft + LAYOUT.viewportPadRight + LAYOUT.scrollbarWidth;

  let allToolsWidth: number = showAllTools ? LAYOUT.allToolsWidth : 0;
  let inspectorWidth: number = showInspector ? LAYOUT.inspectorWidth : 0;
  let inspectorOverlay = false;
  let allToolsOverlay = false;

  // At 1440px: 288 + 400 + 48 + 82 = 818 -> paper gets 622px (no change!).
  // At ~1280px: 288 + 400 = 688 -> remaining 1280 - 688 - 48 = 544 (paper ~462px, still fine!).
  // Tighten inspector width mildly between 1080 and 1360 if both panels open.
  if (showAllTools && showInspector) {
    const remaining = windowWidth - allToolsWidth - inspectorWidth - baseRest;
    if (remaining < LAYOUT.minViewportPaperWidth) {
      // Shrink inspector slightly first
      const shrunkInspector = Math.max(280, inspectorWidth - (LAYOUT.minViewportPaperWidth - remaining));
      inspectorWidth = shrunkInspector;
      const rem2 = windowWidth - allToolsWidth - inspectorWidth - baseRest;
      if (rem2 < LAYOUT.minViewportPaperWidth) {
        // Shrink all-tools slightly too
        const shrunkTools = Math.max(220, allToolsWidth - (LAYOUT.minViewportPaperWidth - rem2));
        allToolsWidth = shrunkTools;
        const rem3 = windowWidth - allToolsWidth - inspectorWidth - baseRest;
        if (rem3 < LAYOUT.minViewportPaperWidth) {
          // Overlay inspector (and tools at very narrow widths) so the document stays readable
          inspectorOverlay = true;
          allToolsOverlay = windowWidth < 960;
        }
      }
    }
  } else if (showInspector) {
    const remaining = windowWidth - inspectorWidth - baseRest;
    if (remaining < LAYOUT.minViewportPaperWidth) {
      inspectorWidth = Math.max(260, Math.min(LAYOUT.inspectorWidth, windowWidth - LAYOUT.railWidth - 360));
      if (windowWidth - inspectorWidth - baseRest < 280) {
        inspectorOverlay = true;
      }
    }
  } else if (showAllTools) {
    const remaining = windowWidth - allToolsWidth - baseRest;
    if (remaining < LAYOUT.minViewportPaperWidth) {
      allToolsWidth = Math.max(220, Math.min(LAYOUT.allToolsWidth, windowWidth - LAYOUT.railWidth - 360));
      if (windowWidth - allToolsWidth - baseRest < 280) {
        allToolsOverlay = true;
      }
    }
  }

  return {
    showAllTools,
    showInspector,
    allToolsWidth,
    inspectorWidth,
    inspectorOverlay,
    allToolsOverlay
  };
}

/**
 * Formats a PDF.js scale factor (CSS px per PDF pt at 72pt/in) as user-facing zoom %
 * where 100% equals 96 CSS px per inch (scale = 96/72 = 1.3333...).
 */
export function formatZoomPercent(zoomScale: number): number {
  return Math.round(zoomScale * 75);
}

/**
 * Converts a user-facing zoom percentage (where 100% = 96/72 CSS px per pt) to PDF.js scale.
 */
export function percentToZoomScale(percent: number): number {
  return clampZoom(percent / 75);
}
