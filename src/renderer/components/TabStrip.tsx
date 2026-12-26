import { Copy, Home, Minus, Plus, Square, Star, X } from 'lucide-react';
import type { DocumentTabState } from '../../shared/types';
import { LogoMark } from './LogoMark';

interface TabStripProps {
  tabs: DocumentTabState[];
  activeTabId: string | null;
  isHomeActive: boolean;
  isMaximized: boolean;
  onSelectHome: () => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onToggleStarTab: (tabId: string) => void;
  onOpenFile: () => void;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onCloseWindow: () => void;
}

export function TabStrip({
  tabs,
  activeTabId,
  isHomeActive,
  isMaximized,
  onSelectHome,
  onSelectTab,
  onCloseTab,
  onToggleStarTab,
  onOpenFile,
  onMinimize,
  onToggleMaximize,
  onCloseWindow
}: TabStripProps) {
  return (
    <header className="tab-strip" role="banner">
      <button
        type="button"
        className="tab-brand-btn"
        onClick={onSelectHome}
        aria-label="Folio PDF home"
        title="Folio PDF"
      >
        <LogoMark size={16} />
        <span>Folio</span>
      </button>

      <button
        type="button"
        className={`tab-home-btn ${isHomeActive ? 'is-active' : ''}`}
        onClick={onSelectHome}
        aria-label="Home"
        aria-pressed={isHomeActive}
        title="Home"
      >
        <Home size={16} strokeWidth={1.8} />
      </button>

      <div className="tabs-scroll" role="tablist" aria-label="Open documents">
        {tabs.map((tab) => {
          const active = !isHomeActive && tab.tabId === activeTabId;
          return (
            <div
              key={tab.tabId}
              className={`tab-item ${active ? 'is-active' : ''}`}
              role="presentation"
            >
              <button
                type="button"
                className={`tab-star-btn ${tab.starred ? 'is-starred' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleStarTab(tab.tabId);
                }}
                aria-label={tab.starred ? `Unstar ${tab.name}` : `Star ${tab.name}`}
                aria-pressed={tab.starred}
                disabled={!tab.historyId}
                title={
                  tab.historyId
                    ? tab.starred
                      ? 'Remove from Starred'
                      : 'Add to Starred'
                    : 'Unsaved dropped file cannot be starred'
                }
              >
                <Star size={13} strokeWidth={1.8} fill={tab.starred ? '#d98a00' : 'none'} />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="tab-title-btn"
                onClick={() => onSelectTab(tab.tabId)}
                title={`${tab.path || tab.name}${tab.dirty ? ' (Unsaved changes)' : ''}`}
              >
                {tab.dirty && <span className="tab-dirty-dot" aria-label="unsaved changes">• </span>}
                {tab.name}
              </button>
              <button
                type="button"
                className="tab-close-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.tabId);
                }}
                aria-label={`Close ${tab.name}`}
                title="Close tab (Ctrl+W)"
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="tab-new-btn"
          onClick={onOpenFile}
          aria-label="Open PDF file"
          title="Open PDF (Ctrl+O)"
        >
          <Plus size={13} strokeWidth={2} />
          <span>Open</span>
        </button>
      </div>

      <div className="window-controls" role="group" aria-label="Window controls">
        <button type="button" className="win-btn" onClick={onMinimize} aria-label="Minimize" title="Minimize">
          <Minus size={14} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="win-btn"
          onClick={onToggleMaximize}
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
          title={isMaximized ? 'Restore' : 'Maximize'}
        >
          {isMaximized ? <Copy size={12} strokeWidth={1.6} /> : <Square size={11} strokeWidth={1.6} />}
        </button>
        <button type="button" className="win-btn win-close" onClick={onCloseWindow} aria-label="Close window" title="Close">
          <X size={15} strokeWidth={1.6} />
        </button>
      </div>
    </header>
  );
}
