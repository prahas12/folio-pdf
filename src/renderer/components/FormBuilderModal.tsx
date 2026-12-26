import { useEffect, useState } from 'react';
import { AlertTriangle, Crosshair, FormInput, Plus, Trash2, X } from 'lucide-react';
import type { FormFieldDraft, FormWidgetInfo, OpResult, PdfRect, PickedPlacement } from '../../shared/types';
import { formatBytes } from '../../shared/editState';

interface FormBuilderModalProps {
  docId: string;
  docName: string;
  password?: string;
  currentPage: number;
  hasSignatures: boolean;
  existingWidgets: FormWidgetInfo[];
  draftFields: FormFieldDraft[];
  deletedFieldNames: string[];
  pickedPlacement: PickedPlacement | null;
  onDraftFieldsChange: (next: FormFieldDraft[]) => void;
  onDeletedFieldNamesChange: (next: string[]) => void;
  onStartDragPlace: (fieldType: 'text' | 'multiline' | 'checkbox' | 'dropdown') => void;
  onClearPickedPlacement: () => void;
  onOpenOutput: (path: string) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function FormBuilderModal({
  docId,
  docName,
  password,
  currentPage,
  hasSignatures,
  existingWidgets,
  draftFields,
  deletedFieldNames,
  pickedPlacement,
  onDraftFieldsChange,
  onDeletedFieldNamesChange,
  onStartDragPlace,
  onClearPickedPlacement,
  onOpenOutput,
  onClose,
  onNotify
}: FormBuilderModalProps) {
  const [fieldType, setFieldType] = useState<'text' | 'multiline' | 'checkbox' | 'dropdown'>('text');
  const [fieldName, setFieldName] = useState(`field_${draftFields.length + 1}`);
  const [pageIdx, setPageIdx] = useState(Math.max(0, currentPage - 1));
  const [rect, setRect] = useState<PdfRect>([72, 180, 260, 206]);
  const [defaultValue, setDefaultValue] = useState('');
  const [optionsRaw, setOptionsRaw] = useState('Option 1, Option 2, Option 3');
  const [required, setRequired] = useState(false);

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpResult | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (pickedPlacement && pickedPlacement.kind === 'form-field') {
      if (pickedPlacement.fieldType) setFieldType(pickedPlacement.fieldType);
      setPageIdx(pickedPlacement.pageIndex);
      const r = pickedPlacement.rect;
      const w = Math.abs(r[2] - r[0]);
      const h = Math.abs(r[3] - r[1]);
      if (w >= 8 && h >= 8) {
        setRect([Math.round(r[0]), Math.round(r[1]), Math.round(r[2]), Math.round(r[3])]);
      } else {
        const defaultW = pickedPlacement.fieldType === 'checkbox' ? 18 : 180;
        const defaultH = pickedPlacement.fieldType === 'checkbox' ? 18 : pickedPlacement.fieldType === 'multiline' ? 56 : 24;
        setRect([
          Math.round(pickedPlacement.point[0]),
          Math.round(pickedPlacement.point[1]),
          Math.round(pickedPlacement.point[0] + defaultW),
          Math.round(pickedPlacement.point[1] + defaultH)
        ]);
      }
      onClearPickedPlacement();
    }
  }, [pickedPlacement, onClearPickedPlacement]);

  const handleAddDraft = () => {
    const cleanName = fieldName.trim().replace(/\s+/g, '_');
    if (!cleanName) {
      onNotify('Enter a field name.');
      return;
    }
    const next: FormFieldDraft = {
      id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      pageIndex: pageIdx,
      fieldType,
      fieldName: cleanName,
      rect: [...rect] as PdfRect,
      defaultValue: defaultValue.trim(),
      options: fieldType === 'dropdown' ? optionsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      required
    };
    onDraftFieldsChange([...draftFields, next]);
    setFieldName(`field_${draftFields.length + 2}`);
    setDefaultValue('');
  };

  const toggleDeleteExisting = (name: string) => {
    if (deletedFieldNames.includes(name)) {
      onDeletedFieldNamesChange(deletedFieldNames.filter((n) => n !== name));
    } else {
      onDeletedFieldNamesChange([...deletedFieldNames, name]);
    }
  };

  const handleSave = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await window.folio.applyFormChanges(docId, {
        password,
        addedFields: draftFields.map(({ id: _id, ...rest }) => rest),
        deletedFieldNames
      });
      if (res.cancelled) return;
      setResult(res);
      if (res.ok) {
        onDraftFieldsChange([]);
        onDeletedFieldNamesChange([]);
        onNotify(`Saved PDF form (${String(res.createdCount ?? 0)} added, ${String(res.removedCount ?? 0)} removed).`);
      } else {
        onNotify(res.error || 'Could not update form fields.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Form update failed.';
      setResult({ ok: false, error: msg });
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal-card" style={{ width: 'min(620px, 100%)', maxHeight: '88vh', overflowY: 'auto' }} role="dialog" aria-modal="true" aria-label={`Prepare a Form · ${docName}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FormInput size={18} color="#1d4ed8" />
            Prepare a Form · {docName}
          </h2>
          <button type="button" className="pane-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {hasSignatures && (
          <div className="pro-warn-box">
            <AlertTriangle size={14} />
            <span>This PDF is digitally signed. Modifying form fields would invalidate signatures and is blocked.</span>
          </div>
        )}

        <div className="pro-form-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 12.5 }}>Add AcroForm Field</strong>
            <button type="button" className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, padding: '4px 9px' }} onClick={() => onStartDragPlace(fieldType)}>
              <Crosshair size={13} /> Drag on page…
            </button>
          </div>
          <div className="pro-row-2">
            <label className="pro-label">
              Field type
              <select className="pro-input" value={fieldType} onChange={(e) => setFieldType(e.target.value as typeof fieldType)}>
                <option value="text">Text box</option>
                <option value="multiline">Multi-line text</option>
                <option value="checkbox">Checkbox</option>
                <option value="dropdown">Dropdown (Combobox)</option>
              </select>
            </label>
            <label className="pro-label">
              Field name
              <input type="text" className="pro-input" value={fieldName} onChange={(e) => setFieldName(e.target.value)} />
            </label>
          </div>
          <div className="pro-row-2">
            <label className="pro-label">
              Page (1-based)
              <input type="number" className="pro-input" min={1} value={pageIdx + 1} onChange={(e) => setPageIdx(Math.max(0, Number(e.target.value) - 1))} />
            </label>
            <label className="pro-label">
              Default value
              <input type="text" className="pro-input" placeholder={fieldType === 'checkbox' ? 'true / false' : 'Optional'} value={defaultValue} onChange={(e) => setDefaultValue(e.target.value)} />
            </label>
          </div>
          {fieldType === 'dropdown' && (
            <label className="pro-label">
              Dropdown options (comma separated)
              <input type="text" className="pro-input" value={optionsRaw} onChange={(e) => setOptionsRaw(e.target.value)} />
            </label>
          )}
          <div className="pro-row-4">
            <label className="pro-label">X0<input type="number" className="pro-input" value={rect[0]} onChange={(e) => setRect([Number(e.target.value), rect[1], rect[2], rect[3]])} /></label>
            <label className="pro-label">Y0<input type="number" className="pro-input" value={rect[1]} onChange={(e) => setRect([rect[0], Number(e.target.value), rect[2], rect[3]])} /></label>
            <label className="pro-label">X1<input type="number" className="pro-input" value={rect[2]} onChange={(e) => setRect([rect[0], rect[1], Number(e.target.value), rect[3]])} /></label>
            <label className="pro-label">Y1<input type="number" className="pro-input" value={rect[3]} onChange={(e) => setRect([rect[0], rect[1], rect[2], Number(e.target.value)])} /></label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label className="pro-check"><input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Required</label>
            <button type="button" className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={handleAddDraft}>
              <Plus size={14} /> Queue field
            </button>
          </div>
        </div>

        {draftFields.length > 0 && (
          <div className="pro-form-card">
            <strong style={{ fontSize: 12.5 }}>Queued new fields ({draftFields.length})</strong>
            <div className="pf-list">
              {draftFields.map((df) => (
                <div key={df.id} className="pf-row is-pass" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <strong>{df.fieldName}</strong> <span className="comment-meta">({df.fieldType} · p.{df.pageIndex + 1} · [{df.rect.join(', ')}])</span>
                  </div>
                  <button type="button" className="pane-close-btn" aria-label={`Remove ${df.fieldName}`} onClick={() => onDraftFieldsChange(draftFields.filter((x) => x.id !== df.id))}>
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {existingWidgets.length > 0 && (
          <div className="pro-form-card">
            <strong style={{ fontSize: 12.5 }}>Existing fields ({existingWidgets.length})</strong>
            <div className="pf-list">
              {existingWidgets.map((w, i) => {
                const markedDel = deletedFieldNames.includes(w.fieldName);
                return (
                  <div key={`${w.fieldName}-${i}`} className={`pf-row ${markedDel ? 'is-warn' : 'is-info'}`} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ textDecoration: markedDel ? 'line-through' : 'none' }}>
                      <strong>{w.fieldName || '(unnamed)'}</strong> <span className="comment-meta">({w.fieldType} · p.{w.pageIndex + 1})</span>
                    </div>
                    {w.fieldName && (
                      <button type="button" className="inline-link-btn" onClick={() => toggleDeleteExisting(w.fieldName)}>
                        {markedDel ? 'Undo delete' : 'Delete'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="status-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || hasSignatures || (draftFields.length === 0 && deletedFieldNames.length === 0)}
            onClick={() => void handleSave()}
          >
            {busy ? 'Saving…' : 'Save Form Copy As…'}
          </button>
        </div>

        {result && (
          <div className={result.ok ? 'pro-success-box' : 'pro-result-err'}>
            <strong>{result.ok ? `Form saved (${String(result.createdCount ?? 0)} added, ${String(result.removedCount ?? 0)} removed)` : result.error || 'Failed'}</strong>
            {result.ok && result.outputPath && (
              <>
                <div className="comment-meta" style={{ wordBreak: 'break-all' }}>{result.outputPath} ({formatBytes(Number(result.sizeBytes || 0))})</div>
                <button type="button" className="btn-primary-sm" onClick={() => onOpenOutput(result.outputPath!)}>
                  Open form PDF in tab
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
