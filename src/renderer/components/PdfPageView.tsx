import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PageViewport, RenderTask } from 'pdfjs-dist';
import { TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { MessageSquareText } from 'lucide-react';
import type {
  PageSearchMatch,
  PdfRect,
  PendingRedaction,
  PlacementMode,
  QuickTool,
  Rotation,
  UserAnnotation
} from '../../shared/types';
import { isSafeExternalUrl } from '../../shared/validation';
import { normalizeRect } from '../../shared/editState';

interface OverlayLink {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  dest: unknown;
  url: string | null;
  title: string;
}

interface OverlayWidget {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fieldName: string;
  fieldType: string;
  multiline: boolean;
  readOnly: boolean;
  checked: boolean;
  valueText: string;
  options?: string[];
}

interface PdfPageViewProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  intrinsicHeight: number;
  zoomScale: number;
  viewRotation: Rotation;
  shouldRender: boolean;
  quickTool: QuickTool;
  placementMode: PlacementMode;
  activeColor: string;
  pageMatches: ReadonlyArray<{ globalIndex: number; match: PageSearchMatch }>;
  activeGlobalMatchIndex: number;
  pageAnnotations: UserAnnotation[];
  pageRedactions: PendingRedaction[];
  formValues: Record<string, string | boolean>;
  onFormValueChange: (fieldName: string, value: string | boolean) => void;
  onAddAnnotation: (ann: Omit<UserAnnotation, 'id' | 'createdAt' | 'author'>) => void;
  onAddRedaction: (rect: PdfRect) => void;
  onPickPlacement: (point: [number, number], rect: PdfRect) => void;
  onSelectNote: (annId: string) => void;
  onNavigateDest: (dest: unknown) => void;
  onConfirmExternalUrl: (url: string) => void;
  onActiveMatchRendered?: (el: HTMLElement) => void;
}

export function PdfPageView({
  doc,
  pageNumber,
  width,
  height,
  intrinsicHeight,
  zoomScale,
  viewRotation,
  shouldRender,
  quickTool,
  placementMode,
  activeColor,
  pageMatches,
  activeGlobalMatchIndex,
  pageAnnotations,
  pageRedactions,
  formValues,
  onFormValueChange,
  onAddAnnotation,
  onAddRedaction,
  onPickPlacement,
  onSelectNote,
  onNavigateDest,
  onConfirmExternalUrl,
  onActiveMatchRendered
}: PdfPageViewProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const viewportObjRef = useRef<PageViewport | null>(null);
  const textStateRef = useRef<{ divs: HTMLElement[]; orig: string[] }>({ divs: [], orig: [] });
  const [rendered, setRendered] = useState(false);
  const [textVersion, setTextVersion] = useState(0);
  const [vpVersion, setVpVersion] = useState(0);
  const [links, setLinks] = useState<OverlayLink[]>([]);
  const [widgets, setWidgets] = useState<OverlayWidget[]>([]);

  // Live drawing previews in viewport pixels
  const [draftBox, setDraftBox] = useState<PdfRect | null>(null);
  const [draftStroke, setDraftStroke] = useState<Array<[number, number]>>([]);
  const dragStartRef = useRef<[number, number] | null>(null);

  const vp = viewportObjRef.current;

  const toVpPoint = (x: number, yTop: number): [number, number] => {
    if (!vp) return [x * zoomScale, yTop * zoomScale];
    const [vx, vy] = vp.convertToViewportPoint(x, intrinsicHeight - yTop);
    return [vx, vy];
  };

  const toVpRect = (r: PdfRect): { left: number; top: number; width: number; height: number } => {
    const [x1, y1] = toVpPoint(r[0], r[1]);
    const [x2, y2] = toVpPoint(r[2], r[3]);
    return {
      left: Math.min(x1, x2),
      top: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1)
    };
  };

  const toPdfTopPoint = (vx: number, vy: number): [number, number] => {
    if (!vp) return [vx / zoomScale, vy / zoomScale];
    const [px, py] = vp.convertToPdfPoint(vx, vy);
    return [px, intrinsicHeight - py];
  };

  useEffect(() => {
    if (!shouldRender) {
      setRendered(false);
      setLinks([]);
      setWidgets([]);
      viewportObjRef.current = null;
      textStateRef.current = { divs: [], orig: [] };
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (textLayerRef.current) textLayerRef.current.innerHTML = '';
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayerInstance: TextLayer | null = null;

    (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;

        const totalRotation = ((page.rotate || 0) + viewRotation) % 360;
        const viewport = page.getViewport({ scale: zoomScale, rotation: totalRotation });
        viewportObjRef.current = viewport;
        setVpVersion((v) => v + 1);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        const canvas = canvasRef.current;
        if (canvas) {
          canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
          canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
          canvas.style.width = `${Math.round(viewport.width)}px`;
          canvas.style.height = `${Math.round(viewport.height)}px`;
          const ctx = canvas.getContext('2d', { alpha: false });
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, viewport.width, viewport.height);
            renderTask = page.render({ canvasContext: ctx, viewport, canvas });
            await renderTask.promise;
            if (cancelled) return;
            setRendered(true);
          }
        }

        const textContainer = textLayerRef.current;
        if (textContainer && !cancelled) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textContainer.innerHTML = '';
          textContainer.style.setProperty('--total-scale-factor', String(viewport.scale));
          textContainer.style.setProperty('--scale-factor', String(viewport.scale));
          textContainer.style.width = `${viewport.width}px`;
          textContainer.style.height = `${viewport.height}px`;

          textLayerInstance = new TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport
          });
          await textLayerInstance.render();
          if (cancelled) return;

          textStateRef.current = {
            divs: textLayerInstance.textDivs,
            orig: textLayerInstance.textContentItemsStr.slice()
          };
          setTextVersion((v) => v + 1);
        }

        const annotations = await page.getAnnotations({ intent: 'display' });
        if (cancelled) return;
        const nextLinks: OverlayLink[] = [];
        const nextWidgets: OverlayWidget[] = [];

        for (let i = 0; i < annotations.length; i++) {
          const a = annotations[i] as Record<string, unknown>;
          const rect = a.rect;
          if (!Array.isArray(rect) || rect.length !== 4) continue;
          const converted = viewport.convertToViewportRectangle(rect as [number, number, number, number]);
          const left = Math.min(converted[0], converted[2]);
          const top = Math.min(converted[1], converted[3]);
          const w = Math.abs(converted[2] - converted[0]);
          const h = Math.abs(converted[3] - converted[1]);
          if (w < 1 || h < 1) continue;

          if (a.subtype === 'Link') {
            if (a.dest) {
              nextLinks.push({ id: String(a.id ?? `link-${i}`), left, top, width: w, height: h, dest: a.dest, url: null, title: 'Go to linked section' });
            } else {
              const candidateUrl = typeof a.url === 'string' ? a.url : typeof a.unsafeUrl === 'string' ? a.unsafeUrl : null;
              if (candidateUrl && isSafeExternalUrl(candidateUrl)) {
                nextLinks.push({ id: String(a.id ?? `link-${i}`), left, top, width: w, height: h, dest: null, url: candidateUrl, title: `External link: ${candidateUrl}` });
              }
            }
          } else if (a.subtype === 'Widget') {
            const fieldType = typeof a.fieldType === 'string' ? a.fieldType : '';
            const fieldName = typeof a.fieldName === 'string' ? a.fieldName : '';
            const multiline = Boolean(a.multiLine);
            const readOnly = Boolean(a.readOnly) || fieldType === 'Sig';
            const isCheck = fieldType === 'Btn' && Boolean(a.checkBox);
            const rawVal = a.fieldValue;
            const checked = isCheck && typeof rawVal === 'string' && rawVal !== 'Off' && rawVal !== '';
            const valueText = !isCheck && typeof rawVal === 'string' ? rawVal : !isCheck && Array.isArray(rawVal) ? rawVal.join(', ') : '';
            const optsArr = Array.isArray(a.options)
              ? (a.options as Array<{ displayValue?: string; exportValue?: string } | string>).map((o) =>
                  typeof o === 'string' ? o : String(o.displayValue ?? o.exportValue ?? '')
                ).filter(Boolean)
              : undefined;
            nextWidgets.push({ id: String(a.id ?? `widget-${i}`), left, top, width: w, height: h, fieldName, fieldType, multiline, readOnly, checked, valueText, options: optsArr });
          }
        }

        if (!cancelled) {
          setLinks(nextLinks);
          setWidgets(nextWidgets);
        }
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name !== 'RenderingCancelledException' && name !== 'AbortException') {
          // ignore transient malformed page error
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // no-op
      }
      try {
        textLayerInstance?.cancel();
      } catch {
        // no-op
      }
    };
  }, [doc, pageNumber, zoomScale, viewRotation, shouldRender]);

  // Apply search highlights dynamically onto rendered text layer
  useEffect(() => {
    const { divs, orig } = textStateRef.current;
    if (divs.length === 0) return;

    const byItem = new Map<number, Array<{ start: number; end: number; active: boolean; globalIndex: number }>>();
    for (const entry of pageMatches) {
      const active = entry.globalIndex === activeGlobalMatchIndex;
      for (const slice of entry.match.slices) {
        let list = byItem.get(slice.itemIndex);
        if (!list) {
          list = [];
          byItem.set(slice.itemIndex, list);
        }
        list.push({ start: slice.startOffset, end: slice.endOffset, active, globalIndex: entry.globalIndex });
      }
    }

    let activeEl: HTMLElement | null = null;
    for (let i = 0; i < divs.length; i++) {
      const div = divs[i];
      if (!div) continue;
      const baseText = orig[i] ?? '';
      const ranges = byItem.get(i);
      if (!ranges || ranges.length === 0) {
        if (div.querySelector('mark.folio-find-hit')) div.textContent = baseText;
        continue;
      }
      const sorted = ranges.slice().sort((a, b) => a.start - b.start);
      const frag = document.createDocumentFragment();
      let cursor = 0;
      for (const r of sorted) {
        const s = Math.max(cursor, Math.min(r.start, baseText.length));
        const e = Math.max(s, Math.min(r.end, baseText.length));
        if (s > cursor) frag.appendChild(document.createTextNode(baseText.slice(cursor, s)));
        if (e > s) {
          const mark = document.createElement('mark');
          mark.className = r.active ? 'folio-find-hit is-active' : 'folio-find-hit';
          mark.dataset.matchIndex = String(r.globalIndex);
          mark.textContent = baseText.slice(s, e);
          if (r.active) activeEl = mark;
          frag.appendChild(mark);
        }
        cursor = e;
      }
      if (cursor < baseText.length) frag.appendChild(document.createTextNode(baseText.slice(cursor)));
      div.textContent = '';
      div.appendChild(frag);
    }

    if (activeEl && onActiveMatchRendered) onActiveMatchRendered(activeEl);
  }, [pageMatches, activeGlobalMatchIndex, textVersion, onActiveMatchRendered]);

  // Interactive drawing layer handlers for Highlight / Ink / Note / Redact or Placement picking
  const isDrawingMode =
    Boolean(placementMode) ||
    quickTool === 'highlight' ||
    quickTool === 'ink' ||
    quickTool === 'note' ||
    quickTool === 'redact';

  const relPos = (e: React.PointerEvent<HTMLDivElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const onDrawDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawingMode || e.button !== 0) return;
    e.stopPropagation();
    const [vx, vy] = relPos(e);

    if (placementMode?.kind === 'add-text') {
      const pt = toPdfTopPoint(vx, vy);
      onPickPlacement(pt, [pt[0], pt[1], pt[0], pt[1]]);
      return;
    }

    if (!placementMode && quickTool === 'note') {
      const pt = toPdfTopPoint(vx, vy);
      onAddAnnotation({ pageIndex: pageNumber - 1, type: 'note', color: '#f59e0b', content: '', point: pt });
      return;
    }

    dragStartRef.current = [vx, vy];
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!placementMode && quickTool === 'ink') {
      setDraftStroke([[vx, vy]]);
    } else {
      setDraftBox([vx, vy, vx, vy]);
    }
  };

  const onDrawMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const [vx, vy] = relPos(e);
    if (!placementMode && quickTool === 'ink') {
      setDraftStroke((prev) => [...prev, [vx, vy]]);
    } else {
      const [sx, sy] = dragStartRef.current;
      setDraftBox([sx, sy, vx, vy]);
    }
  };

  const onDrawUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const [sx, sy] = dragStartRef.current;
    const [ex, ey] = relPos(e);
    dragStartRef.current = null;

    if (!placementMode && quickTool === 'ink') {
      if (draftStroke.length >= 2) {
        const pdfStroke = draftStroke.map(([vx, vy]) => toPdfTopPoint(vx, vy));
        onAddAnnotation({
          pageIndex: pageNumber - 1,
          type: 'ink',
          color: activeColor === '#facc15' ? '#dc2626' : activeColor,
          strokeWidth: 2.2,
          content: '',
          strokes: [pdfStroke]
        });
      }
      setDraftStroke([]);
      return;
    }

    const r = normalizeRect(sx, sy, ex, ey);
    setDraftBox(null);
    const p1 = toPdfTopPoint(r[0], r[1]);
    const p2 = toPdfTopPoint(r[2], r[3]);
    const pdfRect = normalizeRect(p1[0], p1[1], p2[0], p2[1]);

    if (placementMode) {
      onPickPlacement(p1, pdfRect);
      return;
    }

    if (r[2] - r[0] < 4 || r[3] - r[1] < 4) return;

    if (quickTool === 'highlight') {
      onAddAnnotation({
        pageIndex: pageNumber - 1,
        type: 'highlight',
        color: activeColor,
        content: '',
        opacity: 0.36,
        rects: [pdfRect]
      });
    } else if (quickTool === 'redact') {
      onAddRedaction(pdfRect);
    }
  };

  // Trigger re-layout when viewport object updates
  void vpVersion;

  return (
    <div ref={slotRef} className="pdf-page-slot" data-page-number={pageNumber} style={{ width, height }}>
      <canvas ref={canvasRef} className="pdf-page-canvas" />
      {!rendered && shouldRender && <div className="pdf-page-loading">Rendering page {pageNumber}…</div>}
      <div ref={textLayerRef} className="textLayer" />

      {/* Persisted + unsaved annotations & redaction overlays (synced via viewport transform!) */}
      <svg className="pdf-annot-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {pageAnnotations.map((ann) => {
          if (ann.type === 'highlight' && ann.rects) {
            return ann.rects.map((r, i) => {
              const vr = toVpRect(r);
              return (
                <rect
                  key={`${ann.id}-${i}`}
                  x={vr.left}
                  y={vr.top}
                  width={vr.width}
                  height={vr.height}
                  fill={ann.color || '#facc15'}
                  fillOpacity={ann.opacity ?? 0.36}
                  rx={1.5}
                />
              );
            });
          }
          if (ann.type === 'ink' && ann.strokes) {
            return ann.strokes.map((st, i) => {
              const d = st
                .map(([px, py], k) => {
                  const [vx, vy] = toVpPoint(px, py);
                  return `${k === 0 ? 'M' : 'L'} ${vx} ${vy}`;
                })
                .join(' ');
              return (
                <path
                  key={`${ann.id}-${i}`}
                  d={d}
                  fill="none"
                  stroke={ann.color || '#dc2626'}
                  strokeWidth={(ann.strokeWidth || 2.2) * zoomScale}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              );
            });
          }
          return null;
        })}

        {pageRedactions.map((red) => {
          const vr = toVpRect(red.rect);
          return (
            <rect
              key={red.id}
              x={vr.left}
              y={vr.top}
              width={vr.width}
              height={vr.height}
              fill="rgba(185, 28, 28, 0.22)"
              stroke="#b91c1c"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          );
        })}

        {draftBox && (
          <rect
            x={Math.min(draftBox[0], draftBox[2])}
            y={Math.min(draftBox[1], draftBox[3])}
            width={Math.abs(draftBox[2] - draftBox[0])}
            height={Math.abs(draftBox[3] - draftBox[1])}
            fill={placementMode ? 'rgba(37,99,235,0.16)' : quickTool === 'redact' ? 'rgba(185,28,28,0.28)' : 'rgba(250,204,21,0.35)'}
            stroke={placementMode ? '#2563eb' : quickTool === 'redact' ? '#b91c1c' : '#ca8a04'}
            strokeWidth={1.5}
            strokeDasharray={placementMode || quickTool === 'redact' ? '4 2' : undefined}
          />
        )}

        {draftStroke.length >= 2 && (
          <path
            d={draftStroke.map(([vx, vy], i) => `${i === 0 ? 'M' : 'L'} ${vx} ${vy}`).join(' ')}
            fill="none"
            stroke={activeColor === '#facc15' ? '#dc2626' : activeColor}
            strokeWidth={2.2 * zoomScale}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>

      {/* Links, interactive AcroForm fields, and sticky note pins */}
      <div className="pdf-overlay-layer">
        {pageAnnotations
          .filter((a) => a.type === 'note' && a.point)
          .map((ann) => {
            const [vx, vy] = toVpPoint(ann.point![0], ann.point![1]);
            return (
              <button
                key={ann.id}
                type="button"
                className="pdf-note-pin"
                style={{ left: vx - 12, top: vy - 12 }}
                aria-label={`Sticky note on page ${pageNumber}`}
                title={ann.content || 'Sticky note (click to view/edit)'}
                onClick={() => onSelectNote(ann.id)}
              >
                <MessageSquareText size={14} color="#78350f" />
              </button>
            );
          })}

        {widgets.map((w) => {
          const override = w.fieldName && w.fieldName in formValues ? formValues[w.fieldName] : undefined;
          const isCheck = w.fieldType === 'Btn';
          const checked = isCheck
            ? typeof override === 'boolean'
              ? override
              : w.checked
            : false;
          const textVal = !isCheck
            ? typeof override === 'string'
              ? override
              : w.valueText
            : '';

          if (w.readOnly || !w.fieldName || w.fieldType === 'Sig') {
            return (
              <div
                key={w.id}
                className={`pdf-form-readonly ${w.multiline ? 'is-multiline' : ''} ${isCheck ? 'is-checkbox' : ''}`}
                style={{ left: w.left, top: w.top, width: w.width, height: w.height }}
                aria-readonly="true"
                data-field-name={w.fieldName}
              >
                {isCheck ? (checked ? '✓' : null) : textVal ? <span className="pdf-form-readonly-value">{textVal}</span> : null}
              </div>
            );
          }

          if (isCheck) {
            return (
              <label
                key={w.id}
                className="pdf-form-interactive is-checkbox"
                style={{ left: w.left, top: w.top, width: w.width, height: w.height }}
                title={w.fieldName}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  aria-label={w.fieldName}
                  data-field-name={w.fieldName}
                  onChange={(e) => onFormValueChange(w.fieldName, e.target.checked)}
                />
              </label>
            );
          }

          if (w.fieldType === 'Ch' && w.options && w.options.length > 0) {
            return (
              <select
                key={w.id}
                className="pdf-form-interactive"
                style={{ left: w.left, top: w.top, width: w.width, height: w.height }}
                aria-label={w.fieldName}
                data-field-name={w.fieldName}
                value={textVal}
                onChange={(e) => onFormValueChange(w.fieldName, e.target.value)}
              >
                {w.options.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            );
          }

          if (w.multiline) {
            return (
              <textarea
                key={w.id}
                className="pdf-form-interactive is-multiline"
                style={{ left: w.left, top: w.top, width: w.width, height: w.height }}
                aria-label={w.fieldName}
                data-field-name={w.fieldName}
                value={textVal}
                onChange={(e) => onFormValueChange(w.fieldName, e.target.value)}
              />
            );
          }

          return (
            <input
              key={w.id}
              type="text"
              className="pdf-form-interactive"
              style={{ left: w.left, top: w.top, width: w.width, height: w.height }}
              aria-label={w.fieldName}
              data-field-name={w.fieldName}
              value={textVal}
              onChange={(e) => onFormValueChange(w.fieldName, e.target.value)}
            />
          );
        })}

        {links.map((link) => (
          <button
            key={link.id}
            type="button"
            className="pdf-link-target"
            style={{ left: link.left, top: link.top, width: link.width, height: link.height }}
            aria-label={link.title}
            title={link.title}
            onClick={() => {
              if (link.url) onConfirmExternalUrl(link.url);
              else onNavigateDest(link.dest);
            }}
          />
        ))}
      </div>

      {/* Capture layer active only for highlight/ink/note/redact drawing or placement */}
      {isDrawingMode && (
        <div
          className={`pdf-draw-layer ${placementMode ? 'is-place' : `is-${quickTool}`}`}
          onPointerDown={onDrawDown}
          onPointerMove={onDrawMove}
          onPointerUp={onDrawUp}
          onPointerCancel={onDrawUp}
          aria-label={placementMode ? `Place ${placementMode.kind}` : `${quickTool} drawing surface`}
        />
      )}
    </div>
  );
}
