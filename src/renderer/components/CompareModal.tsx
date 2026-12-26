import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileDiff, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { DocumentTabState } from '../../shared/types';
import { computePageTextDiff, type TextDiffLine } from '../../shared/editState';

interface CompareModalProps {
  tabs: DocumentTabState[];
  defaultTabA: string;
  getPdfDoc: (tabId: string) => PDFDocumentProxy | null;
  onBrowseSecondPdf: () => void;
  onClose: () => void;
}

export function CompareModal({ tabs, defaultTabA, getPdfDoc, onBrowseSecondPdf, onClose }: CompareModalProps) {
  const readyTabs = tabs.filter((t) => t.status === 'ready');
  const [tabAId, setTabAId] = useState(defaultTabA);
  const [tabBId, setTabBId] = useState(() => readyTabs.find((t) => t.tabId !== defaultTabA)?.tabId ?? defaultTabA);
  const [pageIdx, setPageIdx] = useState(0);
  const [maxPages, setMaxPages] = useState(1);
  const [diffLines, setDiffLines] = useState<TextDiffLine[]>([]);
  const [stats, setStats] = useState<{ added: number; removed: number; changedPixelsPct: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const canvasARef = useRef<HTMLCanvasElement>(null);
  const canvasBRef = useRef<HTMLCanvasElement>(null);
  const canvasDiffRef = useRef<HTMLCanvasElement>(null);

  const runPageCompare = async (idx: number) => {
    const docA = getPdfDoc(tabAId);
    const docB = getPdfDoc(tabBId);
    if (!docA || !docB) return;
    setBusy(true);
    try {
      const total = Math.max(docA.numPages, docB.numPages);
      setMaxPages(total);
      const clampedIdx = Math.max(0, Math.min(total - 1, idx));
      setPageIdx(clampedIdx);

      const targetW = 280;
      const renderSide = async (doc: PDFDocumentProxy, canvas: HTMLCanvasElement | null): Promise<{ text: string; img?: ImageData }> => {
        if (!canvas || clampedIdx >= doc.numPages) {
          if (canvas) {
            canvas.width = targetW;
            canvas.height = 360;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#f8fafc';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.fillStyle = '#94a3b8';
              ctx.font = '12px Segoe UI';
              ctx.fillText('Page missing', 100, 180);
            }
          }
          return { text: '' };
        }
        const page = await doc.getPage(clampedIdx + 1);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = targetW / vp1.width;
        const vp = page.getViewport({ scale });
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return { text: '' };
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const tc = await page.getTextContent();
        const text = tc.items.map((it) => (it as { str?: string }).str ?? '').join(' ');
        return { text, img };
      };

      const sideA = await renderSide(docA, canvasARef.current);
      const sideB = await renderSide(docB, canvasBRef.current);

      const diff = computePageTextDiff(sideA.text, sideB.text);
      setDiffLines(diff.lines);

      // Compute pixel visual diff heatmap!
      const dc = canvasDiffRef.current;
      let changedPct = 0;
      if (dc && sideA.img && sideB.img) {
        const w = Math.max(sideA.img.width, sideB.img.width);
        const h = Math.max(sideA.img.height, sideB.img.height);
        dc.width = w;
        dc.height = h;
        const ctx = dc.getContext('2d');
        if (ctx) {
          const out = ctx.createImageData(w, h);
          let changed = 0;
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const oi = (y * w + x) * 4;
              const inA = x < sideA.img.width && y < sideA.img.height;
              const inB = x < sideB.img.width && y < sideB.img.height;
              const ai = (y * sideA.img.width + x) * 4;
              const bi = (y * sideB.img.width + x) * 4;
              const rA = inA ? sideA.img.data[ai] : 255;
              const gA = inA ? sideA.img.data[ai + 1] : 255;
              const bA = inA ? sideA.img.data[ai + 2] : 255;
              const rB = inB ? sideB.img.data[bi] : 255;
              const gB = inB ? sideB.img.data[bi + 1] : 255;
              const bB = inB ? sideB.img.data[bi + 2] : 255;
              const delta = Math.abs(rA - rB) + Math.abs(gA - gB) + Math.abs(bA - bB);
              if (delta > 36) {
                out.data[oi] = 220;
                out.data[oi + 1] = 38;
                out.data[oi + 2] = 38;
                out.data[oi + 3] = 255;
                changed++;
              } else {
                const gray = Math.round(rB * 0.3 + gB * 0.59 + bB * 0.11);
                const fade = Math.round(gray * 0.35 + 255 * 0.65);
                out.data[oi] = fade;
                out.data[oi + 1] = fade;
                out.data[oi + 2] = fade;
                out.data[oi + 3] = 255;
              }
            }
          }
          ctx.putImageData(out, 0, 0);
          changedPct = Number(((changed / Math.max(1, w * h)) * 100).toFixed(2));
        }
      }

      setStats({ added: diff.addedCount, removed: diff.removedCount, changedPixelsPct: changedPct });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void runPageCompare(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabAId, tabBId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card modal-wide" role="dialog" aria-modal="true" aria-label="Compare PDFs" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FileDiff size={18} color="#0e7490" />
            Compare PDF versions
          </h2>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {readyTabs.length < 2 && (
          <div className="pro-banner">
            <span>Open a second PDF to compare two different files or revisions side by side.</span>
            <button type="button" className="btn-primary-sm" onClick={onBrowseSecondPdf}>
              Open second PDF…
            </button>
          </div>
        )}

        <div className="compare-controls">
          <label className="pro-label" style={{ flex: 1 }}>
            Original (A)
            <select className="pro-input" value={tabAId} onChange={(e) => setTabAId(e.target.value)}>
              {readyTabs.map((t) => (
                <option key={t.tabId} value={t.tabId}>{t.name}</option>
              ))}
            </select>
          </label>
          <label className="pro-label" style={{ flex: 1 }}>
            Revised (B)
            <select className="pro-input" value={tabBId} onChange={(e) => setTabBId(e.target.value)}>
              {readyTabs.map((t) => (
                <option key={t.tabId} value={t.tabId}>{t.name}</option>
              ))}
            </select>
          </label>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
            <button type="button" className="btn-secondary" disabled={busy || pageIdx <= 0} onClick={() => void runPageCompare(pageIdx - 1)}>
              <ChevronLeft size={15} />
            </button>
            <span style={{ fontSize: 12.5, paddingBottom: 8, whiteSpace: 'nowrap' }}>
              Page {pageIdx + 1} / {maxPages}
            </span>
            <button type="button" className="btn-secondary" disabled={busy || pageIdx >= maxPages - 1} onClick={() => void runPageCompare(pageIdx + 1)}>
              <ChevronRight size={15} />
            </button>
          </div>
        </div>

        {stats && (
          <div className="pro-banner">
            <span>
              Visual change: <strong>{stats.changedPixelsPct}%</strong> · Text added: <strong>+{stats.added}</strong> · Text removed: <strong>-{stats.removed}</strong>
            </span>
            {stats.changedPixelsPct === 0 && stats.added === 0 && stats.removed === 0 && (
              <strong style={{ color: '#15803d' }}>Identical page</strong>
            )}
          </div>
        )}

        <div className="compare-canvases">
          <div className="compare-pane">
            <div className="comment-meta">Document A</div>
            <canvas ref={canvasARef} />
          </div>
          <div className="compare-pane">
            <div className="comment-meta">Document B</div>
            <canvas ref={canvasBRef} />
          </div>
          <div className="compare-pane">
            <div className="comment-meta">Visual Diff (red = changed)</div>
            <canvas ref={canvasDiffRef} />
          </div>
        </div>

        <div className="compare-text-diff">
          {diffLines.length === 0 ? (
            <div className="comment-meta">No extractable text on this page.</div>
          ) : (
            diffLines.map((ln, i) => (
              <div key={i} className={`diff-line is-${ln.kind}`}>
                <span>{ln.kind === 'added' ? '+ ' : ln.kind === 'removed' ? '− ' : '  '}</span>
                {ln.text}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
