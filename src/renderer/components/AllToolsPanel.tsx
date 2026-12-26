import {
  ClipboardList,
  Eraser,
  FileCheck2,
  FileDiff,
  FileOutput,
  FilePenLine,
  FilePlus2,
  Files,
  FormInput,
  LayoutGrid,
  Minimize2,
  PenTool,
  ScanText,
  Scissors,
  ShieldCheck,
  Stamp,
  X
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { ActiveModal, InspectorPanel } from '../../shared/types';

interface ToolAction {
  id: string;
  label: string;
  color: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number; color?: string }>;
  modal?: ActiveModal;
  panel?: InspectorPanel;
  requiresDoc?: boolean;
  hint: string;
}

const PRO_TOOLS: ToolAction[] = [
  { id: 'export', label: 'Export a PDF', color: '#0f766e', icon: FileOutput, modal: 'export', requiresDoc: true, hint: 'Convert to Word, Excel, PowerPoint, or PNG' },
  { id: 'edit', label: 'Edit a PDF', color: '#be185d', icon: FilePenLine, panel: 'edit', requiresDoc: true, hint: 'True text replacement, add text, replace images' },
  { id: 'create', label: 'Create a PDF', color: '#dc2626', icon: FilePlus2, modal: 'create-images', hint: 'Build a PDF from images' },
  { id: 'combine', label: 'Combine files', color: '#6d28d9', icon: Files, modal: 'combine', hint: 'Merge multiple PDFs with collision warnings' },
  { id: 'organize', label: 'Organize pages', color: '#15803d', icon: LayoutGrid, modal: 'organize', requiresDoc: true, hint: 'Reorder, duplicate, rotate, delete, extract' },
  { id: 'split', label: 'Split PDF', color: '#0369a1', icon: Scissors, modal: 'split', requiresDoc: true, hint: 'Split every N pages into new files' },
  { id: 'esign', label: 'Sign & verify', color: '#a21caf', icon: PenTool, panel: 'signatures', requiresDoc: true, hint: 'Visual stamp or PKCS#12 certificate signing' },
  { id: 'ocr', label: 'Scan & OCR', color: '#16a34a', icon: ScanText, modal: 'ocr', requiresDoc: true, hint: 'Offline Windows OCR for scanned PDFs' },
  { id: 'protect', label: 'Protect a PDF', color: '#4338ca', icon: ShieldCheck, modal: 'protect', requiresDoc: true, hint: 'AES-256 encryption and permissions' },
  { id: 'redact', label: 'Redact a PDF', color: '#b91c1c', icon: Eraser, modal: 'redact', requiresDoc: true, hint: 'Permanent removal verified by dual parsers' },
  { id: 'compress', label: 'Compress a PDF', color: '#b45309', icon: Minimize2, modal: 'compress', requiresDoc: true, hint: 'Reduce file size with before/after report' },
  { id: 'compare', label: 'Compare files', color: '#0e7490', icon: FileDiff, modal: 'compare', requiresDoc: true, hint: 'Side-by-side text and visual diff (Pro)' },
  { id: 'prepare-form', label: 'Prepare a form', color: '#2563eb', icon: FormInput, modal: 'forms', requiresDoc: true, hint: 'Add/remove text, checkbox, and dropdown AcroForm fields' },
  { id: 'stamp', label: 'Watermark & Bates', color: '#7c3aed', icon: Stamp, modal: 'stamp', requiresDoc: true, hint: 'Diagonal watermarks, headers, footers, page & Bates numbers' },
  { id: 'preflight', label: 'Preflight & check', color: '#0f766e', icon: FileCheck2, modal: 'preflight', requiresDoc: true, hint: 'Audit fonts, DPI, /Lang tag, metadata, and fix accessibility' },
  { id: 'forms', label: 'Fill & review', color: '#1d4ed8', icon: ClipboardList, panel: 'comments', requiresDoc: true, hint: 'Comments list and interactive form filling' }
];

interface AllToolsPanelProps {
  width: number;
  overlay: boolean;
  hasActiveDoc: boolean;
  onClose: () => void;
  onOpenModal: (modal: ActiveModal) => void;
  onOpenPanel: (panel: InspectorPanel) => void;
}

export function AllToolsPanel({ width, overlay, hasActiveDoc, onClose, onOpenModal, onOpenPanel }: AllToolsPanelProps) {
  return (
    <aside
      className={`all-tools-panel ${overlay ? 'is-overlay' : ''}`}
      style={{ width, minWidth: width }}
      aria-label="All tools"
    >
      <div className="pane-header all-tools-header">
        <h2 className="pane-title">All tools</h2>
        <button
          type="button"
          className="pane-close-btn"
          onClick={onClose}
          aria-label="Close All tools"
          title="Close All tools"
        >
          <X size={16} strokeWidth={2} />
        </button>
      </div>

      <div className="all-tools-list" role="list">
        {PRO_TOOLS.map((tool) => {
          const Icon = tool.icon;
          const disabled = Boolean(tool.requiresDoc && !hasActiveDoc);
          return (
            <button
              key={tool.id}
              type="button"
              role="listitem"
              className="tool-row"
              disabled={disabled}
              title={tool.hint}
              onClick={() => {
                if (tool.modal) onOpenModal(tool.modal);
                else if (tool.panel) onOpenPanel(tool.panel);
              }}
            >
              <span className="tool-icon-slot">
                <Icon size={17} strokeWidth={1.85} color={tool.color} />
              </span>
              <span className="tool-label">{tool.label}</span>
            </button>
          );
        })}
      </div>

      <div className="all-tools-footer">
        <strong>Folio PDF Pro · Local &amp; Offline</strong>
        <div>All edits save to a new copy by default. Originals stay protected.</div>
        <button
          type="button"
          className="inline-link-btn"
          style={{ marginTop: 6 }}
          onClick={() => onOpenModal('about')}
        >
          About &amp; licenses
        </button>
      </div>
    </aside>
  );
}
