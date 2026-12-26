import { useEffect } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { LogoMark } from './LogoMark';

interface AboutModalProps {
  version: string;
  onClose: () => void;
}

export function AboutModal({ version, onClose }: AboutModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(520px, 100%)' }} role="dialog" aria-modal="true" aria-label="About Folio PDF" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <LogoMark size={20} />
            Folio PDF {version}
          </h2>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="pro-success-box" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <ShieldCheck size={16} color="#15803d" />
          <span>100% offline &amp; local. Zero cloud uploads, zero accounts, zero telemetry, zero ads.</span>
        </div>

        <div style={{ fontSize: 12.5, color: '#334155', lineHeight: 1.55 }}>
          <strong>Included open-source &amp; local components:</strong>
          <ul className="warn-list" style={{ marginTop: 6 }}>
            <li>Electron, React, TypeScript, Vite — MIT</li>
            <li>Mozilla PDF.js (<code>pdfjs-dist</code>) — Apache-2.0</li>
            <li><code>lucide-react</code> icons — ISC</li>
            <li><code>exceljs</code> (<code>.xlsx</code> export) — MIT</li>
            <li><code>pypdf</code> — BSD-3-Clause</li>
            <li><code>python-docx</code> &amp; <code>python-pptx</code> — MIT</li>
            <li><code>cryptography</code> (X.509 / PKCS#7 / PKCS#12) — Apache-2.0 / BSD</li>
            <li><code>Pillow</code> — HPND</li>
            <li><strong>PyMuPDF (MuPDF) — AGPL-3.0</strong> (free for local/personal/AGPL use; commercial closed-source redistribution requires an Artifex license or permissive replacement)</li>
            <li>Windows OCR (<code>Windows.Media.Ocr</code>) — built-in OS recognizer</li>
          </ul>
        </div>

        <div className="status-actions">
          <button type="button" className="btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
