import { useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  MoreHorizontal,
  Printer,
  Redo2,
  Save,
  Search,
  Undo2
} from 'lucide-react';
import type { ActiveModal, InspectorPanel } from '../../shared/types';

interface CommandRowProps {
  allToolsOpen: boolean;
  inspectorPanel: InspectorPanel;
  hasActiveDoc: boolean;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  findOpen: boolean;
  narrowMode: boolean;
  onToggleAllTools: () => void;
  onSelectRead: () => void;
  onOpenEdit: () => void;
  onOpenSignatures: () => void;
  onOpenModal: (modal: ActiveModal) => void;
  onOpenFind: () => void;
  onOpenFile: () => void;
  onSaveAs: () => void;
  onPrint: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

export function CommandRow({
  allToolsOpen,
  inspectorPanel,
  hasActiveDoc,
  dirty,
  canUndo,
  canRedo,
  findOpen,
  narrowMode,
  onToggleAllTools,
  onSelectRead,
  onOpenEdit,
  onOpenSignatures,
  onOpenModal,
  onOpenFind,
  onOpenFile,
  onSaveAs,
  onPrint,
  onUndo,
  onRedo
}: CommandRowProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!overflowOpen) return;
    const onDown = (e: MouseEvent) => {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) setOverflowOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverflowOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [overflowOpen]);

  const editActive = inspectorPanel === 'edit';
  const signActive = inspectorPanel === 'signatures';

  return (
    <nav className="command-row" aria-label="Workspace commands">
      <div className="command-nav">
        <button
          type="button"
          className={`cmd-btn ${allToolsOpen && !editActive && !signActive ? 'is-active' : ''}`}
          aria-pressed={allToolsOpen}
          onClick={onToggleAllTools}
        >
          All tools
        </button>
        <button
          type="button"
          className={`cmd-btn ${!allToolsOpen && !editActive && !signActive ? 'is-active' : ''}`}
          aria-pressed={!allToolsOpen && !editActive && !signActive}
          onClick={onSelectRead}
        >
          Read
        </button>
        {!narrowMode && (
          <>
            <button
              type="button"
              className={`cmd-btn ${editActive ? 'is-active' : ''}`}
              aria-pressed={editActive}
              disabled={!hasActiveDoc}
              title="Edit existing text, add text, and replace images"
              onClick={onOpenEdit}
            >
              Edit
            </button>
            <button
              type="button"
              className="cmd-btn"
              disabled={!hasActiveDoc}
              title="Export to Word, Excel, PowerPoint, or PNG"
              onClick={() => onOpenModal('export')}
            >
              Convert
            </button>
            <button
              type="button"
              className={`cmd-btn ${signActive ? 'is-active' : ''}`}
              aria-pressed={signActive}
              disabled={!hasActiveDoc}
              title="Visual signatures, PKCS#12 certificate signing, and verification"
              onClick={onOpenSignatures}
            >
              E-Sign
            </button>
          </>
        )}
      </div>

      <div className="cmd-spacer" />

      <div className="cmd-actions">
        {hasActiveDoc && (
          <>
            <button
              type="button"
              className="cmd-icon-btn"
              disabled={!canUndo}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              onClick={onUndo}
            >
              <Undo2 size={16} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="cmd-icon-btn"
              disabled={!canRedo}
              aria-label="Redo"
              title="Redo (Ctrl+Y)"
              onClick={onRedo}
            >
              <Redo2 size={16} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="cmd-find-trigger"
              onClick={onOpenFind}
              aria-label="Find text in document"
              aria-pressed={findOpen}
              title="Find in document (Ctrl+F)"
            >
              {!narrowMode && <span>Find text</span>}
              <Search size={16} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              className={`cmd-icon-btn ${dirty ? 'is-dirty-save' : ''}`}
              onClick={onSaveAs}
              aria-label="Save a copy"
              title="Save As (Ctrl+S) — saves to a new file by default"
            >
              <Save size={17} strokeWidth={1.8} />
            </button>
          </>
        )}

        <button
          type="button"
          className="cmd-icon-btn"
          onClick={onOpenFile}
          aria-label="Open PDF"
          title="Open PDF (Ctrl+O)"
        >
          <FolderOpen size={17} strokeWidth={1.8} />
        </button>

        <button
          type="button"
          className="cmd-icon-btn"
          disabled={!hasActiveDoc}
          aria-label="Print"
          title="Print document (Ctrl+P)"
          onClick={onPrint}
        >
          <Printer size={17} strokeWidth={1.8} />
        </button>

        {narrowMode && (
          <div className="overflow-wrap" ref={overflowRef}>
            <button
              type="button"
              className="cmd-icon-btn"
              aria-label="More commands"
              aria-expanded={overflowOpen}
              onClick={() => setOverflowOpen((v) => !v)}
            >
              <MoreHorizontal size={17} strokeWidth={1.8} />
            </button>
            {overflowOpen && (
              <div className="overflow-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasActiveDoc}
                  onClick={() => {
                    setOverflowOpen(false);
                    onOpenEdit();
                  }}
                >
                  Edit text & images
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasActiveDoc}
                  onClick={() => {
                    setOverflowOpen(false);
                    onOpenModal('export');
                  }}
                >
                  Convert / Export
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasActiveDoc}
                  onClick={() => {
                    setOverflowOpen(false);
                    onOpenSignatures();
                  }}
                >
                  E-Sign & Verify
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasActiveDoc}
                  onClick={() => {
                    setOverflowOpen(false);
                    onOpenModal('compare');
                  }}
                >
                  Compare PDFs
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </nav>
  );
}
