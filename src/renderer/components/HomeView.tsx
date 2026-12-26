import { useState, useEffect } from 'react';
import { Clock, FileText, FolderOpen, Star, Trash2, AlertTriangle } from 'lucide-react';
import type { HistoryItem, HomeFilter } from '../../shared/types';
import { formatRelativeDate } from '../../shared/validation';
import { LogoMark } from './LogoMark';

interface HomeViewProps {
  history: HistoryItem[];
  filter: HomeFilter;
  onFilterChange: (filter: HomeFilter) => void;
  onOpenFileDialog: () => void;
  onOpenHistoryItem: (item: HistoryItem) => void;
  onToggleStar: (historyId: string) => void;
  onLocateItem: (historyId: string) => void;
  onRemoveItem: (historyId: string) => void;
}

export function HomeView({
  history,
  filter,
  onFilterChange,
  onOpenFileDialog,
  onOpenHistoryItem,
  onToggleStar,
  onLocateItem,
  onRemoveItem
}: HomeViewProps) {
  const visible = filter === 'starred' ? history.filter((h) => h.starred) : history;
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (visible.length === 0) return 0;
      return Math.min(prev, visible.length - 1);
    });
  }, [visible.length, filter]);

  const handleTableKeyDown = (e: React.KeyboardEvent) => {
    if (visible.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(visible.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = visible[selectedIndex];
      if (!item) return;
      if (item.exists) onOpenHistoryItem(item);
      else onLocateItem(item.id);
    } else if (e.key === ' ') {
      e.preventDefault();
      const item = visible[selectedIndex];
      if (item) onToggleStar(item.id);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      const item = visible[selectedIndex];
      if (item) onRemoveItem(item.id);
    }
  };

  return (
    <section className="home-view" aria-label="Home">
      <aside className="home-sidebar" aria-label="Home navigation">
        <div className="home-brand">
          <LogoMark size={22} />
          <strong>Folio PDF</strong>
        </div>

        <button type="button" className="home-open-btn" onClick={onOpenFileDialog}>
          <FolderOpen size={16} strokeWidth={2} />
          <span>Open file</span>
        </button>

        <button
          type="button"
          className={`home-nav-btn ${filter === 'recent' ? 'is-active' : ''}`}
          aria-pressed={filter === 'recent'}
          onClick={() => onFilterChange('recent')}
        >
          <Clock size={16} strokeWidth={1.8} />
          <span>Recent</span>
        </button>

        <button
          type="button"
          className={`home-nav-btn ${filter === 'starred' ? 'is-active' : ''}`}
          aria-pressed={filter === 'starred'}
          onClick={() => onFilterChange('starred')}
        >
          <Star size={16} strokeWidth={1.8} />
          <span>Starred</span>
        </button>

        <div className="home-sidebar-footer">
          Local Windows PDF reader. Documents stay on this device and are never uploaded.
        </div>
      </aside>

      <main className="home-main">
        <div className="home-header">
          <h1>{filter === 'starred' ? 'Starred files' : 'Recent files'}</h1>
          <span className="home-header-hint">Drop a PDF anywhere to open · Ctrl+O</span>
        </div>

        {visible.length === 0 ? (
          <div className="home-empty">
            {filter === 'starred' ? (
              <>
                <Star size={28} strokeWidth={1.6} color="#94a3b8" />
                <h2>No starred files yet</h2>
                <p>Star a document from its tab or the Recent list to keep it easy to find.</p>
              </>
            ) : (
              <>
                <FileText size={32} strokeWidth={1.5} color="#94a3b8" />
                <h2>No recent PDFs</h2>
                <p>Open a local PDF or drag a file into this window. Only files opened by Folio appear here.</p>
                <button type="button" className="btn-primary" onClick={onOpenFileDialog}>
                  Open PDF
                </button>
              </>
            )}
          </div>
        ) : (
          <div
            className="home-table-wrap"
            tabIndex={0}
            role="listbox"
            aria-label={filter === 'starred' ? 'Starred PDF files' : 'Recent PDF files'}
            onKeyDown={handleTableKeyDown}
          >
            <table className="home-table">
              <thead>
                <tr>
                  <th style={{ width: '38%' }}>Name</th>
                  <th style={{ width: '28%' }}>Location</th>
                  <th style={{ width: '12%' }}>Last opened</th>
                  <th style={{ width: '7%' }}>Pages</th>
                  <th style={{ width: '15%', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item, idx) => {
                  const selected = idx === selectedIndex;
                  return (
                    <tr
                      key={item.id}
                      role="option"
                      aria-selected={selected}
                      className={`home-row ${selected ? 'is-selected' : ''} ${!item.exists ? 'is-missing' : ''}`}
                      onClick={() => setSelectedIndex(idx)}
                      onDoubleClick={() => {
                        if (item.exists) onOpenHistoryItem(item);
                      }}
                    >
                      <td>
                        <div className="home-file-cell">
                          {item.exists ? (
                            <FileText size={16} strokeWidth={1.8} color="#2b6cb0" style={{ flexShrink: 0 }} />
                          ) : (
                            <AlertTriangle size={16} strokeWidth={1.8} color="#b45309" style={{ flexShrink: 0 }} />
                          )}
                          <span className="home-file-name" title={item.path}>
                            {item.name}
                          </span>
                          {!item.exists && <span className="home-missing-badge">Missing</span>}
                        </div>
                      </td>
                      <td style={{ color: '#64748b' }} title={item.directory}>
                        {item.directory}
                      </td>
                      <td style={{ color: '#475569' }}>{formatRelativeDate(item.lastOpenedAt)}</td>
                      <td style={{ color: '#475569', fontVariantNumeric: 'tabular-nums' }}>
                        {item.pageCount ?? '-'}
                      </td>
                      <td>
                        <div className="home-row-actions">
                          {item.exists ? (
                            <button
                              type="button"
                              className="inline-link-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenHistoryItem(item);
                              }}
                            >
                              Open
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="inline-link-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                onLocateItem(item.id);
                              }}
                            >
                              Locate
                            </button>
                          )}
                          <button
                            type="button"
                            className={`tab-star-btn ${item.starred ? 'is-starred' : ''}`}
                            aria-label={item.starred ? `Unstar ${item.name}` : `Star ${item.name}`}
                            aria-pressed={item.starred}
                            title={item.starred ? 'Remove star' : 'Star file'}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleStar(item.id);
                            }}
                          >
                            <Star size={14} strokeWidth={1.8} fill={item.starred ? '#d98a00' : 'none'} />
                          </button>
                          <button
                            type="button"
                            className="tab-close-btn"
                            aria-label={`Remove ${item.name} from list`}
                            title="Remove from list"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveItem(item.id);
                            }}
                          >
                            <Trash2 size={14} strokeWidth={1.8} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </section>
  );
}
