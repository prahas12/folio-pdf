import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CopyPlus,
  FileOutput,
  RotateCcw,
  RotateCw,
  Trash2,
  Undo2,
  X
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { OpResult, OrganizeEntry, PageDimension } from '../../shared/types';

interface GridItem {
  uid: string;
  sourcePageIndex: number;
  rotationDelta: number;
}

function PageThumbCanvas({
  doc,
  pageIndex,
  rotationDelta,
  dim,
  scrollRoot
}: {
  doc: PDFDocumentProxy;
  pageIndex: number;
  rotationDelta: number;
  dim: PageDimension;
  scrollRoot: HTMLElement | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(pageIndex < 16);

  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { root: scrollRoot, rootMargin: '200px 0px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [scrollRoot, visible]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    (async () => {
      try {
        const page = await doc.getPage(pageIndex + 1);
        if (cancelled || !ref.current) return;
        const totalRot = ((page.rotate || 0) + rotationDelta + 360) % 360;
        const baseVp = page.getViewport({ scale: 1, rotation: totalRot });
        const maxSide = 128;
        const scale = maxSide / Math.max(baseVp.width, baseVp.height, 1);
        const vp = page.getViewport({ scale, rotation: totalRot });
        const c = ref.current;
        c.width = Math.max(1, Math.floor(vp.width));
        c.height = Math.max(1, Math.floor(vp.height));
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas: c }).promise;
      } catch {
        // ignore cancel
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, pageIndex, rotationDelta, dim, visible]);

  return <canvas ref={ref} className="org-thumb-canvas" />;
}

interface OrganizeModalProps {
  docId: string;
  docName: string;
  password?: string;
  doc: PDFDocumentProxy;
  pageDimensions: PageDimension[];
  hasSignatures: boolean;
  onClose: () => void;
  onOpenOutput: (path: string) => void;
  onNotify: (msg: string) => void;
}

export function OrganizeModal({
  docId,
  docName,
  password,
  doc,
  pageDimensions,
  hasSignatures,
  onClose,
  onOpenOutput,
  onNotify
}: OrganizeModalProps) {
  const [items, setItems] = useState<GridItem[]>(() =>
    pageDimensions.map((_d, idx) => ({ uid: `p-${idx}-0`, sourcePageIndex: idx, rotationDelta: 0 }))
  );
  const [undoItems, setUndoItems] = useState<GridItem[][]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpResult | null>(null);
  const seqRef = useRef(1);
  const gridRef = useRef<HTMLDivElement>(null);

  const commit = (next: GridItem[]) => {
    setUndoItems((u) => [...u.slice(-20), items]);
    setItems(next);
  };

  const toggleSelect = (uid: string, multi: boolean) => {
    setSelected((prev) => {
      const next = multi ? new Set(prev) : new Set<string>();
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const rotateSelected = (delta: number) => {
    if (selected.size === 0) return;
    commit(
      items.map((it) =>
        selected.has(it.uid) ? { ...it, rotationDelta: (it.rotationDelta + delta + 360) % 360 } : it
      )
    );
  };

  const duplicateSelected = () => {
    if (selected.size === 0) return;
    const next: GridItem[] = [];
    for (const it of items) {
      next.push(it);
      if (selected.has(it.uid)) {
        next.push({
          uid: `dup-${seqRef.current++}`,
          sourcePageIndex: it.sourcePageIndex,
          rotationDelta: it.rotationDelta
        });
      }
    }
    commit(next);
  };

  const deleteSelected = () => {
    if (selected.size === 0) return;
    const next = items.filter((it) => !selected.has(it.uid));
    if (next.length === 0) {
      onNotify('A PDF must keep at least one page.');
      return;
    }
    commit(next);
    setSelected(new Set());
  };

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || toIdx < 0 || toIdx >= items.length) return;
    const next = items.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    commit(next);
  };

  const runSave = async (mode: 'save' | 'extract') => {
    const chosen = mode === 'extract' ? items.filter((it) => selected.has(it.uid)) : items;
    if (chosen.length === 0) {
      onNotify(mode === 'extract' ? 'Select one or more pages to extract.' : 'No pages to save.');
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const entries: OrganizeEntry[] = chosen.map((it) => ({
        source: 'main',
        pageIndex: it.sourcePageIndex,
        rotationDelta: it.rotationDelta
      }));
      const res = await window.folio.organizePages(docId, { password, entries, mode });
      if (res.cancelled) return;
      setResult(res);
      if (res.ok) onNotify(mode === 'extract' ? 'Extracted pages to a new PDF.' : 'Saved organized PDF copy.');
      else onNotify(res.error || 'Could not organize PDF.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card modal-wide" role="dialog" aria-modal="true" aria-label="Organize pages" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Organize pages · {docName}</h2>
            <div className="comment-meta">Drag pages or press Alt+← / Alt+→ to reorder. Click to select, Ctrl+Click for multi-select.</div>
          </div>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {hasSignatures && (
          <div className="pro-warn-box">
            <AlertTriangle size={14} />
            <span>This PDF contains digital signatures. Saving reorganized pages is blocked to avoid silently invalidating signatures.</span>
          </div>
        )}

        <div className="org-toolbar">
          <button type="button" className="btn-secondary" disabled={selected.size === 0} onClick={() => rotateSelected(-90)}>
            <RotateCcw size={14} /> Rotate left
          </button>
          <button type="button" className="btn-secondary" disabled={selected.size === 0} onClick={() => rotateSelected(90)}>
            <RotateCw size={14} /> Rotate right
          </button>
          <button type="button" className="btn-secondary" disabled={selected.size === 0} onClick={duplicateSelected}>
            <CopyPlus size={14} /> Duplicate
          </button>
          <button type="button" className="btn-secondary" disabled={selected.size === 0} onClick={deleteSelected}>
            <Trash2 size={14} /> Delete
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={undoItems.length === 0}
            onClick={() => {
              const prev = undoItems[undoItems.length - 1];
              setUndoItems((u) => u.slice(0, -1));
              setItems(prev);
            }}
          >
            <Undo2 size={14} /> Undo
          </button>
          <div style={{ flex: 1 }} />
          <button type="button" className="btn-secondary" disabled={busy || selected.size === 0 || hasSignatures} onClick={() => void runSave('extract')}>
            <FileOutput size={14} /> Extract ({selected.size})
          </button>
          <button type="button" className="btn-primary" disabled={busy || hasSignatures} onClick={() => void runSave('save')}>
            {busy ? 'Saving…' : 'Save Copy As…'}
          </button>
        </div>

        <div className="org-grid" ref={gridRef}>
          {items.map((it, idx) => {
            const isSel = selected.has(it.uid);
            const dim = pageDimensions[it.sourcePageIndex] ?? { width: 612, height: 792, rotation: 0 };
            return (
              <div
                key={it.uid}
                draggable
                tabIndex={0}
                className={`org-card ${isSel ? 'is-selected' : ''}`}
                onClick={(e) => toggleSelect(it.uid, e.ctrlKey || e.metaKey || e.shiftKey)}
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx !== null) moveItem(dragIdx, idx);
                  setDragIdx(null);
                }}
                onKeyDown={(e) => {
                  if (e.altKey && e.key === 'ArrowLeft') {
                    e.preventDefault();
                    moveItem(idx, idx - 1);
                  } else if (e.altKey && e.key === 'ArrowRight') {
                    e.preventDefault();
                    moveItem(idx, idx + 1);
                  } else if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    toggleSelect(it.uid, e.ctrlKey || e.metaKey);
                  }
                }}
              >
                <div className="org-thumb-box">
                  <PageThumbCanvas doc={doc} pageIndex={it.sourcePageIndex} rotationDelta={it.rotationDelta} dim={dim} scrollRoot={gridRef.current} />
                </div>
                <div className="org-card-meta">
                  <strong>{idx + 1}</strong>
                  <span>src p.{it.sourcePageIndex + 1}{it.rotationDelta ? ` · ${it.rotationDelta}°` : ''}</span>
                </div>
              </div>
            );
          })}
        </div>

        {result && (
          <div className={result.ok ? 'pro-success-box' : 'pro-result-err'}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {result.ok ? <CheckCircle2 size={15} color="#15803d" /> : <AlertTriangle size={15} />}
              <strong>{result.ok ? `Saved ${result.pageCount ?? ''} pages` : result.error || 'Operation failed'}</strong>
            </div>
            {result.warnings && result.warnings.length > 0 && (
              <ul className="warn-list">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            {result.ok && result.outputPath && (
              <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(result.outputPath!)}>
                Open new PDF in tab
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
