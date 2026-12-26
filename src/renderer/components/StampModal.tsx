import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Hash, Stamp, X } from 'lucide-react';
import type { OpResult } from '../../shared/types';
import { formatBytes } from '../../shared/editState';

interface StampModalProps {
  docId: string;
  docName: string;
  password?: string;
  hasSignatures: boolean;
  onOpenOutput: (path: string) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function StampModal({ docId, docName, password, hasSignatures, onOpenOutput, onClose, onNotify }: StampModalProps) {
  const [kind, setKind] = useState<'watermark' | 'header-footer'>('watermark');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpResult | null>(null);

  // Watermark fields
  const [wmText, setWmText] = useState('CONFIDENTIAL');
  const [rotation, setRotation] = useState(45);
  const [opacity, setOpacity] = useState(0.22);
  const [wmSize, setWmSize] = useState(52);
  const [wmColor, setWmColor] = useState('#334155');

  // Header / Footer / Bates fields
  const [headerLeft, setHeaderLeft] = useState('');
  const [headerCenter, setHeaderCenter] = useState('');
  const [headerRight, setHeaderRight] = useState('{date}');
  const [footerLeft, setFooterLeft] = useState('');
  const [footerCenter, setFooterCenter] = useState('Page {page} of {pages}');
  const [footerRight, setFooterRight] = useState('{bates}');
  const [hfSize, setHfSize] = useState(9);
  const [hfColor, setHfColor] = useState('#334155');
  const [batesPrefix, setBatesPrefix] = useState('DOC-');
  const [batesDigits, setBatesDigits] = useState(6);
  const [batesStart, setBatesStart] = useState(1);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleApply = async () => {
    setBusy(true);
    setResult(null);
    try {
      const payload =
        kind === 'watermark'
          ? {
              password,
              kind: 'watermark' as const,
              text: wmText.trim() || 'CONFIDENTIAL',
              rotation,
              opacity,
              fontSize: wmSize,
              color: wmColor
            }
          : {
              password,
              kind: 'header-footer' as const,
              headerLeft,
              headerCenter,
              headerRight,
              footerLeft,
              footerCenter,
              footerRight,
              fontSize: hfSize,
              color: hfColor,
              opacity: 0.9,
              batesPrefix,
              batesDigits,
              batesStart
            };
      const res = await window.folio.applyStamp(docId, payload);
      if (res.cancelled) return;
      setResult(res);
      if (res.ok) onNotify(kind === 'watermark' ? 'Watermark applied to new PDF copy.' : 'Headers, footers, and numbering applied.');
      else onNotify(res.error || 'Could not apply stamp.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Operation failed.';
      setResult({ ok: false, error: msg });
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const batesPreview = `${batesPrefix}${String(Math.max(1, batesStart)).padStart(Math.max(2, Math.min(10, batesDigits)), '0')}`;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(560px, 100%)' }} role="dialog" aria-modal="true" aria-label={`Watermark and Bates numbering · ${docName}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Watermark, Headers &amp; Bates · {docName}</h2>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {hasSignatures && (
          <div className="pro-warn-box">
            <AlertTriangle size={14} />
            <span>This PDF is digitally signed. Adding watermarks or headers would invalidate the signature and is blocked.</span>
          </div>
        )}

        <div className="pro-filter-row" role="tablist" aria-label="Stamp mode">
          <button type="button" role="tab" aria-selected={kind === 'watermark'} className={`pro-chip ${kind === 'watermark' ? 'is-active' : ''}`} onClick={() => setKind('watermark')}>
            <Stamp size={12} /> Watermark
          </button>
          <button type="button" role="tab" aria-selected={kind === 'header-footer'} className={`pro-chip ${kind === 'header-footer' ? 'is-active' : ''}`} onClick={() => setKind('header-footer')}>
            <Hash size={12} /> Header / Footer / Bates
          </button>
        </div>

        {kind === 'watermark' ? (
          <div className="pro-form-card">
            <label className="pro-label">
              <span>Watermark text (supports <code>{'{page}'}</code>, <code>{'{pages}'}</code>, <code>{'{date}'}</code>)</span>
              <input type="text" className="pro-input" value={wmText} onChange={(e) => setWmText(e.target.value)} />
            </label>
            <div className="pro-row-2">
              <label className="pro-label">
                Angle (degrees)
                <input type="number" className="pro-input" min={-90} max={90} value={rotation} onChange={(e) => setRotation(Number(e.target.value))} />
              </label>
              <label className="pro-label">
                Font size (pt)
                <input type="number" className="pro-input" min={12} max={140} value={wmSize} onChange={(e) => setWmSize(Number(e.target.value))} />
              </label>
            </div>
            <div className="pro-row-2">
              <label className="pro-label">
                Opacity ({Math.round(opacity * 100)}%)
                <input type="range" min={0.05} max={0.9} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
              </label>
              <label className="pro-label">
                Color
                <input type="color" className="pro-color" value={wmColor} onChange={(e) => setWmColor(e.target.value)} />
              </label>
            </div>
          </div>
        ) : (
          <div className="pro-form-card">
            <div className="pro-hint">
              Available tokens: <code>{'{page}'}</code>, <code>{'{pages}'}</code>, <code>{'{date}'}</code>, <code>{'{bates}'}</code> (preview: <strong>{batesPreview}</strong>)
            </div>
            <div className="pro-row-3">
              <label className="pro-label">Header left<input type="text" className="pro-input" value={headerLeft} onChange={(e) => setHeaderLeft(e.target.value)} placeholder="Optional" /></label>
              <label className="pro-label">Header center<input type="text" className="pro-input" value={headerCenter} onChange={(e) => setHeaderCenter(e.target.value)} placeholder="Optional" /></label>
              <label className="pro-label">Header right<input type="text" className="pro-input" value={headerRight} onChange={(e) => setHeaderRight(e.target.value)} placeholder="{date}" /></label>
            </div>
            <div className="pro-row-3">
              <label className="pro-label">Footer left<input type="text" className="pro-input" value={footerLeft} onChange={(e) => setFooterLeft(e.target.value)} placeholder="Optional" /></label>
              <label className="pro-label">Footer center<input type="text" className="pro-input" value={footerCenter} onChange={(e) => setFooterCenter(e.target.value)} placeholder="Page {page} of {pages}" /></label>
              <label className="pro-label">Footer right<input type="text" className="pro-input" value={footerRight} onChange={(e) => setFooterRight(e.target.value)} placeholder="{bates}" /></label>
            </div>
            <div className="pro-row-3">
              <label className="pro-label">Bates prefix<input type="text" className="pro-input" value={batesPrefix} onChange={(e) => setBatesPrefix(e.target.value)} /></label>
              <label className="pro-label">Digits<input type="number" className="pro-input" min={2} max={10} value={batesDigits} onChange={(e) => setBatesDigits(Number(e.target.value))} /></label>
              <label className="pro-label">Start #<input type="number" className="pro-input" min={1} value={batesStart} onChange={(e) => setBatesStart(Number(e.target.value))} /></label>
            </div>
            <div className="pro-row-2">
              <label className="pro-label">Font size (pt)<input type="number" className="pro-input" min={6} max={24} value={hfSize} onChange={(e) => setHfSize(Number(e.target.value))} /></label>
              <label className="pro-label">Color<input type="color" className="pro-color" value={hfColor} onChange={(e) => setHfColor(e.target.value)} /></label>
            </div>
          </div>
        )}

        <div className="status-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || hasSignatures || (kind === 'watermark' && !wmText.trim())}
            onClick={() => void handleApply()}
          >
            {busy ? 'Applying…' : 'Apply & Save Copy As…'}
          </button>
        </div>

        {result && (
          <div className={result.ok ? 'pro-success-box' : 'pro-result-err'}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {result.ok ? <CheckCircle2 size={15} color="#15803d" /> : <AlertTriangle size={15} />}
              <strong>{result.ok ? `Applied to ${String(result.appliedPages ?? 0)} page(s)` : result.error || 'Failed'}</strong>
            </div>
            {result.ok && result.outputPath && (
              <>
                <div className="comment-meta" style={{ wordBreak: 'break-all' }}>
                  {result.outputPath} ({formatBytes(Number(result.sizeBytes || 0))})
                </div>
                <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(result.outputPath!)}>
                  Open stamped PDF in tab
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
