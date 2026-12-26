import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileOutput, ScanSearch, ShieldCheck, X } from 'lucide-react';
import type { ActiveModal, OpResult, PatternHit, PendingRedaction } from '../../shared/types';
import { formatBytes } from '../../shared/editState';

interface ToolsModalProps {
  mode: Exclude<ActiveModal, null | 'organize' | 'compare' | 'about' | 'stamp' | 'preflight' | 'forms'>;
  docId: string | null;
  docName: string;
  password?: string;
  ocrLanguages: string[];
  redactions: PendingRedaction[];
  onClearRedactions: () => void;
  onOpenOutput: (path: string) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function ToolsModal({
  mode,
  docId,
  docName,
  password,
  ocrLanguages,
  redactions,
  onClearRedactions,
  onOpenOutput,
  onClose,
  onNotify
}: ToolsModalProps) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpResult | null>(null);

  // Split
  const [everyN, setEveryN] = useState(1);

  // Combine / Images->PDF
  const [pickedFiles, setPickedFiles] = useState<Array<{ name: string; path: string }>>([]);

  // Export
  const [exportFormat, setExportFormat] = useState<'docx' | 'xlsx' | 'pptx' | 'png'>('docx');
  const [pngDpi, setPngDpi] = useState(150);

  // Compress
  const [preset, setPreset] = useState<'balanced' | 'smaller' | 'maximum'>('balanced');

  // OCR
  const [ocrLang, setOcrLang] = useState(ocrLanguages[0] || 'en-US');
  const [skipTextPages, setSkipTextPages] = useState(true);
  const [ocrDpi, setOcrDpi] = useState(200);

  // Protect
  const [userPw, setUserPw] = useState('');
  const [ownerPw, setOwnerPw] = useState('');
  const [allowPrint, setAllowPrint] = useState(true);
  const [allowCopy, setAllowCopy] = useState(true);
  const [allowModify, setAllowModify] = useState(false);
  const [allowAnnotate, setAllowAnnotate] = useState(false);

  // Redact
  const [redactTermsRaw, setRedactTermsRaw] = useState('');
  const [scrubMeta, setScrubMeta] = useState(true);
  const [patternKinds, setPatternKinds] = useState<Array<'email' | 'phone' | 'ssn' | 'card' | 'url'>>(['email', 'phone', 'ssn', 'card']);
  const [patternHits, setPatternHits] = useState<PatternHit[]>([]);
  const [scanning, setScanning] = useState(false);

  const runPatternScan = async () => {
    if (!docId || patternKinds.length === 0) return;
    setScanning(true);
    try {
      const res = await window.folio.scanPatterns(docId, { password, kinds: patternKinds });
      if (res.ok) {
        setPatternHits(res.hits ?? []);
        onNotify(res.count > 0 ? `Found ${res.count} sensitive pattern hit(s).` : 'No matching PII patterns found.');
      } else {
        onNotify(res.error || 'Pattern scan failed.');
      }
    } finally {
      setScanning(false);
    }
  };

  const togglePatternKind = (k: 'email' | 'phone' | 'ssn' | 'card' | 'url') => {
    setPatternKinds((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const titleMap: Record<typeof mode, string> = {
    combine: 'Combine PDF files',
    split: `Split PDF · ${docName}`,
    'create-images': 'Create PDF from images',
    export: `Export & Convert · ${docName}`,
    compress: `Compress PDF · ${docName}`,
    ocr: `Scan & OCR · ${docName}`,
    protect: `Protect PDF (AES-256) · ${docName}`,
    redact: `Permanent Redaction · ${docName}`
  };

  const runAction = async () => {
    setBusy(true);
    setResult(null);
    try {
      let res: OpResult;
      if (mode === 'combine') {
        res = await window.folio.combinePdfs(pickedFiles.map((f) => f.path));
      } else if (mode === 'create-images') {
        res = await window.folio.imagesToPdf(pickedFiles.map((f) => f.path));
      } else if (!docId) {
        res = { ok: false, error: 'Open a PDF first.' };
      } else if (mode === 'split') {
        res = await window.folio.splitPdf(docId, { password, everyNPages: everyN });
      } else if (mode === 'export') {
        if (exportFormat === 'png') {
          res = await window.folio.exportPngs(docId, { password, dpi: pngDpi });
        } else {
          res = await window.folio.convertPdf(docId, { password, format: exportFormat });
        }
      } else if (mode === 'compress') {
        res = await window.folio.compressPdf(docId, { password, preset });
      } else if (mode === 'ocr') {
        res = await window.folio.ocrPdf(docId, { password, language: ocrLang, skipTextPages, dpi: ocrDpi });
      } else if (mode === 'protect') {
        res = await window.folio.protectPdf(docId, {
          currentPassword: password,
          userPassword: userPw,
          ownerPassword: ownerPw,
          permissions: { print: allowPrint, copy: allowCopy, modify: allowModify, annotate: allowAnnotate }
        });
      } else {
        const terms = [
          ...redactTermsRaw
            .split(/\r?\n|,/)
            .map((t) => t.trim())
            .filter(Boolean),
          ...patternHits.map((h) => h.text)
        ];
        const mergedRegions: PendingRedaction[] = [
          ...redactions,
          ...patternHits.map((h, i) => ({
            id: `pat-${i}-${h.pageIndex}`,
            pageIndex: h.pageIndex,
            rect: h.rect,
            label: h.kind.toUpperCase()
          }))
        ];
        res = await window.folio.applyRedaction(docId, {
          password,
          regions: mergedRegions,
          terms: Array.from(new Set(terms)),
          scrubMetadata: scrubMeta
        });
        if (res.ok && res.verified) {
          onClearRedactions();
          setPatternHits([]);
        }
      }

      if (res.cancelled) return;
      setResult(res);
      if (res.ok) onNotify(`${titleMap[mode]} completed.`);
      else onNotify(res.error || 'Operation failed.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Operation failed.';
      setResult({ ok: false, error: msg });
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(540px, 100%)' }} role="dialog" aria-modal="true" aria-label={titleMap[mode]} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{titleMap[mode]}</h2>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {(mode === 'combine' || mode === 'create-images') && (
          <div className="pro-form-card">
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                const picked =
                  mode === 'combine'
                    ? await window.folio.openMultiplePdfsForCombine()
                    : await window.folio.openImagesDialog();
                if (!picked.cancelled) setPickedFiles(picked.paths);
              }}
            >
              {mode === 'combine' ? 'Select PDF files…' : 'Select image files (PNG/JPG/WebP)…'}
            </button>
            {pickedFiles.length > 0 && (
              <ul className="picked-list">
                {pickedFiles.map((f, i) => (
                  <li key={`${f.path}-${i}`}>{i + 1}. {f.name}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {mode === 'split' && (
          <label className="pro-label">
            Pages per output file
            <input type="number" className="pro-input" min={1} max={100} value={everyN} onChange={(e) => setEveryN(Math.max(1, Number(e.target.value)))} />
          </label>
        )}

        {mode === 'export' && (
          <div className="pro-form-card">
            <div className="pro-filter-row">
              {(['docx', 'xlsx', 'pptx', 'png'] as const).map((fmt) => (
                <button key={fmt} type="button" className={`pro-chip ${exportFormat === fmt ? 'is-active' : ''}`} onClick={() => setExportFormat(fmt)}>
                  <FileOutput size={12} /> {fmt === 'docx' ? 'Word (.docx)' : fmt === 'xlsx' ? 'Excel (.xlsx)' : fmt === 'pptx' ? 'PowerPoint (.pptx)' : 'PNG images'}
                </button>
              ))}
            </div>
            {exportFormat === 'png' && (
              <label className="pro-label">
                PNG resolution (DPI)
                <select className="pro-input" value={pngDpi} onChange={(e) => setPngDpi(Number(e.target.value))}>
                  <option value={72}>72 DPI (Screen)</option>
                  <option value={150}>150 DPI (Standard)</option>
                  <option value={300}>300 DPI (High / Print)</option>
                </select>
              </label>
            )}
            <div className="pro-hint">
              Runs 100% offline. Complex multi-column layouts or borderless tables may differ slightly from the original PDF.
            </div>
          </div>
        )}

        {mode === 'compress' && (
          <div className="pro-form-card">
            <label className="pro-label">
              Optimization preset
              <select className="pro-input" value={preset} onChange={(e) => setPreset(e.target.value as typeof preset)}>
                <option value="balanced">Balanced (high image quality, up to 1800 px)</option>
                <option value="smaller">Smaller file (medium quality, up to 1200 px)</option>
                <option value="maximum">Maximum compression (up to 900 px)</option>
              </select>
            </label>
            <div className="pro-hint">Saves to a new copy and reports exact before/after byte sizes. Text stays vector and crisp.</div>
          </div>
        )}

        {mode === 'ocr' && (
          <div className="pro-form-card">
            <div className="pro-hint">
              Uses offline built-in Windows OCR (zero cloud uploads) to add an invisible, aligned, selectable text layer to scanned pages.
            </div>
            <div className="pro-row-2">
              <label className="pro-label">
                Language
                <select className="pro-input" value={ocrLang} onChange={(e) => setOcrLang(e.target.value)}>
                  {ocrLanguages.map((l) => (
                    <option key={l} value={l}>{l}</option>
                  ))}
                </select>
              </label>
              <label className="pro-label">
                Render DPI
                <select className="pro-input" value={ocrDpi} onChange={(e) => setOcrDpi(Number(e.target.value))}>
                  <option value={150}>150 DPI (Fast)</option>
                  <option value={200}>200 DPI (Balanced)</option>
                  <option value={300}>300 DPI (Best accuracy)</option>
                </select>
              </label>
            </div>
            <label className="pro-check">
              <input type="checkbox" checked={skipTextPages} onChange={(e) => setSkipTextPages(e.target.checked)} />
              Preserve pages that already contain searchable text
            </label>
          </div>
        )}

        {mode === 'protect' && (
          <div className="pro-form-card">
            <div className="pro-hint">
              Encrypts a new PDF copy with <strong>AES-256</strong>. Folio never stores or logs passwords.
            </div>
            <label className="pro-label">
              Document open password
              <input type="password" className="pro-input" placeholder="Required to open PDF" value={userPw} onChange={(e) => setUserPw(e.target.value)} />
            </label>
            <label className="pro-label">
              Permissions (owner) password (optional)
              <input type="password" className="pro-input" placeholder="Defaults to open password" value={ownerPw} onChange={(e) => setOwnerPw(e.target.value)} />
            </label>
            <div className="perm-grid">
              <label className="pro-check"><input type="checkbox" checked={allowPrint} onChange={(e) => setAllowPrint(e.target.checked)} /> Allow printing</label>
              <label className="pro-check"><input type="checkbox" checked={allowCopy} onChange={(e) => setAllowCopy(e.target.checked)} /> Allow copying text</label>
              <label className="pro-check"><input type="checkbox" checked={allowModify} onChange={(e) => setAllowModify(e.target.checked)} /> Allow editing</label>
              <label className="pro-check"><input type="checkbox" checked={allowAnnotate} onChange={(e) => setAllowAnnotate(e.target.checked)} /> Allow comments & forms</label>
            </div>
          </div>
        )}

        {mode === 'redact' && (
          <div className="pro-form-card">
            <div className="pro-warn-box">
              <AlertTriangle size={14} />
              <span>
                <strong>Permanent removal:</strong> strips underlying text tokens, overlapping image pixels, touching vector paths, annotations, and metadata into a clean fresh export. Verified independently with both PyMuPDF and pypdf.
              </span>
            </div>
            <div className="comment-meta">Marked rectangular areas on pages: <strong>{redactions.length}</strong></div>
            <div className="pro-form-card" style={{ padding: '8px 10px', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <strong style={{ fontSize: 12 }}>Smart Auto-Detect (PII)</strong>
                <button type="button" className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '3px 8px' }} disabled={scanning || patternKinds.length === 0} onClick={() => void runPatternScan()}>
                  <ScanSearch size={12} /> {scanning ? 'Scanning…' : 'Scan PDF'}
                </button>
              </div>
              <div className="pro-filter-row" style={{ margin: 0 }}>
                {([
                  ['email', 'Emails'],
                  ['phone', 'Phones'],
                  ['ssn', 'SSNs'],
                  ['card', 'Cards (Luhn)'],
                  ['url', 'URLs']
                ] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`pro-chip ${patternKinds.includes(k) ? 'is-active' : ''}`}
                    onClick={() => togglePatternKind(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {patternHits.length > 0 && (
                <div className="comment-meta">
                  Queued from scan: <strong>{patternHits.length}</strong> hit(s): {Array.from(new Set(patternHits.map((h) => `${h.kind}: ${h.text}`))).slice(0, 4).join(', ')}{patternHits.length > 4 ? '...' : ''}
                  {' '}<button type="button" className="inline-link-btn" onClick={() => setPatternHits([])}>Clear</button>
                </div>
              )}
            </div>
            <label className="pro-label">
              Additional words or phrases to redact across all pages (comma or newline separated)
              <textarea
                className="comment-textarea"
                rows={3}
                placeholder="e.g. Beacon, account number, confidential"
                value={redactTermsRaw}
                onChange={(e) => setRedactTermsRaw(e.target.value)}
              />
            </label>
            <label className="pro-check">
              <input type="checkbox" checked={scrubMeta} onChange={(e) => setScrubMeta(e.target.checked)} />
              Scrub metadata, XMP, JavaScript, attachments, and prior revisions
            </label>
          </div>
        )}

        <div className="status-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          <button
            type="button"
            className={mode === 'redact' ? 'btn-danger' : 'btn-primary'}
            disabled={
              busy ||
              (mode === 'combine' && pickedFiles.length < 2) ||
              (mode === 'create-images' && pickedFiles.length === 0) ||
              (mode === 'protect' && !userPw && !ownerPw) ||
              (mode === 'redact' && redactions.length === 0 && patternHits.length === 0 && !redactTermsRaw.trim())
            }
            onClick={() => void runAction()}
          >
            {busy ? 'Working…' : mode === 'redact' ? 'Apply Permanent Redaction…' : mode === 'protect' ? 'Encrypt & Save As…' : 'Run & Save…'}
          </button>
        </div>

        {result && (
          <div className={result.ok ? 'pro-success-box' : 'pro-result-err'}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {result.ok ? (
                mode === 'redact' && result.verified ? <ShieldCheck size={16} color="#15803d" /> : <CheckCircle2 size={15} color="#15803d" />
              ) : (
                <AlertTriangle size={15} />
              )}
              <strong>{result.ok ? 'Completed successfully' : result.error || 'Failed'}</strong>
            </div>

            {mode === 'compress' && result.ok && (
              <div className="comment-meta">
                {formatBytes(Number(result.beforeBytes || 0))} → <strong>{formatBytes(Number(result.afterBytes || 0))}</strong> ({String(result.savedPercent ?? 0)}% saved)
              </div>
            )}
            {mode === 'ocr' && result.ok && (
              <div className="comment-meta">
                OCR’d {String(result.pagesOcrd ?? 0)} page(s), preserved {String(result.pagesPreserved ?? 0)} text page(s), added <strong>{String(result.totalWordsAdded ?? 0)}</strong> searchable words ({String(result.language ?? '')}).
              </div>
            )}
            {mode === 'redact' && result.ok && (
              <div className="comment-meta">
                Redacted {String(result.redactedCount ?? 0)} item(s) · Dual-parser verification: <strong>{result.verified ? 'PASSED (0 leaks)' : 'CHECK WARNINGS'}</strong>
              </div>
            )}
            {mode === 'export' && result.ok && typeof result.tablesDetected === 'number' && (
              <div className="comment-meta">Tables detected: {result.tablesDetected} · Size: {formatBytes(Number(result.sizeBytes || 0))}</div>
            )}
            {result.outputPath && <div className="comment-meta" style={{ wordBreak: 'break-all' }}>{result.outputPath}</div>}
            {result.outputDir && <div className="comment-meta" style={{ wordBreak: 'break-all' }}>Folder: {result.outputDir}</div>}
            {result.warnings && result.warnings.length > 0 && (
              <ul className="warn-list">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            {result.ok && result.outputPath && result.outputPath.toLowerCase().endsWith('.pdf') && (
              <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(result.outputPath!)}>
                Open output PDF in tab
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
