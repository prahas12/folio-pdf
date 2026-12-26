import { useEffect, useRef } from 'react';
import { ExternalLink } from 'lucide-react';

interface ExternalLinkModalProps {
  url: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ExternalLinkModal({ url, onConfirm, onCancel }: ExternalLinkModalProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ext-link-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="ext-link-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ExternalLink size={18} color="#0165dc" />
          Open external link?
        </h2>
        <p style={{ margin: 0, color: '#4a4a4a' }}>
          This PDF link wants to leave Folio and open the following address in your default application:
        </p>
        <div className="modal-url">{url}</div>
        <div className="status-actions">
          <button ref={cancelRef} type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={onConfirm}>
            Open link
          </button>
        </div>
      </div>
    </div>
  );
}
