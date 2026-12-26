import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Crosshair, FileKey2, PenTool, ShieldCheck, ShieldX } from 'lucide-react';
import type { OpResult, PdfRect, PickedPlacement, VerifiedSignature } from '../../shared/types';

interface SignaturesPanelProps {
  docId: string;
  password?: string;
  currentPage: number;
  pickedPlacement: PickedPlacement | null;
  onStartPickSignRect: () => void;
  onClearPickedPlacement: () => void;
  onOpenOutput: (outputPath: string) => void;
  onNotify: (msg: string) => void;
}

type SignTab = 'verify' | 'visual' | 'certificate';

export function SignaturesPanel({
  docId,
  password,
  currentPage,
  pickedPlacement,
  onStartPickSignRect,
  onClearPickedPlacement,
  onOpenOutput,
  onNotify
}: SignaturesPanelProps) {
  const [tab, setTab] = useState<SignTab>('verify');
  const [signatures, setSignatures] = useState<VerifiedSignature[]>([]);
  const [verifying, setVerifying] = useState(false);

  // Visual signature state
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const [typedName, setTypedName] = useState('');
  const [visualCaption, setVisualCaption] = useState('Visual signature');
  const [visualRect, setVisualRect] = useState<PdfRect>([46, 620, 240, 680]);
  const [visualPage, setVisualPage] = useState<number>(currentPage);
  const [hasInk, setHasInk] = useState(false);

  // Certificate signing state
  const [certName, setCertName] = useState('Jordan Rivera');
  const [certPassword, setCertPassword] = useState('');
  const [p12Path, setP12Path] = useState('');
  const [signReason, setSignReason] = useState('Approved and reviewed');
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<OpResult | null>(null);

  const runVerify = async () => {
    setVerifying(true);
    try {
      const res = await window.folio.verifySignatures(docId, password);
      setSignatures(res.signatures ?? []);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Signature verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    void runVerify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  useEffect(() => {
    setVisualPage(currentPage);
  }, [currentPage]);

  useEffect(() => {
    if (pickedPlacement && pickedPlacement.kind === 'sign-visual') {
      setTab('visual');
      setVisualPage(pickedPlacement.pageIndex + 1);
      const r = pickedPlacement.rect;
      if (Math.abs(r[2] - r[0]) >= 16 && Math.abs(r[3] - r[1]) >= 12) {
        setVisualRect([Math.round(r[0]), Math.round(r[1]), Math.round(r[2]), Math.round(r[3])]);
      } else {
        setVisualRect([
          Math.round(pickedPlacement.point[0]),
          Math.round(pickedPlacement.point[1]),
          Math.round(pickedPlacement.point[0] + 194),
          Math.round(pickedPlacement.point[1] + 60)
        ]);
      }
      onClearPickedPlacement();
    }
  }, [pickedPlacement, onClearPickedPlacement]);

  const clearPad = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
    setHasInk(false);
  };

  const renderTypedToPad = (name: string) => {
    setTypedName(name);
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!name.trim()) {
      setHasInk(false);
      return;
    }
    ctx.fillStyle = '#0f2942';
    ctx.font = 'italic 34px Georgia, serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, 14, c.height / 2);
    setHasInk(true);
  };

  const onPadDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const ctx = c.getContext('2d');
    if (!ctx) return;
    drawingRef.current = true;
    ctx.strokeStyle = '#0f2942';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPadMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx.stroke();
    setHasInk(true);
  };

  const onPadUp = () => {
    drawingRef.current = false;
  };

  const handlePlaceVisual = async () => {
    if (!canvasRef.current || !hasInk) return;
    setBusy(true);
    setLastResult(null);
    try {
      const dataUrl = canvasRef.current.toDataURL('image/png');
      const res = await window.folio.signVisual(docId, {
        password,
        pageIndex: Math.max(0, visualPage - 1),
        rect: visualRect,
        imageDataUrl: dataUrl,
        caption: visualCaption
      });
      if (res.cancelled) return;
      setLastResult(res);
      if (res.ok) onNotify('Visual signature placed in a new PDF copy.');
      else onNotify(res.error || 'Could not place visual signature.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTestCert = async () => {
    if (!certPassword) {
      onNotify('Enter a password to protect the generated .p12 identity.');
      return;
    }
    setBusy(true);
    try {
      const res = await window.folio.createTestCert({ commonName: certName, certPassword });
      if (res.cancelled) return;
      if (res.ok && res.outputPath) {
        setP12Path(res.outputPath);
        onNotify('Created self-signed local test identity (.p12).');
      } else {
        onNotify(res.error || 'Could not create certificate.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignWithCert = async () => {
    if (!p12Path) {
      onNotify('Choose or create a .p12 / .pfx signing identity first.');
      return;
    }
    setBusy(true);
    setLastResult(null);
    try {
      const res = await window.folio.signCertificate(docId, {
        p12Path,
        certPassword,
        pdfPassword: password,
        pageIndex: currentPage - 1,
        reason: signReason
      });
      if (res.cancelled) return;
      setLastResult(res);
      if (res.ok) onNotify('Document signed cryptographically with PKCS#7/CMS.');
      else onNotify(res.error || 'Certificate signing failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pro-panel-body">
      <div className="pro-filter-row" role="tablist" aria-label="Signature mode">
        <button type="button" role="tab" aria-selected={tab === 'verify'} className={`pro-chip ${tab === 'verify' ? 'is-active' : ''}`} onClick={() => setTab('verify')}>
          <ShieldCheck size={12} /> Verify
        </button>
        <button type="button" role="tab" aria-selected={tab === 'visual'} className={`pro-chip ${tab === 'visual' ? 'is-active' : ''}`} onClick={() => setTab('visual')}>
          <PenTool size={12} /> Visual stamp
        </button>
        <button type="button" role="tab" aria-selected={tab === 'certificate'} className={`pro-chip ${tab === 'certificate' ? 'is-active' : ''}`} onClick={() => setTab('certificate')}>
          <FileKey2 size={12} /> Certificate
        </button>
      </div>

      {tab === 'verify' && (
        <div className="comments-list">
          <button type="button" className="btn-secondary" disabled={verifying} onClick={() => void runVerify()}>
            {verifying ? 'Verifying…' : 'Re-verify signatures'}
          </button>
          {signatures.length === 0 ? (
            <div className="bookmarks-empty">No cryptographic signature fields found in this document.</div>
          ) : (
            signatures.map((sig) => (
              <div key={sig.fieldName} className="comment-card">
                <div className="comment-card-head">
                  <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {sig.valid ? <ShieldCheck size={15} color="#15803d" /> : <ShieldX size={15} color="#b91c1c" />}
                    {sig.subjectCN || sig.signerName || sig.fieldName}
                  </strong>
                  <span className={`sig-pill ${sig.valid ? 'is-ok' : 'is-bad'}`}>
                    {sig.valid ? 'Integrity OK' : 'Invalid / Altered'}
                  </span>
                </div>
                <div className="comment-meta">Field: {sig.fieldName}</div>
                {sig.reason && <div className="comment-meta">Reason: {sig.reason}</div>}
                {sig.trustStatus && <div className="comment-meta">{sig.trustStatus}</div>}
                {sig.reasonDetail && <div className="comment-meta">{sig.reasonDetail}</div>}
                {sig.error && <div className="status-error">{sig.error}</div>}
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'visual' && (
        <div className="pro-form-card">
          <div className="pro-warn-box">
            <AlertTriangle size={13} />
            <span><strong>Visual only:</strong> places an ink/typed image stamp. This is <em>not</em> a cryptographically verified certificate signature.</span>
          </div>
          <label className="pro-label">
            Type signature
            <input type="text" className="pro-input" placeholder="Or draw below…" value={typedName} onChange={(e) => renderTypedToPad(e.target.value)} />
          </label>
          <canvas
            ref={canvasRef}
            width={320}
            height={100}
            className="sig-pad"
            onPointerDown={onPadDown}
            onPointerMove={onPadMove}
            onPointerUp={onPadUp}
            onPointerCancel={onPadUp}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <button type="button" className="inline-link-btn" onClick={clearPad}>Clear</button>
            <button type="button" className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '3px 8px' }} onClick={onStartPickSignRect}>
              <Crosshair size={12} /> Drag box on page
            </button>
          </div>
          <div className="comment-meta">Target: page {visualPage} · [{visualRect.join(', ')}]</div>
          <label className="pro-label">
            Caption
            <input type="text" className="pro-input" value={visualCaption} onChange={(e) => setVisualCaption(e.target.value)} />
          </label>
          <button type="button" className="btn-primary" disabled={busy || !hasInk} onClick={() => void handlePlaceVisual()}>
            {busy ? 'Saving…' : 'Place visual signature & Save As…'}
          </button>
        </div>
      )}

      {tab === 'certificate' && (
        <div className="pro-form-card">
          <div className="pro-hint">
            Embeds a real ISO 32000-1 detached PKCS#7 / CMS signature over <code>/ByteRange</code>. Any later edit invalidates the signature. Passwords are never saved to disk.
          </div>
          <label className="pro-label">
            Signer name (for new test identity)
            <input type="text" className="pro-input" value={certName} onChange={(e) => setCertName(e.target.value)} />
          </label>
          <label className="pro-label">
            Identity password (.p12 / .pfx)
            <input type="password" className="pro-input" placeholder="Required" value={certPassword} onChange={(e) => setCertPassword(e.target.value)} />
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn-secondary"
              style={{ flex: 1 }}
              onClick={async () => {
                const picked = await window.folio.openP12Dialog();
                if (!picked.cancelled && picked.path) setP12Path(picked.path);
              }}
            >
              Choose .p12…
            </button>
            <button type="button" className="btn-secondary" style={{ flex: 1 }} disabled={busy} onClick={() => void handleCreateTestCert()}>
              Create test ID
            </button>
          </div>
          {p12Path && <div className="comment-meta" style={{ wordBreak: 'break-all' }}>ID: {p12Path}</div>}
          <label className="pro-label">
            Signing reason
            <input type="text" className="pro-input" value={signReason} onChange={(e) => setSignReason(e.target.value)} />
          </label>
          <button type="button" className="btn-primary" disabled={busy || !p12Path} onClick={() => void handleSignWithCert()}>
            {busy ? 'Signing…' : `Sign page ${currentPage} & Save As…`}
          </button>
        </div>
      )}

      {lastResult && lastResult.ok && lastResult.outputPath && (
        <div className="pro-success-box">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <CheckCircle2 size={15} color="#15803d" />
            <strong>Signed copy saved</strong>
          </div>
          {typeof lastResult.note === 'string' && <div className="comment-meta">{lastResult.note}</div>}
          <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(lastResult.outputPath!)}>
            Open signed copy in tab
          </button>
        </div>
      )}
    </div>
  );
}
