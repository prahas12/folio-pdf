import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldCheck, X } from 'lucide-react';
import type { OpResult, PreflightReport } from '../../shared/types';

interface PreflightModalProps {
  docId: string;
  docName: string;
  password?: string;
  onOpenOutput: (path: string) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function PreflightModal({ docId, docName, password, onOpenOutput, onClose, onNotify }: PreflightModalProps) {
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyFix, setBusyFix] = useState(false);
  const [fixResult, setFixResult] = useState<OpResult | null>(null);

  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [subject, setSubject] = useState('');
  const [language, setLanguage] = useState('en-US');

  const runAudit = async () => {
    setLoading(true);
    try {
      const res = await window.folio.preflightAudit(docId, password);
      if (res.ok) {
        setReport(res);
        setTitle(res.summary.title || docName.replace(/\.pdf$/i, ''));
        setAuthor(res.summary.author || '');
        setSubject(res.summary.subject || '');
        setLanguage(res.summary.language || 'en-US');
      } else {
        onNotify(res.error || 'Preflight audit failed.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Preflight audit failed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runAudit();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  const handleFixMetadata = async () => {
    setBusyFix(true);
    setFixResult(null);
    try {
      const res = await window.folio.fixMetadata(docId, {
        password,
        title: title.trim(),
        author: author.trim(),
        subject: subject.trim(),
        language: language.trim() || 'en-US'
      });
      if (res.cancelled) return;
      setFixResult(res);
      if (res.ok) onNotify('Saved copy with updated accessibility metadata and /Lang tag.');
      else onNotify(res.error || 'Could not update metadata.');
    } finally {
      setBusyFix(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(620px, 100%)', maxHeight: '88vh', overflowY: 'auto' }} role="dialog" aria-modal="true" aria-label={`Preflight and Accessibility check · ${docName}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} color="#0f766e" />
            Preflight &amp; Accessibility · {docName}
          </h2>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {loading && <div className="bookmarks-empty">Scanning fonts, images, language tag, form fields, and signatures…</div>}

        {report && !loading && (
          <>
            <div className="pro-row-3" style={{ gap: 8 }}>
              <div className="pf-stat is-pass"><strong>{report.summary.passed}</strong><span>Passed</span></div>
              <div className="pf-stat is-warn"><strong>{report.summary.warnings}</strong><span>Warnings</span></div>
              <div className="pf-stat is-info"><strong>{report.summary.total}</strong><span>Total Checks</span></div>
            </div>

            <div className="pf-list">
              {report.checks.map((c, idx) => (
                <div key={idx} className={`pf-row is-${c.status}`}>
                  <span className="pf-icon">
                    {c.status === 'pass' ? <CheckCircle2 size={15} color="#15803d" /> : c.status === 'warn' ? <AlertTriangle size={15} color="#b45309" /> : <Info size={15} color="#0369a1" />}
                  </span>
                  <div className="pf-content">
                    <strong>{c.name}</strong>
                    <div className="comment-meta">{c.detail}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="pro-form-card">
              <strong style={{ fontSize: 12.5 }}>Quick Accessibility Fix (Title, Author, Subject &amp; <code>/Lang</code>)</strong>
              <div className="pro-row-2">
                <label className="pro-label">Title<input type="text" className="pro-input" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                <label className="pro-label">Language tag<input type="text" className="pro-input" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="en-US" /></label>
              </div>
              <div className="pro-row-2">
                <label className="pro-label">Author<input type="text" className="pro-input" value={author} onChange={(e) => setAuthor(e.target.value)} /></label>
                <label className="pro-label">Subject<input type="text" className="pro-input" value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" className="btn-secondary" onClick={() => void runAudit()}>Re-scan</button>
                <button type="button" className="btn-primary" disabled={busyFix} onClick={() => void handleFixMetadata()}>
                  {busyFix ? 'Saving…' : 'Fix Metadata & Save Copy As…'}
                </button>
              </div>
            </div>
          </>
        )}

        {fixResult && (
          <div className={fixResult.ok ? 'pro-success-box' : 'pro-result-err'}>
            <strong>{fixResult.ok ? 'Accessible copy saved' : fixResult.error || 'Failed'}</strong>
            {fixResult.ok && fixResult.outputPath && (
              <>
                <div className="comment-meta" style={{ wordBreak: 'break-all' }}>{fixResult.outputPath}</div>
                <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(fixResult.outputPath!)}>
                  Open fixed copy in tab
                </button>
              </>
            )}
          </div>
        )}

        <div className="status-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
