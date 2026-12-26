import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { OutlineNode, PageDimension } from '../shared/types';

// Local bundled worker and offline PDF assets (zero external network access)
pdfjsLib.GlobalWorkerOptions.workerSrc = './pdfjs/pdf.worker.min.mjs';

export { pdfjsLib };

export type PasswordCallback = (
  reason: 'need-password' | 'incorrect-password',
  update: (password: string) => void,
  cancel: () => void
) => void;

export function createPdfLoadingTask(
  bytes: Uint8Array,
  password?: string
): pdfjsLib.PDFDocumentLoadingTask {
  // Always clone buffer because PDF.js may transfer ownership to the worker thread
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);

  return pdfjsLib.getDocument({
    data: copy,
    password,
    cMapUrl: './pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './pdfjs/standard_fonts/',
    iccUrl: './pdfjs/iccs/',
    wasmUrl: './pdfjs/wasm/',
    isEvalSupported: false,
    enableScripting: false,
    stopAtErrors: false,
    useSystemFonts: true
  } as Parameters<typeof pdfjsLib.getDocument>[0]);
}

export async function extractPageDimensions(doc: PDFDocumentProxy): Promise<PageDimension[]> {
  const dims: PageDimension[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    dims.push({
      width: vp.width,
      height: vp.height,
      rotation: page.rotate || 0
    });
  }
  return dims;
}

export async function resolveDestinationPageIndex(
  doc: PDFDocumentProxy,
  dest: unknown
): Promise<number | null> {
  if (!dest) return null;
  try {
    let explicitDest: unknown[] | null = null;
    if (typeof dest === 'string') {
      explicitDest = (await doc.getDestination(dest)) as unknown[] | null;
    } else if (Array.isArray(dest)) {
      explicitDest = dest;
    }
    if (!explicitDest || explicitDest.length === 0) return null;
    const ref = explicitDest[0];
    if (typeof ref === 'number' && Number.isInteger(ref) && ref >= 0 && ref < doc.numPages) {
      return ref;
    }
    if (ref && typeof ref === 'object') {
      const idx = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      if (Number.isInteger(idx) && idx >= 0 && idx < doc.numPages) {
        return idx;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function extractOutline(doc: PDFDocumentProxy): Promise<OutlineNode[]> {
  const raw = await doc.getOutline();
  if (!raw || raw.length === 0) return [];
  let seq = 0;

  async function walk(items: typeof raw): Promise<OutlineNode[]> {
    const out: OutlineNode[] = [];
    for (const item of items ?? []) {
      const id = `bm-${seq++}`;
      const pageIndex = item.dest ? await resolveDestinationPageIndex(doc, item.dest) : null;
      const children = item.items && item.items.length > 0 ? await walk(item.items) : [];
      out.push({
        id,
        title: item.title || 'Untitled',
        dest: item.dest ?? null,
        url: typeof item.url === 'string' ? item.url : null,
        pageIndex,
        children
      });
    }
    return out;
  }

  return walk(raw);
}
