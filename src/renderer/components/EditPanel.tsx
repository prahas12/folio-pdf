import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Crosshair, Image as ImageIcon, Plus, Rows3, Type } from 'lucide-react';
import type { ImageInfo, OpResult, PickedPlacement, TextBlockInfo, TextSpanInfo } from '../../shared/types';

interface EditPanelProps {
  docId: string;
  password?: string;
  currentPage: number;
  hasSignatures: boolean;
  pickedPlacement: PickedPlacement | null;
  onStartPickAddText: () => void;
  onClearPickedPlacement: () => void;
  onOpenOutput: (outputPath: string) => void;
  onNotify: (msg: string) => void;
}

type EditTab = 'existing-text' | 'paragraphs' | 'add-text' | 'replace-image';

export function EditPanel({
  docId,
  password,
  currentPage,
  hasSignatures,
  pickedPlacement,
  onStartPickAddText,
  onClearPickedPlacement,
  onOpenOutput,
  onNotify
}: EditPanelProps) {
  const [tab, setTab] = useState<EditTab>('existing-text');
  const [spans, setSpans] = useState<TextSpanInfo[]>([]);
  const [blocks, setBlocks] = useState<TextBlockInfo[]>([]);
  const [images, setImages] = useState<ImageInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedSpan, setSelectedSpan] = useState<TextSpanInfo | null>(null);
  const [selectedBlock, setSelectedBlock] = useState<TextBlockInfo | null>(null);
  const [replacementText, setReplacementText] = useState('');
  const [blockText, setBlockText] = useState('');
  const [blockAlign, setBlockAlign] = useState(0);
  const [editSize, setEditSize] = useState(12);
  const [editColor, setEditColor] = useState('#111827');

  // Add text state (explicitly separate from Edit existing text!)
  const [addTextVal, setAddTextVal] = useState('');
  const [addX, setAddX] = useState(72);
  const [addY, setAddY] = useState(100);
  const [addSize, setAddSize] = useState(14);
  const [addFont, setAddFont] = useState('helv');
  const [addColor, setAddColor] = useState('#111827');

  const [lastResult, setLastResult] = useState<OpResult | null>(null);
  const [busy, setBusy] = useState(false);

  const reqSeqRef = useRef(0);

  const loadPageObjects = async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const info = await window.folio.inspectDocument(docId, {
        password,
        includeSpans: true,
        includeBlocks: true,
        includeImages: true,
        pageIndex: currentPage - 1
      });
      if (seq !== reqSeqRef.current) return;
      setSpans(info.spans ?? []);
      setBlocks(info.blocks ?? []);
      setImages(info.images ?? []);
      setSelectedSpan(null);
      setSelectedBlock(null);
      setReplacementText('');
      setBlockText('');
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      onNotify(err instanceof Error ? err.message : 'Unable to inspect page objects.');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadPageObjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, currentPage]);

  useEffect(() => {
    if (pickedPlacement && pickedPlacement.kind === 'add-text') {
      setTab('add-text');
      setAddX(Math.round(pickedPlacement.point[0]));
      setAddY(Math.round(pickedPlacement.point[1]));
      onClearPickedPlacement();
    }
  }, [pickedPlacement, onClearPickedPlacement]);

  const handleApplyBlockEdit = async () => {
    if (!selectedBlock) return;
    setBusy(true);
    setLastResult(null);
    try {
      const res = await window.folio.editBlock(docId, {
        password,
        pageIndex: selectedBlock.pageIndex,
        bbox: selectedBlock.bbox,
        oldText: selectedBlock.text,
        newText: blockText,
        font: selectedBlock.font,
        fontSize: editSize,
        color: editColor,
        flags: selectedBlock.flags,
        align: blockAlign
      });
      if (res.cancelled) return;
      setLastResult(res);
      if (res.ok) onNotify('Saved reflowed paragraph into new PDF copy.');
      else onNotify(res.error || 'Paragraph edit failed.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Paragraph edit failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyTextEdit = async () => {
    if (!selectedSpan) return;
    setBusy(true);
    setLastResult(null);
    try {
      const res = await window.folio.editText(docId, {
        password,
        pageIndex: selectedSpan.pageIndex,
        bbox: selectedSpan.bbox,
        origin: selectedSpan.origin,
        oldText: selectedSpan.text,
        newText: replacementText,
        font: selectedSpan.font,
        fontSize: editSize,
        color: editColor,
        flags: selectedSpan.flags
      });
      if (res.cancelled) return;
      setLastResult(res);
      if (res.ok) {
        onNotify('Saved edited copy with original text removed from content stream.');
      } else {
        onNotify(res.error || 'Edit failed.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Edit failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddText = async () => {
    if (!addTextVal.trim()) return;
    setBusy(true);
    setLastResult(null);
    try {
      const res = await window.folio.addText(docId, {
        password,
        pageIndex: currentPage - 1,
        x: addX,
        y: addY,
        text: addTextVal,
        fontSize: addSize,
        fontFamily: addFont,
        color: addColor
      });
      if (res.cancelled) return;
      setLastResult(res);
      if (res.ok) onNotify('Added selectable text into new PDF copy.');
      else onNotify(res.error || 'Could not add text.');
    } finally {
      setBusy(false);
    }
  };

  const handleReplaceImage = async (img: ImageInfo) => {
    const picked = await window.folio.openSingleImageDialog();
    if (picked.cancelled || !picked.path) return;
    setBusy(true);
    setLastResult(null);
    try {
      const res = await window.folio.replaceImage(docId, {
        password,
        pageIndex: img.pageIndex,
        xref: img.xref,
        imagePath: picked.path
      });
      if (res.cancelled) return;
      setLastResult(res);
      if (res.ok) onNotify('Replaced embedded image stream in new PDF copy.');
      else onNotify(res.error || 'Image replacement failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pro-panel-body">
      {hasSignatures && (
        <div className="pro-warn-box">
          <AlertTriangle size={14} />
          <span>This PDF has digital signatures. Editing existing content is blocked to protect signature validity.</span>
        </div>
      )}

      <div className="pro-filter-row" role="tablist" aria-label="Edit mode">
        <button type="button" role="tab" aria-selected={tab === 'existing-text'} className={`pro-chip ${tab === 'existing-text' ? 'is-active' : ''}`} onClick={() => setTab('existing-text')}>
          <Type size={12} /> Lines
        </button>
        <button type="button" role="tab" aria-selected={tab === 'paragraphs'} className={`pro-chip ${tab === 'paragraphs' ? 'is-active' : ''}`} onClick={() => setTab('paragraphs')}>
          <Rows3 size={12} /> Paragraphs
        </button>
        <button type="button" role="tab" aria-selected={tab === 'add-text'} className={`pro-chip ${tab === 'add-text' ? 'is-active' : ''}`} onClick={() => setTab('add-text')}>
          <Plus size={12} /> Add text
        </button>
        <button type="button" role="tab" aria-selected={tab === 'replace-image'} className={`pro-chip ${tab === 'replace-image' ? 'is-active' : ''}`} onClick={() => setTab('replace-image')}>
          <ImageIcon size={12} /> Image
        </button>
      </div>

      <div className="pro-note">Page {currentPage} · Saves to a new copy (original untouched).</div>

      {tab === 'existing-text' && (
        <>
          <div className="pro-hint">
            Removes old text tokens directly from the PDF content stream (no white rectangle overlay) and inserts selectable text.
          </div>
          {loading ? (
            <div className="bookmarks-empty">Inspecting text spans…</div>
          ) : spans.length === 0 ? (
            <div className="bookmarks-empty">No editable text runs found on page {currentPage}. Try Scan &amp; OCR for scanned pages.</div>
          ) : (
            <div className="span-list">
              {spans.map((sp, i) => {
                const isSel = selectedSpan === sp;
                return (
                  <button
                    key={`${i}-${sp.bbox[0]}`}
                    type="button"
                    className={`span-item ${isSel ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedSpan(sp);
                      setReplacementText(sp.text);
                      setEditSize(sp.size);
                      setEditColor(sp.color);
                    }}
                  >
                    <span className="span-text">{sp.text}</span>
                    <span className="span-meta">
                      {sp.font} · {sp.size}pt{sp.matchedFontName ? ` → ${sp.matchedFontName}` : ''}{sp.isSubset ? ' · subset' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {selectedSpan && (
            <div className="pro-form-card">
              {selectedSpan.matchedFontName && (
                <div className="pro-hint">Matched Windows TTF: <strong>{selectedSpan.matchedFontName}</strong></div>
              )}
              {selectedSpan.isSubset && !selectedSpan.matchedFontName && (
                <div className="pro-warn-box">
                  <AlertTriangle size={13} />
                  <span>Embedded subset font detected ({selectedSpan.font}). Replacement maps cleanly to nearest standard PDF font.</span>
                </div>
              )}
              <label className="pro-label">
                Replacement text
                <input
                  type="text"
                  className="pro-input"
                  value={replacementText}
                  onChange={(e) => setReplacementText(e.target.value)}
                />
              </label>
              <div className="pro-row-2">
                <label className="pro-label">
                  Size (pt)
                  <input type="number" className="pro-input" min={6} max={144} step={0.5} value={editSize} onChange={(e) => setEditSize(Number(e.target.value))} />
                </label>
                <label className="pro-label">
                  Color
                  <input type="color" className="pro-color" value={editColor} onChange={(e) => setEditColor(e.target.value)} />
                </label>
              </div>
              <button type="button" className="btn-primary" disabled={busy || hasSignatures} onClick={() => void handleApplyTextEdit()}>
                {busy ? 'Applying…' : 'Replace text & Save As…'}
              </button>
            </div>
          )}
        </>
      )}

      {tab === 'paragraphs' && (
        <>
          <div className="pro-hint">
            Multi-line paragraph reflow editing with matched Windows TTF font embedding and zero white-box overlay.
          </div>
          {loading ? (
            <div className="bookmarks-empty">Inspecting paragraphs…</div>
          ) : blocks.length === 0 ? (
            <div className="bookmarks-empty">No editable paragraph blocks found on page {currentPage}.</div>
          ) : (
            <div className="span-list">
              {blocks.map((blk, i) => {
                const isSel = selectedBlock === blk;
                return (
                  <button
                    key={`${i}-${blk.bbox[0]}-${blk.bbox[1]}`}
                    type="button"
                    className={`span-item ${isSel ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedBlock(blk);
                      setBlockText(blk.text);
                      setEditSize(blk.size);
                      setEditColor(blk.color);
                      setBlockAlign(0);
                    }}
                  >
                    <span className="span-text">{blk.text.replace(/\n/g, ' ')}</span>
                    <span className="span-meta">
                      {blk.lineCount} line(s) · {blk.size}pt{blk.matchedFontName ? ` → ${blk.matchedFontName}` : ` · ${blk.font}`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {selectedBlock && (
            <div className="pro-form-card">
              {selectedBlock.matchedFontName && (
                <div className="pro-hint">Matched Windows TTF: <strong>{selectedBlock.matchedFontName}</strong></div>
              )}
              <label className="pro-label">
                Paragraph text (reflows cleanly)
                <textarea className="comment-textarea" rows={4} value={blockText} onChange={(e) => setBlockText(e.target.value)} />
              </label>
              <div className="pro-row-3">
                <label className="pro-label">
                  Size (pt)
                  <input type="number" className="pro-input" min={6} max={96} step={0.5} value={editSize} onChange={(e) => setEditSize(Number(e.target.value))} />
                </label>
                <label className="pro-label">
                  Align
                  <select className="pro-input" value={blockAlign} onChange={(e) => setBlockAlign(Number(e.target.value))}>
                    <option value={0}>Left</option>
                    <option value={1}>Center</option>
                    <option value={2}>Right</option>
                    <option value={3}>Justify</option>
                  </select>
                </label>
                <label className="pro-label">
                  Color
                  <input type="color" className="pro-color" value={editColor} onChange={(e) => setEditColor(e.target.value)} />
                </label>
              </div>
              <button type="button" className="btn-primary" disabled={busy || hasSignatures} onClick={() => void handleApplyBlockEdit()}>
                {busy ? 'Reflowing…' : 'Reflow paragraph & Save As…'}
              </button>
            </div>
          )}
        </>
      )}

      {tab === 'add-text' && (
        <div className="pro-form-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <div className="pro-hint">Adds new selectable text without deleting existing content.</div>
            <button type="button" className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '4px 8px', whiteSpace: 'nowrap' }} onClick={onStartPickAddText}>
              <Crosshair size={12} /> Click page
            </button>
          </div>
          <label className="pro-label">
            Text to insert
            <input type="text" className="pro-input" placeholder="Enter new text…" value={addTextVal} onChange={(e) => setAddTextVal(e.target.value)} />
          </label>
          <div className="pro-row-2">
            <label className="pro-label">
              X (pt)
              <input type="number" className="pro-input" value={addX} onChange={(e) => setAddX(Number(e.target.value))} />
            </label>
            <label className="pro-label">
              Y (pt from top)
              <input type="number" className="pro-input" value={addY} onChange={(e) => setAddY(Number(e.target.value))} />
            </label>
          </div>
          <div className="pro-row-2">
            <label className="pro-label">
              Font
              <select className="pro-input" value={addFont} onChange={(e) => setAddFont(e.target.value)}>
                <option value="helv">Helvetica</option>
                <option value="hebo">Helvetica Bold</option>
                <option value="tiro">Times Roman</option>
                <option value="tibo">Times Bold</option>
                <option value="cour">Courier</option>
              </select>
            </label>
            <label className="pro-label">
              Size / Color
              <div style={{ display: 'flex', gap: 6 }}>
                <input type="number" className="pro-input" style={{ width: 64 }} value={addSize} min={6} max={96} onChange={(e) => setAddSize(Number(e.target.value))} />
                <input type="color" className="pro-color" value={addColor} onChange={(e) => setAddColor(e.target.value)} />
              </div>
            </label>
          </div>
          <button type="button" className="btn-primary" disabled={busy || !addTextVal.trim()} onClick={() => void handleAddText()}>
            {busy ? 'Saving…' : 'Add text & Save As…'}
          </button>
        </div>
      )}

      {tab === 'replace-image' && (
        <div className="span-list">
          {loading ? (
            <div className="bookmarks-empty">Inspecting embedded images…</div>
          ) : images.length === 0 ? (
            <div className="bookmarks-empty">No raster images found on page {currentPage}. (Vector illustrations are drawn directly with PDF paths.)</div>
          ) : (
            images.map((img) => (
              <div key={img.xref} className="comment-card">
                <div className="comment-card-head">
                  <strong>Image xref #{img.xref}</strong>
                  <span className="comment-page-tag">{img.widthPx}×{img.heightPx} px</span>
                </div>
                <div className="comment-meta">Bounds: [{img.bbox.map((v) => Math.round(v)).join(', ')}]</div>
                <button type="button" className="btn-secondary" disabled={busy || hasSignatures} onClick={() => void handleReplaceImage(img)}>
                  Choose replacement image…
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {lastResult && lastResult.ok && lastResult.outputPath && (
        <div className="pro-success-box">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <CheckCircle2 size={15} color="#15803d" />
            <strong>Saved new copy</strong>
          </div>
          {typeof lastResult.oldTextRemoved === 'boolean' && (
            <div className="comment-meta">
              Old text removed: <strong>{lastResult.oldTextRemoved ? 'YES' : 'NO'}</strong> · Replacement selectable: <strong>{lastResult.newTextSelectable ? 'YES' : 'NO'}</strong>
            </div>
          )}
          {lastResult.warnings && lastResult.warnings.length > 0 && (
            <div className="comment-meta">{lastResult.warnings.join(' ')}</div>
          )}
          <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(lastResult.outputPath!)}>
            Open edited copy in tab
          </button>
        </div>
      )}
    </div>
  );
}
