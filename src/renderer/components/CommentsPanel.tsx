import { useState } from 'react';
import { Eraser, Highlighter, MessageSquareText, PenLine, Trash2 } from 'lucide-react';
import type { PendingRedaction, UserAnnotation } from '../../shared/types';

interface CommentsPanelProps {
  annotations: UserAnnotation[];
  redactions: PendingRedaction[];
  onJumpToPage: (pageNumber: number) => void;
  onUpdateContent: (id: string, content: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onDeleteRedaction: (id: string) => void;
  onOpenRedactModal: () => void;
  onSaveAs: () => void;
  dirty: boolean;
}

type FilterKind = 'all' | 'highlight' | 'note' | 'ink' | 'redact';

export function CommentsPanel({
  annotations,
  redactions,
  onJumpToPage,
  onUpdateContent,
  onDeleteAnnotation,
  onDeleteRedaction,
  onOpenRedactModal,
  onSaveAs,
  dirty
}: CommentsPanelProps) {
  const [filter, setFilter] = useState<FilterKind>('all');

  const visibleAnnots = annotations.filter((a) => filter === 'all' || filter === a.type);
  const showRedactions = filter === 'all' || filter === 'redact';

  return (
    <div className="pro-panel-body">
      <div className="pro-filter-row" role="tablist" aria-label="Filter comments">
        {(['all', 'highlight', 'note', 'ink', 'redact'] as FilterKind[]).map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            className={`pro-chip ${filter === f ? 'is-active' : ''}`}
            onClick={() => setFilter(f)}
          >
            {f === 'all' ? 'All' : f === 'highlight' ? 'Highlights' : f === 'note' ? 'Notes' : f === 'ink' ? 'Ink' : 'Redacts'}
          </button>
        ))}
      </div>

      {dirty && (
        <div className="pro-banner">
          <span>Unsaved review/form edits</span>
          <button type="button" className="btn-primary-sm" onClick={onSaveAs}>
            Save As
          </button>
        </div>
      )}

      {visibleAnnots.length === 0 && (!showRedactions || redactions.length === 0) ? (
        <div className="bookmarks-empty">
          No items yet. Use the quick toolbar on the left to highlight text, draw ink, place sticky notes, or mark redactions.
        </div>
      ) : (
        <div className="comments-list">
          {visibleAnnots.map((ann) => {
            const Icon = ann.type === 'highlight' ? Highlighter : ann.type === 'ink' ? PenLine : MessageSquareText;
            return (
              <div key={ann.id} className="comment-card">
                <div className="comment-card-head">
                  <button
                    type="button"
                    className="comment-jump-btn"
                    onClick={() => onJumpToPage(ann.pageIndex + 1)}
                  >
                    <Icon size={14} color={ann.color || '#0165dc'} />
                    <strong style={{ textTransform: 'capitalize' }}>{ann.type}</strong>
                    <span className="comment-page-tag">Page {ann.pageIndex + 1}</span>
                  </button>
                  <button
                    type="button"
                    className="tab-close-btn"
                    aria-label={`Delete ${ann.type}`}
                    title="Delete"
                    onClick={() => onDeleteAnnotation(ann.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <textarea
                  className="comment-textarea"
                  rows={2}
                  placeholder={ann.type === 'note' ? 'Write sticky note…' : 'Add optional comment…'}
                  value={ann.content}
                  onChange={(e) => onUpdateContent(ann.id, e.target.value)}
                />
              </div>
            );
          })}

          {showRedactions && redactions.length > 0 && (
            <>
              <div className="pro-subhead-row">
                <span>Pending redactions ({redactions.length})</span>
                <button type="button" className="btn-danger-sm" onClick={onOpenRedactModal}>
                  Apply permanently…
                </button>
              </div>
              {redactions.map((r) => (
                <div key={r.id} className="comment-card is-redact">
                  <div className="comment-card-head">
                    <button
                      type="button"
                      className="comment-jump-btn"
                      onClick={() => onJumpToPage(r.pageIndex + 1)}
                    >
                      <Eraser size={14} color="#b91c1c" />
                      <strong>Redaction area</strong>
                      <span className="comment-page-tag">Page {r.pageIndex + 1}</span>
                    </button>
                    <button
                      type="button"
                      className="tab-close-btn"
                      aria-label="Remove redaction mark"
                      onClick={() => onDeleteRedaction(r.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div className="comment-meta">
                    Rect: [{r.rect.map((v) => Math.round(v)).join(', ')}] {r.label ? `· Label: ${r.label}` : ''}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
