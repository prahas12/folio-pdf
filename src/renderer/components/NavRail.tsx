import { useEffect, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  FilePenLine,
  Layers,
  Maximize2,
  MessageSquare,
  RotateCw,
  Scan,
  ShieldCheck,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import type { FitMode, InspectorPanel } from '../../shared/types';
import { formatZoomPercent } from '../../shared/geometry';
import { parsePageInput } from '../../shared/validation';

interface NavRailProps {
  inspectorPanel: InspectorPanel;
  currentPage: number;
  numPages: number;
  zoomScale: number;
  fitMode: FitMode;
  ready: boolean;
  commentCount: number;
  onToggleInspector: (panel: Exclude<InspectorPanel, 'none'>) => void;
  onJumpToPage: (pageNumber: number) => void;
  onRotateClockwise: () => void;
  onToggleFitMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

export function NavRail({
  inspectorPanel,
  currentPage,
  numPages,
  zoomScale,
  fitMode,
  ready,
  commentCount,
  onToggleInspector,
  onJumpToPage,
  onRotateClockwise,
  onToggleFitMode,
  onZoomIn,
  onZoomOut
}: NavRailProps) {
  const [draftPage, setDraftPage] = useState(String(currentPage));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setDraftPage(String(currentPage));
  }, [currentPage, editing]);

  const commitPage = () => {
    setEditing(false);
    const parsed = parsePageInput(draftPage, numPages);
    if (parsed !== null) onJumpToPage(parsed);
    else setDraftPage(String(currentPage));
  };

  const pct = formatZoomPercent(zoomScale);

  return (
    <aside className="nav-rail" aria-label="Document navigation">
      <div className="rail-top-group">
        <button
          type="button"
          className={`rail-btn rail-btn-badge-wrap ${inspectorPanel === 'comments' ? 'is-active' : ''}`}
          aria-label="Comments"
          aria-pressed={inspectorPanel === 'comments'}
          title="Comments and review list"
          onClick={() => onToggleInspector('comments')}
        >
          <MessageSquare size={17} strokeWidth={1.75} />
          {commentCount > 0 && <span className="rail-badge">{commentCount > 99 ? '99' : commentCount}</span>}
        </button>

        <button
          type="button"
          className={`rail-btn ${inspectorPanel === 'bookmarks' ? 'is-active' : ''}`}
          aria-label="Bookmarks"
          aria-pressed={inspectorPanel === 'bookmarks'}
          title="Bookmarks"
          onClick={() => onToggleInspector('bookmarks')}
        >
          <Bookmark size={17} strokeWidth={1.75} />
        </button>

        <button
          type="button"
          className={`rail-btn ${inspectorPanel === 'pages' ? 'is-active' : ''}`}
          aria-label="Pages"
          aria-pressed={inspectorPanel === 'pages'}
          title="Page thumbnails"
          onClick={() => onToggleInspector('pages')}
        >
          <Layers size={17} strokeWidth={1.75} />
        </button>

        <button
          type="button"
          className={`rail-btn ${inspectorPanel === 'edit' ? 'is-active' : ''}`}
          aria-label="Edit PDF"
          aria-pressed={inspectorPanel === 'edit'}
          title="Edit text & images"
          disabled={!ready}
          onClick={() => onToggleInspector('edit')}
        >
          <FilePenLine size={16} strokeWidth={1.75} />
        </button>

        <button
          type="button"
          className={`rail-btn ${inspectorPanel === 'signatures' ? 'is-active' : ''}`}
          aria-label="Signatures"
          aria-pressed={inspectorPanel === 'signatures'}
          title="Signatures & verification"
          disabled={!ready}
          onClick={() => onToggleInspector('signatures')}
        >
          <ShieldCheck size={16} strokeWidth={1.75} />
        </button>
      </div>

      <div className="rail-spacer" />

      <div className="rail-bottom-group">
        <input
          type="text"
          inputMode="numeric"
          className="rail-page-input"
          aria-label="Current page"
          value={draftPage}
          disabled={!ready || numPages === 0}
          onFocus={(e) => {
            setEditing(true);
            e.currentTarget.select();
          }}
          onChange={(e) => setDraftPage(e.target.value)}
          onBlur={commitPage}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitPage();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setDraftPage(String(currentPage));
              setEditing(false);
              e.currentTarget.blur();
            }
          }}
        />
        <span className="rail-page-total" aria-label={`of ${numPages} pages`}>
          {ready ? numPages : '—'}
        </span>

        <button
          type="button"
          className="rail-btn"
          aria-label="Previous page"
          title="Previous page (Page Up)"
          disabled={!ready || currentPage <= 1}
          onClick={() => onJumpToPage(Math.max(1, currentPage - 1))}
        >
          <ChevronUp size={17} strokeWidth={1.8} />
        </button>

        <button
          type="button"
          className="rail-btn"
          aria-label="Next page"
          title="Next page (Page Down)"
          disabled={!ready || currentPage >= numPages}
          onClick={() => onJumpToPage(Math.min(numPages, currentPage + 1))}
        >
          <ChevronDown size={17} strokeWidth={1.8} />
        </button>

        <button
          type="button"
          className="rail-btn"
          aria-label="Rotate view clockwise"
          title="Rotate view 90° clockwise"
          disabled={!ready}
          onClick={onRotateClockwise}
        >
          <RotateCw size={16} strokeWidth={1.75} />
        </button>

        <button
          type="button"
          className="rail-btn"
          aria-label={fitMode === 'fit-page' ? 'Fit width' : 'Fit one full page'}
          title={fitMode === 'fit-page' ? 'Fit width (Ctrl+1)' : 'Fit one full page (Ctrl+0)'}
          disabled={!ready}
          onClick={onToggleFitMode}
        >
          {fitMode === 'fit-page' ? <Scan size={16} strokeWidth={1.75} /> : <Maximize2 size={16} strokeWidth={1.75} />}
        </button>

        <button
          type="button"
          className="rail-btn"
          aria-label="Zoom out"
          title="Zoom out (Ctrl+-)"
          disabled={!ready}
          onClick={onZoomOut}
        >
          <ZoomOut size={16} strokeWidth={1.75} />
        </button>

        <button
          type="button"
          className="rail-btn"
          aria-label="Zoom in"
          title={`Zoom in (Ctrl++) · Current ${pct}%`}
          disabled={!ready}
          onClick={onZoomIn}
        >
          <ZoomIn size={16} strokeWidth={1.75} />
        </button>
      </div>
    </aside>
  );
}
