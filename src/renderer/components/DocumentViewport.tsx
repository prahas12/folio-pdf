import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Eraser,
  Hand,
  Highlighter,
  Lock,
  MessageSquarePlus,
  MousePointer2,
  PenLine
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  DocumentTabState,
  PageSearchMatch,
  PdfRect,
  PlacementMode,
  QuickTool,
  UserAnnotation
} from '../../shared/types';
import {
  clampZoom,
  computeAvailableViewport,
  computeFitScale,
  computePageLayout,
  findPageAtScrollTop,
  LAYOUT
} from '../../shared/geometry';
import { FindBar } from './FindBar';
import { PdfPageView } from './PdfPageView';

export interface ScrollRequest {
  pageNumber: number;
  nonce: number;
  focusViewport?: boolean;
  matchIndex?: number;
}

interface DocumentViewportProps {
  tab: DocumentTabState;
  doc: PDFDocumentProxy | null;
  searchMatches: PageSearchMatch[];
  searching: boolean;
  scrollRequest: ScrollRequest | null;
  findFocusToken: number;
  viewportFocusToken: number;
  onCurrentPageChange: (page: number) => void;
  onZoomChange: (zoomScale: number) => void;
  onManualZoom: (zoomScale: number) => void;
  onScrollChange: (scrollTop: number, scrollLeft: number) => void;
  onQuickToolChange: (tool: QuickTool) => void;
  placementMode: PlacementMode;
  onCancelPlacement: () => void;
  onPickPlacement: (pageIndex: number, point: [number, number], rect: PdfRect) => void;
  onFormValueChange: (fieldName: string, value: string | boolean) => void;
  onAddAnnotation: (ann: Omit<UserAnnotation, 'id' | 'createdAt' | 'author'>) => void;
  onAddRedaction: (pageIndex: number, rect: PdfRect) => void;
  onSelectNote: (annId: string) => void;
  onNavigateDest: (dest: unknown) => void;
  onConfirmExternalUrl: (url: string) => void;
  onFindQueryChange: (q: string) => void;
  onFindToggleCase: () => void;
  onFindNext: () => void;
  onFindPrev: () => void;
  onFindSubmit: () => void;
  onFindClose: () => void;
  onSubmitPassword: (password: string) => void;
  onCancelPassword: () => void;
  onCloseTab: () => void;
}

export function DocumentViewport({
  tab,
  doc,
  searchMatches,
  searching,
  scrollRequest,
  findFocusToken,
  viewportFocusToken,
  onCurrentPageChange,
  onZoomChange,
  onManualZoom,
  onScrollChange,
  onQuickToolChange,
  placementMode,
  onCancelPlacement,
  onPickPlacement,
  onFormValueChange,
  onAddAnnotation,
  onAddRedaction,
  onSelectNote,
  onNavigateDest,
  onConfirmExternalUrl,
  onFindQueryChange,
  onFindToggleCase,
  onFindNext,
  onFindPrev,
  onFindSubmit,
  onFindClose,
  onSubmitPassword,
  onCancelPassword,
  onCloseTab
}: DocumentViewportProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [visibleRange, setVisibleRange] = useState({ start: 1, end: 5 });
  const [panning, setPanning] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState('');
  const panStateRef = useRef<{ startX: number; startY: number; scrollLeft: number; scrollTop: number } | null>(null);
  const restoredTabRef = useRef<string | null>(null);
  const lastScrollNonceRef = useRef<number>(-1);
  const prevScaleRef = useRef<{ tabId: string; scale: number; rotation: number } | null>(null);
  const pendingActiveMatchScrollRef = useRef(false);
  const jumpLockRef = useRef<{ page: number; until: number } | null>(null);
  const wheelAnchorRef = useRef<{
    oldScale: number;
    oldScrollTop: number;
    oldScrollLeft: number;
    relX: number;
    relY: number;
  } | null>(null);
  const liveZoomRef = useRef(tab.zoomScale);
  liveZoomRef.current = tab.zoomScale;

  // Ctrl/Cmd + Mouse Wheel (and trackpad pinch) smooth zoom anchored at cursor
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || tab.status !== 'ready') return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16; // line mode
      else if (e.deltaMode === 2) dy *= 100; // page mode
      if (!Number.isFinite(dy) || dy === 0) return;

      const clampedDelta = Math.max(-240, Math.min(240, dy));
      const factor = Math.pow(1.0015, -clampedDelta);
      const current = liveZoomRef.current;
      const next = clampZoom(current * factor);
      if (Math.abs(next - current) < 0.001) return;

      const rect = el.getBoundingClientRect();
      if (!wheelAnchorRef.current) {
        wheelAnchorRef.current = {
          oldScale: current,
          oldScrollTop: el.scrollTop,
          oldScrollLeft: el.scrollLeft,
          relX: e.clientX - rect.left,
          relY: e.clientY - rect.top
        };
      }
      liveZoomRef.current = next;
      onManualZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [tab.tabId, tab.status, onManualZoom]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => setViewportSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab.tabId, tab.status]);

  useEffect(() => {
    if (tab.status !== 'ready' || tab.pageDimensions.length === 0) return;
    if (tab.fitMode === 'custom') return;
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return;
    const pageIdx = Math.max(0, Math.min(tab.pageDimensions.length - 1, tab.currentPage - 1));
    const dim = tab.pageDimensions[pageIdx];
    if (!dim) return;
    const { availW, availH } = computeAvailableViewport(viewportSize.width, viewportSize.height);
    const nextScale = computeFitScale(dim, tab.rotation, availW, availH, tab.fitMode);
    if (Math.abs(nextScale - tab.zoomScale) > 0.002) {
      onZoomChange(nextScale);
    }
  }, [tab.status, tab.fitMode, tab.pageDimensions, tab.currentPage, tab.rotation, tab.zoomScale, viewportSize.width, viewportSize.height, onZoomChange]);

  const layout = useMemo(
    () => computePageLayout(tab.pageDimensions, tab.rotation, tab.zoomScale, LAYOUT.pageGap),
    [tab.pageDimensions, tab.rotation, tab.zoomScale]
  );

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || tab.status !== 'ready' || layout.tops.length === 0) return;
    const prev = prevScaleRef.current;
    prevScaleRef.current = { tabId: tab.tabId, scale: tab.zoomScale, rotation: tab.rotation };

    if (restoredTabRef.current !== tab.tabId) {
      restoredTabRef.current = tab.tabId;
      jumpLockRef.current = { page: tab.currentPage, until: performance.now() + 300 };
      el.scrollTop = tab.scrollTop;
      el.scrollLeft = tab.scrollLeft;
      return;
    }

    if (prev && prev.tabId === tab.tabId && (prev.scale !== tab.zoomScale || prev.rotation !== tab.rotation)) {
      if (!scrollRequest || scrollRequest.nonce === lastScrollNonceRef.current) {
        const anchor = wheelAnchorRef.current;
        if (anchor && prev.rotation === tab.rotation && anchor.oldScale > 0) {
          wheelAnchorRef.current = null;
          const ratio = tab.zoomScale / anchor.oldScale;
          const nextMaxTop = Math.max(0, el.scrollHeight - el.clientHeight);
          const nextMaxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
          const nextTop = Math.max(0, Math.min(nextMaxTop, (anchor.oldScrollTop + anchor.relY) * ratio - anchor.relY));
          const nextLeft = Math.max(0, Math.min(nextMaxLeft, (anchor.oldScrollLeft + anchor.relX) * ratio - anchor.relX));
          jumpLockRef.current = { page: tab.currentPage, until: performance.now() + 200 };
          el.scrollTop = nextTop;
          el.scrollLeft = nextLeft;
          onScrollChange(nextTop, nextLeft);
          return;
        }
        const pageIdx = Math.max(0, Math.min(layout.tops.length - 1, tab.currentPage - 1));
        const targetTop = layout.tops[pageIdx] ?? 0;
        const nextMaxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        if (Math.abs(el.scrollTop - targetTop) > 1) {
          jumpLockRef.current = { page: tab.currentPage, until: performance.now() + 260 };
          const clampedTop = Math.min(nextMaxTop, targetTop);
          el.scrollTop = clampedTop;
          onScrollChange(clampedTop, el.scrollLeft);
        }
      }
    }
  }, [tab.tabId, tab.status, tab.zoomScale, tab.rotation, tab.scrollTop, tab.scrollLeft, tab.currentPage, layout.tops, scrollRequest, onScrollChange]);

  useEffect(() => {
    if (!scrollRequest || scrollRequest.nonce === lastScrollNonceRef.current) return;
    const el = viewportRef.current;
    if (!el || tab.status !== 'ready' || tab.pageDimensions.length === 0) return;
    lastScrollNonceRef.current = scrollRequest.nonce;
    const targetIdx = Math.max(0, Math.min(tab.pageDimensions.length - 1, scrollRequest.pageNumber - 1));
    const dim = tab.pageDimensions[targetIdx];

    let effectiveScale = tab.zoomScale;
    if (tab.fitMode !== 'custom' && dim && viewportSize.width > 0 && viewportSize.height > 0) {
      const { availW, availH } = computeAvailableViewport(viewportSize.width, viewportSize.height);
      effectiveScale = computeFitScale(dim, tab.rotation, availW, availH, tab.fitMode);
      if (Math.abs(effectiveScale - tab.zoomScale) > 0.002) onZoomChange(effectiveScale);
    }

    const targetLayout = computePageLayout(tab.pageDimensions, tab.rotation, effectiveScale, LAYOUT.pageGap);
    const destTop = targetLayout.tops[targetIdx] ?? 0;
    jumpLockRef.current = { page: scrollRequest.pageNumber, until: performance.now() + 260 };
    el.scrollTop = destTop;
    onScrollChange(destTop, el.scrollLeft);
    if (typeof scrollRequest.matchIndex === 'number') pendingActiveMatchScrollRef.current = true;
    if (scrollRequest.focusViewport) el.focus();
  }, [scrollRequest, tab.status, tab.pageDimensions, tab.fitMode, tab.zoomScale, tab.rotation, viewportSize.width, viewportSize.height, onZoomChange, onScrollChange]);

  useEffect(() => {
    if (viewportFocusToken > 0) viewportRef.current?.focus();
  }, [viewportFocusToken]);

  const updateVisibleWindow = useCallback(() => {
    const el = viewportRef.current;
    if (!el || layout.tops.length === 0) return;
    const viewTop = el.scrollTop - 600;
    const viewBottom = el.scrollTop + el.clientHeight + 600;
    let first = layout.tops.length;
    let last = 1;
    for (let i = 0; i < layout.tops.length; i++) {
      const pTop = layout.tops[i];
      const pBottom = pTop + layout.heights[i];
      if (pBottom >= viewTop && pTop <= viewBottom) {
        if (i + 1 < first) first = i + 1;
        if (i + 1 > last) last = i + 1;
      }
    }
    const start = Math.max(1, first - 1);
    const end = Math.min(layout.tops.length, last + 1);
    setVisibleRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [layout.tops, layout.heights]);

  useEffect(() => {
    updateVisibleWindow();
  }, [updateVisibleWindow, viewportSize.height]);

  const handleScroll = () => {
    const el = viewportRef.current;
    if (!el || tab.status !== 'ready') return;
    onScrollChange(el.scrollTop, el.scrollLeft);
    updateVisibleWindow();
    if (jumpLockRef.current && performance.now() < jumpLockRef.current.until) return;
    jumpLockRef.current = null;
    const detected = findPageAtScrollTop(layout.tops, layout.heights, el.scrollTop, el.clientHeight);
    if (detected !== tab.currentPage) onCurrentPageChange(detected);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tab.quickTool !== 'hand' || e.button !== 0) return;
    const el = viewportRef.current;
    if (!el) return;
    panStateRef.current = { startX: e.clientX, startY: e.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop };
    setPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = panStateRef.current;
    const el = viewportRef.current;
    if (!st || !el) return;
    el.scrollLeft = st.scrollLeft - (e.clientX - st.startX);
    el.scrollTop = st.scrollTop - (e.clientY - st.startY);
  };

  const handlePointerUp = () => {
    panStateRef.current = null;
    setPanning(false);
  };

  const matchesByPage = useMemo(() => {
    const map = new Map<number, Array<{ globalIndex: number; match: PageSearchMatch }>>();
    for (let i = 0; i < searchMatches.length; i++) {
      const m = searchMatches[i];
      let arr = map.get(m.pageIndex);
      if (!arr) {
        arr = [];
        map.set(m.pageIndex, arr);
      }
      arr.push({ globalIndex: i, match: m });
    }
    return map;
  }, [searchMatches]);

  const handleActiveMatchRendered = useCallback(
    (markEl: HTMLElement) => {
      if (!pendingActiveMatchScrollRef.current) return;
      pendingActiveMatchScrollRef.current = false;
      const vp = viewportRef.current;
      if (!vp) return;
      const vpRect = vp.getBoundingClientRect();
      const elRect = markEl.getBoundingClientRect();
      const safeTop = vpRect.top + (tab.findOpen ? 72 : 16);
      const safeBottom = vpRect.bottom - 24;
      if (elRect.top < safeTop || elRect.bottom > safeBottom) {
        vp.scrollTop += elRect.top - vpRect.top - Math.max(96, vpRect.height * 0.35);
      }
    },
    [tab.findOpen]
  );

  useEffect(() => {
    setPasswordDraft('');
  }, [tab.tabId]);

  if (tab.status === 'password-required') {
    return (
      <div className="document-area">
        <div className="tab-status-card">
          <form
            className="status-box"
            onSubmit={(e) => {
              e.preventDefault();
              onSubmitPassword(passwordDraft);
            }}
          >
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Lock size={18} color="#264159" />
              Password required
            </h2>
            <p><strong>{tab.name}</strong> is encrypted. Enter the password to view this document in Folio.</p>
            <input
              type="password"
              className="status-input"
              aria-label="Document password"
              placeholder="Enter password"
              value={passwordDraft}
              autoFocus
              onChange={(e) => setPasswordDraft(e.target.value)}
            />
            {tab.passwordError && <div className="status-error" role="alert">{tab.passwordError}</div>}
            <div className="status-actions">
              <button type="button" className="btn-secondary" onClick={onCancelPassword}>Cancel</button>
              <button type="submit" className="btn-primary">Unlock</button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  if (tab.status === 'error') {
    return (
      <div className="document-area">
        <div className="tab-status-card">
          <div className="status-box" role="alert">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#b42318' }}>
              <AlertCircle size={18} />
              Unable to open PDF
            </h2>
            <p><strong>{tab.name}</strong>: {tab.errorMessage || 'This file appears to be invalid or unsupported.'}</p>
            <div className="status-actions">
              <button type="button" className="btn-primary" onClick={onCloseTab}>Close tab</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (tab.status === 'loading' || !doc) {
    return (
      <div className="document-area">
        <div className="tab-status-card">
          <div style={{ color: '#64748b', fontSize: 13 }}>Loading {tab.name}…</div>
        </div>
      </div>
    );
  }

  const qaButtons: Array<{ tool: QuickTool; label: string; icon: typeof MousePointer2 }> = [
    { tool: 'select', label: 'Select text', icon: MousePointer2 },
    { tool: 'hand', label: 'Hand pan tool', icon: Hand },
    { tool: 'note', label: 'Add sticky note', icon: MessageSquarePlus },
    { tool: 'highlight', label: 'Highlight area', icon: Highlighter },
    { tool: 'ink', label: 'Draw freehand ink', icon: PenLine },
    { tool: 'redact', label: 'Mark redaction area', icon: Eraser }
  ];

  return (
    <div className="document-area">
      {/* Floating Quick actions pill (exact 40 x 252 px at x=12, y=12 inside document area) */}
      <div className="quick-actions" role="toolbar" aria-label="Quick tools" aria-orientation="vertical">
        <div className="qa-grip" aria-hidden="true" />
        <div className="qa-buttons">
          {qaButtons.map(({ tool, label, icon: Icon }) => (
            <button
              key={tool}
              type="button"
              className={`qa-btn ${tab.quickTool === tool ? 'is-active' : ''} ${tool === 'redact' && tab.quickTool === 'redact' ? 'is-danger-active' : ''}`}
              aria-label={label}
              aria-pressed={tab.quickTool === tool}
              title={label}
              onClick={() => onQuickToolChange(tool)}
            >
              <Icon size={17} strokeWidth={1.85} />
            </button>
          ))}
        </div>
      </div>

      {placementMode && (
        <div className="place-banner" role="status">
          <span>
            {placementMode.kind === 'add-text'
              ? 'Click anywhere on a page to place new text'
              : placementMode.kind === 'sign-visual'
                ? 'Drag a box on a page for your visual signature'
                : `Drag or click on a page to place a ${placementMode.fieldType} field`}
          </span>
          <button type="button" className="inline-link-btn" onClick={onCancelPlacement}>Cancel</button>
        </div>
      )}

      {tab.findOpen && (
        <FindBar
          query={tab.findQuery}
          caseSensitive={tab.findCaseSensitive}
          totalMatches={searchMatches.length}
          activeIndex={tab.findActiveIndex}
          searching={searching}
          focusToken={findFocusToken}
          onQueryChange={onFindQueryChange}
          onToggleCaseSensitive={onFindToggleCase}
          onNext={onFindNext}
          onPrev={onFindPrev}
          onSubmit={onFindSubmit}
          onClose={onFindClose}
        />
      )}

      <div
        ref={viewportRef}
        className={`pdf-viewport ${tab.fitMode === 'fit-page' ? 'is-fit-page' : ''} ${tab.quickTool === 'hand' ? 'is-hand-tool' : ''} ${panning ? 'is-panning' : ''}`}
        tabIndex={0}
        role="region"
        aria-label={`${tab.name} document view`}
        onScroll={handleScroll}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div className="pdf-pages-column">
          {tab.pageDimensions.map((dim, idx) => {
            const pageNum = idx + 1;
            const shouldRender = pageNum >= visibleRange.start && pageNum <= visibleRange.end;
            return (
              <PdfPageView
                key={`${tab.tabId}-${pageNum}`}
                doc={doc}
                pageNumber={pageNum}
                width={layout.widths[idx] ?? 612}
                height={layout.heights[idx] ?? 792}
                intrinsicHeight={dim.height}
                zoomScale={tab.zoomScale}
                viewRotation={tab.rotation}
                shouldRender={shouldRender}
                quickTool={tab.quickTool}
                placementMode={placementMode}
                activeColor={tab.activeColor}
                pageMatches={matchesByPage.get(idx) ?? []}
                activeGlobalMatchIndex={tab.findActiveIndex}
                pageAnnotations={tab.annotations.filter((a) => a.pageIndex === idx)}
                pageRedactions={tab.redactions.filter((r) => r.pageIndex === idx)}
                formValues={tab.formValues}
                onFormValueChange={onFormValueChange}
                onAddAnnotation={onAddAnnotation}
                onAddRedaction={(rect) => onAddRedaction(idx, rect)}
                onPickPlacement={(pt, rect) => onPickPlacement(idx, pt, rect)}
                onSelectNote={onSelectNote}
                onNavigateDest={onNavigateDest}
                onConfirmExternalUrl={onConfirmExternalUrl}
                onActiveMatchRendered={handleActiveMatchRendered}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
