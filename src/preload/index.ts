import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { FolioBridge, OpenResult } from '../shared/types';

type DropListener = (result: OpenResult) => void;
const dropListeners = new Set<DropListener>();

function emitDropResult(result: OpenResult): void {
  for (const cb of dropListeners) cb(result);
}

window.addEventListener(
  'drop',
  (event: DragEvent) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();

    const fileSnapshot: File[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (f) fileSnapshot.push(f);
    }

    const paths: string[] = [];
    const memoryFiles: File[] = [];
    for (const file of fileSnapshot) {
      let resolvedPath = '';
      try {
        resolvedPath = webUtils.getPathForFile(file);
      } catch {
        resolvedPath = '';
      }
      if (resolvedPath) paths.push(resolvedPath);
      else memoryFiles.push(file);
    }

    void (async () => {
      const opened = [];
      const failures = [];
      if (paths.length > 0) {
        const res: OpenResult = await ipcRenderer.invoke('doc:openDroppedPaths', paths);
        opened.push(...res.opened);
        failures.push(...res.failures);
      }
      if (memoryFiles.length > 0) {
        const entries: Array<{ name: string; bytes: Uint8Array }> = [];
        for (const f of memoryFiles) {
          const buf = await f.arrayBuffer();
          entries.push({ name: f.name, bytes: new Uint8Array(buf) });
        }
        const res: OpenResult = await ipcRenderer.invoke('doc:openDroppedBytes', entries);
        opened.push(...res.opened);
        failures.push(...res.failures);
      }
      emitDropResult({ opened, failures, cancelled: false });
    })();
  },
  true
);

const api: FolioBridge = {
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  openPdfDialog: () => ipcRenderer.invoke('dialog:openPdf'),
  openMultiplePdfsForCombine: () => ipcRenderer.invoke('dialog:openMultiplePdfs'),
  openImagesDialog: () => ipcRenderer.invoke('dialog:openImages'),
  openSingleImageDialog: () => ipcRenderer.invoke('dialog:openSingleImage'),
  openP12Dialog: () => ipcRenderer.invoke('dialog:openP12'),
  openByHistoryId: (historyId) => ipcRenderer.invoke('doc:openByHistoryId', historyId),
  locateHistoryItem: (historyId) => ipcRenderer.invoke('doc:locateHistoryItem', historyId),
  readDocumentBytes: (docId) => ipcRenderer.invoke('doc:readBytes', docId),
  updateDocumentMeta: (docId, meta) => ipcRenderer.invoke('doc:updateMeta', docId, meta),
  closeDocument: (docId) => ipcRenderer.invoke('doc:close', docId),
  openCreatedOutput: (outputPath) => ipcRenderer.invoke('doc:openCreatedOutput', outputPath),
  listHistory: () => ipcRenderer.invoke('history:list'),
  toggleStarHistory: (historyId) => ipcRenderer.invoke('history:toggleStar', historyId),
  toggleStarByDocId: (docId) => ipcRenderer.invoke('history:toggleStarByDocId', docId),
  removeHistory: (historyId) => ipcRenderer.invoke('history:remove', historyId),
  openExternalUrl: (url) => ipcRenderer.invoke('shell:openExternalConfirmed', url),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowForceClose: () => ipcRenderer.invoke('window:forceClose'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowMaximizedChange: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, maximized: boolean) => cb(Boolean(maximized));
    ipcRenderer.on('window:maximized-changed', listener);
    return () => ipcRenderer.removeListener('window:maximized-changed', listener);
  },
  onFileOpenResult: (cb) => {
    dropListeners.add(cb);
    const listener = (_e: Electron.IpcRendererEvent, result: OpenResult) => cb(result);
    ipcRenderer.on('file:open-result', listener);
    return () => {
      dropListeners.delete(cb);
      ipcRenderer.removeListener('file:open-result', listener);
    };
  },
  onConfirmQuitRequest: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('app:confirm-quit', listener);
    return () => ipcRenderer.removeListener('app:confirm-quit', listener);
  },

  inspectDocument: (docId, opts) => ipcRenderer.invoke('pdf:inspect', docId, opts),
  saveEditsAs: (docId, payload) => ipcRenderer.invoke('pdf:saveEditsAs', docId, payload),
  printDocument: (docId, payload) => ipcRenderer.invoke('pdf:print', docId, payload),
  organizePages: (docId, payload) => ipcRenderer.invoke('pdf:organize', docId, payload),
  splitPdf: (docId, payload) => ipcRenderer.invoke('pdf:split', docId, payload),
  combinePdfs: (paths) => ipcRenderer.invoke('pdf:combine', paths),
  imagesToPdf: (imagePaths) => ipcRenderer.invoke('pdf:imagesToPdf', imagePaths),
  exportPngs: (docId, payload) => ipcRenderer.invoke('pdf:exportPngs', docId, payload),
  compressPdf: (docId, payload) => ipcRenderer.invoke('pdf:compress', docId, payload),
  editText: (docId, payload) => ipcRenderer.invoke('pdf:editText', docId, payload),
  editBlock: (docId, payload) => ipcRenderer.invoke('pdf:editBlock', docId, payload),
  applyFormChanges: (docId, payload) => ipcRenderer.invoke('pdf:applyFormChanges', docId, payload),
  applyStamp: (docId, payload) => ipcRenderer.invoke('pdf:applyStamp', docId, payload),
  scanPatterns: (docId, payload) => ipcRenderer.invoke('pdf:scanPatterns', docId, payload),
  preflightAudit: (docId, password) => ipcRenderer.invoke('pdf:preflightAudit', docId, password),
  fixMetadata: (docId, payload) => ipcRenderer.invoke('pdf:fixMetadata', docId, payload),
  addText: (docId, payload) => ipcRenderer.invoke('pdf:addText', docId, payload),
  replaceImage: (docId, payload) => ipcRenderer.invoke('pdf:replaceImage', docId, payload),
  ocrPdf: (docId, payload) => ipcRenderer.invoke('pdf:ocr', docId, payload),
  convertPdf: (docId, payload) => ipcRenderer.invoke('pdf:convert', docId, payload),
  protectPdf: (docId, payload) => ipcRenderer.invoke('pdf:protect', docId, payload),
  applyRedaction: (docId, payload) => ipcRenderer.invoke('pdf:redact', docId, payload),
  signVisual: (docId, payload) => ipcRenderer.invoke('pdf:signVisual', docId, payload),
  createTestCert: (payload) => ipcRenderer.invoke('pdf:createTestCert', payload),
  signCertificate: (docId, payload) => ipcRenderer.invoke('pdf:signCertificate', docId, payload),
  verifySignatures: (docId, password) => ipcRenderer.invoke('pdf:verifySignatures', docId, password),
  extractTextPages: (docId, password) => ipcRenderer.invoke('pdf:extractTextPages', docId, password)
};

contextBridge.exposeInMainWorld('folio', api);
