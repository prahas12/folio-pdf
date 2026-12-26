import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';

interface FindBarProps {
  query: string;
  caseSensitive: boolean;
  totalMatches: number;
  activeIndex: number;
  searching: boolean;
  focusToken: number;
  onQueryChange: (query: string) => void;
  onToggleCaseSensitive: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function FindBar({
  query,
  caseSensitive,
  totalMatches,
  activeIndex,
  searching,
  focusToken,
  onQueryChange,
  onToggleCaseSensitive,
  onNext,
  onPrev,
  onSubmit,
  onClose
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  const hasQuery = query.length > 0;
  const counterLabel = !hasQuery
    ? ''
    : searching
      ? '…'
      : totalMatches === 0
        ? '0/0'
        : `${activeIndex + 1}/${totalMatches}`;

  return (
    <div className="find-bar" role="search" aria-label="Find in document">
      <div className="find-input-wrap">
        <input
          ref={inputRef}
          type="text"
          className="find-input"
          placeholder="Find in document"
          aria-label="Find query"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onSubmit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
      </div>

      {counterLabel && (
        <span
          className={`find-counter ${hasQuery && !searching && totalMatches === 0 ? 'is-zero' : ''}`}
          aria-live="polite"
        >
          {counterLabel}
        </span>
      )}

      <button
        type="button"
        className="find-btn"
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        disabled={totalMatches === 0}
        onClick={onPrev}
      >
        <ChevronLeft size={16} strokeWidth={2} />
      </button>

      <button
        type="button"
        className="find-btn"
        aria-label="Next match"
        title="Next match (Enter)"
        disabled={totalMatches === 0}
        onClick={onNext}
      >
        <ChevronRight size={16} strokeWidth={2} />
      </button>

      <button
        type="button"
        className={`find-btn ${caseSensitive ? 'is-toggled' : ''}`}
        aria-label="Match case"
        aria-pressed={caseSensitive}
        title="Match case"
        onClick={onToggleCaseSensitive}
      >
        <span className="find-case-label">Aa</span>
      </button>

      <button
        type="button"
        className="find-btn"
        aria-label="Close Find"
        title="Close (Escape)"
        onClick={onClose}
      >
        <X size={15} strokeWidth={2} />
      </button>
    </div>
  );
}
