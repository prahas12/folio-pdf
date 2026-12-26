import { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  LayoutGrid,
  X
} from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type {
  InspectorPanel as InspectorKind,
  OutlineNode,
  PageDimension,
  PendingRedaction,
  PickedPlacement,
  Rotation,
  UserAnnotation
} from '../../shared/types';
import { getEffectivePageSize } from '../../shared/geometry';
import { CommentsPanel } from './CommentsPanel';
import { EditPanel } from './EditPanel';
import { SignaturesPanel } from './SignaturesPanel';

interface ThumbnailItemProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  dimension: PageDimension;
  viewRotation: Rotation;
  targetMaxSize: number;
  selected: boolean;
  onSelect: (pageNumber: number) => void;
  scrollRoot: HTMLElement | null;
}

function ThumbnailItem({
  doc,
  pageNumber,
  dimension,
  viewRotation,
  targetMaxSize,
  selected,
  onSelect,
  scrollRoot
}: ThumbnailItemProps) {
  const containerRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(pageNumber <= 6);

  const eff = getEffectivePageSize(dimension, viewRotation);
  const maxDim = Math.max(eff.width, eff.height, 1);
  const scale = targetMaxSize / maxDim;
  const thumbW = Math.max(40, Math.round(eff.width * scale));
  const thumbH = Math.max(40, Math.round(eff.height * scale));

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setVisible(true);
        }
      },
      { root: scrollRoot, rootMargin: '240px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const totalRotation = ((page.rotate || 0) + viewRotation) % 360;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale, rotation: totalRotation });
        canvas.width = Math.max(1, Math.floor(vp.width * dpr));
        canvas.height = Math.max(1, Math.floor(vp.height * dpr));
        canvas.style.width = `${Math.round(vp.width)}px`;
        canvas.style.height = `${Math.round(vp.height)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, vp.width, vp.height);
        renderTask = page.render({ canvasContext: ctx, viewport: vp, canvas });
        await renderTask.promise;
      } catch {
        // ignore cancel
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // no-op
      }
    };
  }, [doc, pageNumber, scale, viewRotation, visible]);

  useEffect(() => {
    if (selected && containerRef.current) containerRef.current.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <button
      ref={containerRef}
      type="button"
      className={`thumb-item ${selected ? 'is-selected' : ''}`}
      onClick={() => onSelect(pageNumber)}
      aria-label={`Page ${pageNumber}`}
      aria-current={selected ? 'page' : undefined}
      data-page={pageNumber}
    >
      <div className="thumb-frame" style={{ width: thumbW, height: thumbH }}>
        <canvas ref={canvasRef} className="thumb-canvas" style={{ width: thumbW, height: thumbH }} />
      </div>
      <span className="thumb-label">{pageNumber}</span>
    </button>
  );
}

interface BookmarkTreeProps {
  nodes: OutlineNode[];
  depth: number;
  activeBookmarkId: string | null;
  currentPage: number;
  expandedIds: Set<string>;
  onToggleExpand: (id: string) => void;
  onSelectBookmark: (node: OutlineNode) => void;
}

function BookmarkTree({
  nodes,
  depth,
  activeBookmarkId,
  currentPage,
  expandedIds,
  onToggleExpand,
  onSelectBookmark
}: BookmarkTreeProps) {
  return (
    <>
      {nodes.map((node) => {
        const hasChildren = node.children.length > 0;
        const expanded = expandedIds.has(node.id);
        const isActive =
          activeBookmarkId === node.id ||
          (activeBookmarkId === null && node.pageIndex !== null && node.pageIndex + 1 === currentPage);
        return (
          <div key={node.id} role="treeitem" aria-expanded={hasChildren ? expanded : undefined} aria-selected={isActive}>
            <div className={`bookmark-row-wrap ${isActive ? 'is-active' : ''}`} style={{ paddingLeft: 6 + depth * 16 }}>
              {hasChildren ? (
                <button
                  type="button"
                  className="bookmark-toggle-btn"
                  aria-label={expanded ? `Collapse ${node.title}` : `Expand ${node.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleExpand(node.id);
                  }}
                >
                  {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              ) : (
                <span className="bookmark-toggle-spacer" />
              )}
              <button type="button" className="bookmark-btn" title={node.title} onClick={() => onSelectBookmark(node)}>
                {node.title}
              </button>
            </div>
            {hasChildren && expanded && (
              <div role="group">
                <BookmarkTree
                  nodes={node.children}
                  depth={depth + 1}
                  activeBookmarkId={activeBookmarkId}
                  currentPage={currentPage}
                  expandedIds={expandedIds}
                  onToggleExpand={onToggleExpand}
                  onSelectBookmark={onSelectBookmark}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

interface InspectorPanelProps {
  kind: Exclude<InspectorKind, 'none'>;
  width: number;
  overlay: boolean;
  docId: string;
  password?: string;
  doc: PDFDocumentProxy | null;
  pageDimensions: PageDimension[];
  currentPage: number;
  viewRotation: Rotation;
  thumbnailScale: number;
  outline: OutlineNode[];
  activeBookmarkId: string | null;
  annotations: UserAnnotation[];
  redactions: PendingRedaction[];
  hasSignatures: boolean;
  dirty: boolean;
  pickedPlacement: PickedPlacement | null;
  onStartPickAddText: () => void;
  onStartPickSignRect: () => void;
  onClearPickedPlacement: () => void;
  onThumbnailScaleChange: (val: number) => void;
  onSelectPage: (pageNumber: number) => void;
  onSelectBookmark: (node: OutlineNode) => void;
  onOpenOrganize: () => void;
  onOpenRedactModal: () => void;
  onUpdateAnnotationContent: (id: string, content: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onDeleteRedaction: (id: string) => void;
  onSaveAs: () => void;
  onOpenOutput: (outputPath: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const TITLES: Record<Exclude<InspectorKind, 'none'>, string> = {
  pages: 'Pages',
  bookmarks: 'Bookmarks',
  comments: 'Comments',
  edit: 'Edit PDF',
  signatures: 'Signatures'
};

export function InspectorPanel({
  kind,
  width,
  overlay,
  docId,
  password,
  doc,
  pageDimensions,
  currentPage,
  viewRotation,
  thumbnailScale,
  outline,
  activeBookmarkId,
  annotations,
  redactions,
  hasSignatures,
  dirty,
  pickedPlacement,
  onStartPickAddText,
  onStartPickSignRect,
  onClearPickedPlacement,
  onThumbnailScaleChange,
  onSelectPage,
  onSelectBookmark,
  onOpenOrganize,
  onOpenRedactModal,
  onUpdateAnnotationContent,
  onDeleteAnnotation,
  onDeleteRedaction,
  onSaveAs,
  onOpenOutput,
  onNotify,
  onClose
}: InspectorPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const set = new Set<string>();
    const seed = (nodes: OutlineNode[]) => {
      for (const n of nodes) {
        if (n.children.length > 0) set.add(n.id);
        seed(n.children);
      }
    };
    seed(outline);
    return set;
  });

  useEffect(() => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      const seed = (nodes: OutlineNode[]) => {
        for (const n of nodes) {
          if (n.children.length > 0 && !next.has(n.id)) next.add(n.id);
          seed(n.children);
        }
      };
      seed(outline);
      return next;
    });
  }, [outline]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const targetMaxSize = Math.round(223 * thumbnailScale);

  return (
    <aside
      className={`inspector-panel ${overlay ? 'is-overlay' : ''}`}
      style={{ width, minWidth: width }}
      aria-label={TITLES[kind]}
    >
      <div className="pane-header inspector-header">
        <button type="button" className="pane-close-btn" onClick={onClose} aria-label={`Close ${TITLES[kind]}`} title="Close panel">
          <X size={16} strokeWidth={2} />
        </button>
        <h2 className="pane-title">{TITLES[kind]}</h2>

        {kind === 'pages' && (
          <>
            <div className="thumb-slider-wrap">
              <ImageIcon size={13} color="#64748b" aria-hidden="true" />
              <input
                type="range"
                className="thumb-slider"
                min={0.6}
                max={1.4}
                step={0.05}
                value={thumbnailScale}
                aria-label="Thumbnail size"
                onChange={(e) => onThumbnailScaleChange(Number(e.target.value))}
              />
              <ImageIcon size={17} color="#64748b" aria-hidden="true" />
            </div>
            <div className="inspector-header-spacer" />
            <button
              type="button"
              className="inspector-icon-btn"
              aria-label="Organize pages"
              title="Reorder, rotate, duplicate, delete, or extract pages"
              onClick={onOpenOrganize}
            >
              <LayoutGrid size={16} strokeWidth={1.75} />
            </button>
          </>
        )}
        {kind === 'bookmarks' && (
          <>
            <div className="inspector-header-spacer" />
            <span className="inspector-icon-btn" aria-hidden="true" title="Read from PDF outline">
              <BookmarkPlus size={16} strokeWidth={1.7} color="#94a3b8" />
            </span>
          </>
        )}
      </div>

      <div className="inspector-scroll" ref={scrollRef}>
        {kind === 'pages' &&
          (doc && pageDimensions.length > 0 ? (
            <div className="thumbs-list">
              {pageDimensions.map((dim, idx) => (
                <ThumbnailItem
                  key={idx}
                  doc={doc}
                  pageNumber={idx + 1}
                  dimension={dim}
                  viewRotation={viewRotation}
                  targetMaxSize={targetMaxSize}
                  selected={currentPage === idx + 1}
                  onSelect={onSelectPage}
                  scrollRoot={scrollRef.current}
                />
              ))}
            </div>
          ) : (
            <div className="bookmarks-empty">No pages available.</div>
          ))}

        {kind === 'bookmarks' &&
          (outline.length > 0 ? (
            <div className="bookmarks-list" role="tree" aria-label="Document bookmarks">
              <BookmarkTree
                nodes={outline}
                depth={0}
                activeBookmarkId={activeBookmarkId}
                currentPage={currentPage}
                expandedIds={expandedIds}
                onToggleExpand={toggleExpand}
                onSelectBookmark={onSelectBookmark}
              />
            </div>
          ) : (
            <div className="bookmarks-empty">This document has no bookmarks.</div>
          ))}

        {kind === 'comments' && (
          <CommentsPanel
            annotations={annotations}
            redactions={redactions}
            onJumpToPage={onSelectPage}
            onUpdateContent={onUpdateAnnotationContent}
            onDeleteAnnotation={onDeleteAnnotation}
            onDeleteRedaction={onDeleteRedaction}
            onOpenRedactModal={onOpenRedactModal}
            onSaveAs={onSaveAs}
            dirty={dirty}
          />
        )}

        {kind === 'edit' && (
          <EditPanel
            docId={docId}
            password={password}
            currentPage={currentPage}
            hasSignatures={hasSignatures}
            pickedPlacement={pickedPlacement}
            onStartPickAddText={onStartPickAddText}
            onClearPickedPlacement={onClearPickedPlacement}
            onOpenOutput={onOpenOutput}
            onNotify={onNotify}
          />
        )}

        {kind === 'signatures' && (
          <SignaturesPanel
            docId={docId}
            password={password}
            currentPage={currentPage}
            pickedPlacement={pickedPlacement}
            onStartPickSignRect={onStartPickSignRect}
            onClearPickedPlacement={onClearPickedPlacement}
            onOpenOutput={onOpenOutput}
            onNotify={onNotify}
          />
        )}
      </div>
    </aside>
  );
}
