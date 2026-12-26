import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AppInfo,
  DocumentInspection,
  OpenedDocumentInfo,
  OpenFailure,
  OpenResult,
  OpResult,
  VerifiedSignature
} from '../shared/types';
import { isPdfExtension, isSafeExternalUrl } from '../shared/validation';
import { HistoryStore } from './historyStore';
import {
  detectWindowsOcrLanguages,
  runPdfEngine,
  writeTempPdfBytes,
  writeXlsxFromSheets
} from './pdfBackend';

interface RegisteredDocument {
  docId: string;
  historyId: string | null;
  path: string | null;
  name: string;
  bytes?: Buffer;
  tempDiskPath?: string;
}

const MAX_PDF_BYTES = 250 * 1024 * 1024;

if (process.env.FOLIO_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.FOLIO_USER_DATA));
}

app.commandLine.appendSwitch('disable-background-networking');

let mainWindow: BrowserWindow | null = null;
let historyStore: HistoryStore;
let forceClosing = false;
const docRegistry = new Map<string, RegisteredDocument>();
const createdOutputs = new Set<string>();
let cachedOcrLangs: string[] = ['en-US'];

function getDocDiskPath(entry: RegisteredDocument): string {
  if (entry.path) return entry.path;
  if (entry.tempDiskPath && fs.existsSync(entry.tempDiskPath)) return entry.tempDiskPath;
  if (entry.bytes) {
    entry.tempDiskPath = writeTempPdfBytes(entry.bytes, entry.name);
    return entry.tempDiskPath;
  }
  throw new Error('Document has no readable file backing.');
}

function defaultSavePath(entry: RegisteredDocument, suffix: string, ext = '.pdf'): string {
  const baseName = path.basename(entry.name, path.extname(entry.name));
  const dir = entry.path ? path.dirname(entry.path) : app.getPath('documents');
  return path.join(dir, `${baseName}${suffix}${ext}`);
}

function markCreatedOutput(filePath: string): void {
  createdOutputs.add(path.resolve(filePath).toLowerCase());
}

function extractPdfArgs(argv: string[]): string[] {
  const results: string[] = [];
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg || arg.startsWith('-')) continue;
    if (arg === '.' || arg === './') continue;
    const candidate = path.resolve(arg);
    if (isPdfExtension(candidate)) {
      results.push(candidate);
    }
  }
  return results;
}

function registerPathDocument(filePath: string, existingHistoryId?: string): { info?: OpenedDocumentInfo; failure?: OpenFailure } {
  const resolved = path.resolve(filePath);
  const name = path.basename(resolved);
  if (!isPdfExtension(resolved)) {
    return { failure: { name, path: resolved, message: 'Only PDF files (.pdf) are supported.' } };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return {
      failure: {
        name,
        path: resolved,
        message: 'This file could not be found. It may have been moved, renamed, or deleted.',
        missing: true,
        historyId: existingHistoryId
      }
    };
  }
  if (!stat.isFile()) {
    return { failure: { name, path: resolved, message: 'The selected path is not a readable file.' } };
  }
  if (stat.size > MAX_PDF_BYTES) {
    return { failure: { name, path: resolved, message: 'This file exceeds the 250 MB safety limit.' } };
  }

  const historyItem = historyStore.recordOpen(resolved);
  const docId = crypto.randomUUID();
  docRegistry.set(docId, {
    docId,
    historyId: historyItem.id,
    path: resolved,
    name: historyItem.name
  });

  return {
    info: {
      docId,
      historyId: historyItem.id,
      name: historyItem.name,
      path: resolved,
      directory: historyItem.directory,
      starred: historyItem.starred,
      byteLength: stat.size,
      pageCount: historyItem.pageCount
    }
  };
}

function registerPaths(paths: string[]): OpenResult {
  const opened: OpenedDocumentInfo[] = [];
  const failures: OpenFailure[] = [];
  for (const p of paths) {
    const res = registerPathDocument(p);
    if (res.info) opened.push(res.info);
    if (res.failure) failures.push(res.failure);
  }
  return { opened, failures, cancelled: false };
}

function registerMemoryDocument(name: string, bytes: Uint8Array): { info?: OpenedDocumentInfo; failure?: OpenFailure } {
  const safeName = path.basename(name || 'document.pdf');
  if (!isPdfExtension(safeName)) {
    return { failure: { name: safeName, message: 'Only PDF files (.pdf) are supported.' } };
  }
  if (bytes.byteLength > MAX_PDF_BYTES) {
    return { failure: { name: safeName, message: 'This file exceeds the 250 MB safety limit.' } };
  }
  const docId = crypto.randomUUID();
  const buf = Buffer.from(bytes);
  docRegistry.set(docId, {
    docId,
    historyId: null,
    path: null,
    name: safeName,
    bytes: buf
  });
  return {
    info: {
      docId,
      historyId: null,
      name: safeName,
      path: null,
      directory: 'Dropped file',
      starred: false,
      byteLength: buf.byteLength
    }
  };
}

function requireDoc(docId: unknown): RegisteredDocument {
  if (typeof docId !== 'string') throw new Error('Invalid document handle.');
  const entry = docRegistry.get(docId);
  if (!entry) throw new Error('Document handle is not active.');
  return entry;
}

async function pickSavePath(
  title: string,
  suggested: string,
  filterName: string,
  ext: string
): Promise<string | null> {
  if (!mainWindow) return null;
  const res = await dialog.showSaveDialog(mainWindow, {
    title,
    defaultPath: suggested,
    filters: [{ name: filterName, extensions: [ext.replace(/^\./, '')] }]
  });
  if (res.canceled || !res.filePath) return null;
  return res.filePath;
}

async function pickDirectory(title: string): Promise<string | null> {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openDirectory', 'createDirectory']
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
}

function createWindow(): void {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const iconCandidate = path.resolve(__dirname, '..', '..', 'build', 'icon.png');
  mainWindow = new BrowserWindow({
    width: Math.min(1440, workArea.width),
    height: Math.min(852, workArea.height),
    minWidth: 800,
    minHeight: 540,
    frame: false,
    thickFrame: true,
    show: false,
    backgroundColor: '#e6e6e6',
    title: 'Folio PDF',
    ...(fs.existsSync(iconCandidate) ? { icon: iconCandidate } : {}),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow?.center();
    mainWindow?.show();
  });

  mainWindow.on('maximize', () => mainWindow?.webContents.send('window:maximized-changed', true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:maximized-changed', false));
  mainWindow.on('close', (e) => {
    if (!forceClosing && mainWindow) {
      // Let renderer confirm dirty tabs first (fallback closes cleanly if renderer is gone)
      if (!mainWindow.webContents.isDestroyed()) {
        e.preventDefault();
        mainWindow.webContents.send('app:confirm-quit');
      }
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function registerIpcHandlers(): void {
  const initialPaths = extractPdfArgs(process.argv);

  ipcMain.handle('app:getInfo', async (): Promise<AppInfo> => {
    const res = initialPaths.length > 0 ? registerPaths(initialPaths.splice(0, initialPaths.length)) : { opened: [], failures: [], cancelled: false };
    let version = app.getVersion();
    try {
      const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (pkg.version) version = pkg.version;
    } catch {
      // fall back to app.getVersion()
    }
    return {
      name: 'Folio PDF',
      version,
      platform: process.platform,
      ocrLanguages: cachedOcrLangs,
      initialDocs: res.opened,
      initialFailures: res.failures
    };
  });

  ipcMain.handle('dialog:openPdf', async (): Promise<OpenResult> => {
    if (!mainWindow) return { opened: [], failures: [], cancelled: true };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Open PDF',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { opened: [], failures: [], cancelled: true };
    return registerPaths(result.filePaths);
  });

  ipcMain.handle('dialog:openMultiplePdfs', async () => {
    if (!mainWindow) return { cancelled: true, paths: [] };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select PDF files',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true, paths: [] };
    return {
      cancelled: false,
      paths: result.filePaths.map((p) => ({ name: path.basename(p), path: p }))
    };
  });

  ipcMain.handle('dialog:openImages', async () => {
    if (!mainWindow) return { cancelled: true, paths: [] };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select images to convert to PDF',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true, paths: [] };
    return {
      cancelled: false,
      paths: result.filePaths.map((p) => ({ name: path.basename(p), path: p }))
    };
  });

  ipcMain.handle('dialog:openSingleImage', async () => {
    if (!mainWindow) return { cancelled: true };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose replacement image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
    return { cancelled: false, path: result.filePaths[0], name: path.basename(result.filePaths[0]) };
  });

  ipcMain.handle('dialog:openP12', async () => {
    if (!mainWindow) return { cancelled: true };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose signing certificate (.p12 / .pfx)',
      properties: ['openFile'],
      filters: [{ name: 'PKCS#12 Identity', extensions: ['p12', 'pfx'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
    return { cancelled: false, path: result.filePaths[0], name: path.basename(result.filePaths[0]) };
  });

  ipcMain.handle('doc:openByHistoryId', (_event, historyId: unknown): OpenResult => {
    if (typeof historyId !== 'string' || !historyId) {
      return { opened: [], failures: [{ name: 'File', message: 'Invalid history reference.' }], cancelled: false };
    }
    const item = historyStore.getById(historyId);
    if (!item) return { opened: [], failures: [{ name: 'File', message: 'This history entry no longer exists.' }], cancelled: false };
    const res = registerPathDocument(item.path, item.id);
    return { opened: res.info ? [res.info] : [], failures: res.failure ? [res.failure] : [], cancelled: false };
  });

  ipcMain.handle('doc:locateHistoryItem', async (_event, historyId: unknown): Promise<OpenResult> => {
    if (!mainWindow || typeof historyId !== 'string' || !historyId) {
      return { opened: [], failures: [], cancelled: true };
    }
    const existing = historyStore.getById(historyId);
    if (!existing) return { opened: [], failures: [{ name: 'File', message: 'History entry not found.' }], cancelled: false };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: `Locate ${existing.name}`,
      properties: ['openFile'],
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }]
    });
    if (result.canceled || result.filePaths.length === 0) return { opened: [], failures: [], cancelled: true };
    const relinked = historyStore.relink(historyId, result.filePaths[0]);
    if (!relinked) return { opened: [], failures: [{ name: existing.name, message: 'Could not relink file.' }], cancelled: false };
    const opened = registerPathDocument(relinked.path, relinked.id);
    return { opened: opened.info ? [opened.info] : [], failures: opened.failure ? [opened.failure] : [], cancelled: false };
  });

  ipcMain.handle('doc:openCreatedOutput', (_event, outputPath: unknown): OpenResult => {
    if (typeof outputPath !== 'string' || !createdOutputs.has(path.resolve(outputPath).toLowerCase())) {
      return { opened: [], failures: [{ name: 'Output', message: 'Only files generated in this session can be auto-opened.' }], cancelled: false };
    }
    const res = registerPathDocument(outputPath);
    return { opened: res.info ? [res.info] : [], failures: res.failure ? [res.failure] : [], cancelled: false };
  });

  ipcMain.handle('doc:openDroppedPaths', (_event, paths: unknown): OpenResult => {
    if (!Array.isArray(paths)) return { opened: [], failures: [], cancelled: false };
    return registerPaths(paths.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096));
  });

  ipcMain.handle('doc:openDroppedBytes', (_event, entries: unknown): OpenResult => {
    if (!Array.isArray(entries)) return { opened: [], failures: [], cancelled: false };
    const opened: OpenedDocumentInfo[] = [];
    const failures: OpenFailure[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { name?: unknown; bytes?: unknown };
      if (typeof obj.name !== 'string' || !(obj.bytes instanceof Uint8Array)) continue;
      const res = registerMemoryDocument(obj.name, obj.bytes);
      if (res.info) opened.push(res.info);
      if (res.failure) failures.push(res.failure);
    }
    return { opened, failures, cancelled: false };
  });

  ipcMain.handle('doc:readBytes', async (_event, docId: unknown): Promise<Uint8Array> => {
    const entry = requireDoc(docId);
    if (entry.bytes) return new Uint8Array(entry.bytes);
    if (!entry.path) throw new Error('Document has no readable source.');
    const buf = await fs.promises.readFile(entry.path);
    if (buf.byteLength > MAX_PDF_BYTES) throw new Error('File exceeds the 250 MB safety limit.');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  ipcMain.handle('doc:updateMeta', (_event, docId: unknown, meta: unknown): void => {
    const entry = requireDoc(docId);
    if (!entry.historyId || !meta || typeof meta !== 'object') return;
    const pageCount = (meta as { pageCount?: unknown }).pageCount;
    if (typeof pageCount === 'number' && Number.isInteger(pageCount) && pageCount > 0) {
      historyStore.updatePageCount(entry.historyId, pageCount);
    }
  });

  ipcMain.handle('doc:close', (_event, docId: unknown): void => {
    if (typeof docId === 'string') {
      const entry = docRegistry.get(docId);
      if (entry?.tempDiskPath) {
        try {
          fs.rmSync(path.dirname(entry.tempDiskPath), { recursive: true, force: true });
        } catch {
          // ignore temp cleanup errors
        }
      }
      docRegistry.delete(docId);
    }
  });

  ipcMain.handle('history:list', () => historyStore.list());
  ipcMain.handle('history:toggleStar', (_event, historyId: unknown) =>
    typeof historyId === 'string' ? historyStore.toggleStar(historyId) : historyStore.list()
  );
  ipcMain.handle('history:toggleStarByDocId', (_event, docId: unknown) => {
    if (typeof docId !== 'string') return { starred: false, history: historyStore.list() };
    const entry = docRegistry.get(docId);
    if (!entry?.historyId) return { starred: false, history: historyStore.list() };
    const updated = historyStore.toggleStar(entry.historyId);
    return { starred: Boolean(updated.find((h) => h.id === entry.historyId)?.starred), history: updated };
  });
  ipcMain.handle('history:remove', (_event, historyId: unknown) =>
    typeof historyId === 'string' ? historyStore.remove(historyId) : historyStore.list()
  );

  ipcMain.handle('shell:openExternalConfirmed', async (_event, url: unknown) => {
    if (typeof url !== 'string' || !isSafeExternalUrl(url)) return { ok: false, error: 'Unsupported or unsafe link protocol.' };
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unable to open external link.' };
    }
  });

  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('window:forceClose', () => {
    forceClosing = true;
    mainWindow?.close();
  });
  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false);

  // ==================== PRO PDF ENGINE IPC (M2-M6 + Compare) ====================

  ipcMain.handle('pdf:inspect', async (_event, docId: unknown, opts?: Record<string, unknown>): Promise<DocumentInspection> => {
    const entry = requireDoc(docId);
    const res = await runPdfEngine('inspect', {
      inputPath: getDocDiskPath(entry),
      password: opts?.password,
      includeSpans: Boolean(opts?.includeSpans),
      includeBlocks: Boolean(opts?.includeBlocks),
      includeImages: Boolean(opts?.includeImages),
      pageIndex: opts?.pageIndex
    });
    return res as unknown as DocumentInspection;
  });

  ipcMain.handle('pdf:saveEditsAs', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const suffix = typeof payload?.suggestedSuffix === 'string' ? payload.suggestedSuffix : '-reviewed';
    const outputPath = await pickSavePath('Save PDF As', defaultSavePath(entry, suffix), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('save_edits', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      password: payload?.password,
      annotations: payload?.annotations ?? [],
      deletedAnnotationIds: payload?.deletedAnnotationIds ?? [],
      formValues: payload?.formValues ?? {}
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:print', async (_event, docId: unknown, payload?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
    const entry = requireDoc(docId);
    let tempDir: string | null = null;
    let printWin: BrowserWindow | null = null;
    try {
      let diskPath = getDocDiskPath(entry);
      if (payload?.dirty) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-print-'));
        const tempOut = path.join(tempDir, path.basename(entry.name));
        const prep = await runPdfEngine('save_edits', {
          inputPath: diskPath,
          outputPath: tempOut,
          password: payload.password,
          annotations: payload.annotations ?? [],
          deletedAnnotationIds: payload.deletedAnnotationIds ?? [],
          formValues: payload.formValues ?? {}
        });
        if (prep.ok) diskPath = tempOut;
      }
      printWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
      await printWin.loadURL(`file:///${diskPath.replace(/\\/g, '/')}`);
      // Give Chromium's PDF plugin a brief frame to paint before opening print dialog
      await new Promise((r) => setTimeout(r, 350));
      return await new Promise((resolve) => {
        printWin!.webContents.print({ silent: false, printBackground: true }, (success, failureReason) => {
          resolve(success ? { ok: true } : { ok: false, error: failureReason || 'Print cancelled.' });
        });
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unable to print PDF.' };
    } finally {
      if (printWin && !printWin.isDestroyed()) printWin.close();
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  });

  ipcMain.handle('pdf:organize', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const mode = payload?.mode === 'extract' ? 'extract' : 'save';
    const outputPath = await pickSavePath(
      mode === 'extract' ? 'Extract Selected Pages' : 'Save Organized PDF As',
      defaultSavePath(entry, mode === 'extract' ? '-extracted' : '-organized'),
      'PDF Document',
      '.pdf'
    );
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('organize_pages', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      password: payload?.password,
      entries: payload?.entries ?? [],
      force: Boolean(payload?.force)
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:split', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputDir = await pickDirectory('Choose Folder for Split PDFs');
    if (!outputDir) return { ok: false, cancelled: true };
    const res = await runPdfEngine('split_pdf', {
      inputPath: getDocDiskPath(entry),
      outputDir,
      everyNPages: Number(payload?.everyNPages || 1),
      password: payload?.password
    });
    return { ...(res as OpResult), outputDir };
  });

  ipcMain.handle('pdf:combine', async (_event, paths: unknown): Promise<OpResult> => {
    if (!Array.isArray(paths) || paths.length < 2) {
      return { ok: false, error: 'Choose at least two PDF files to combine.' };
    }
    const outputPath = await pickSavePath(
      'Save Combined PDF As',
      path.join(path.dirname(String(paths[0])), 'Combined.pdf'),
      'PDF Document',
      '.pdf'
    );
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('combine_pdfs', { inputPaths: paths, outputPath });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:imagesToPdf', async (_event, imagePaths: unknown): Promise<OpResult> => {
    if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
      return { ok: false, error: 'Choose at least one image file.' };
    }
    const outputPath = await pickSavePath(
      'Save PDF Created From Images',
      path.join(path.dirname(String(imagePaths[0])), 'Images.pdf'),
      'PDF Document',
      '.pdf'
    );
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('images_to_pdf', { imagePaths, outputPath });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:exportPngs', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputDir = await pickDirectory('Choose Folder for Exported PNG Images');
    if (!outputDir) return { ok: false, cancelled: true };
    const res = await runPdfEngine('export_pngs', {
      inputPath: getDocDiskPath(entry),
      outputDir,
      dpi: Number(payload?.dpi || 150),
      password: payload?.password
    });
    return { ...(res as OpResult), outputDir };
  });

  ipcMain.handle('pdf:compress', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Compressed PDF As', defaultSavePath(entry, '-compressed'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('compress_pdf', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      preset: payload?.preset || 'balanced',
      password: payload?.password
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:editText', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Edited PDF As', defaultSavePath(entry, '-edited'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('edit_text', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:editBlock', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Reflowed PDF As', defaultSavePath(entry, '-reflowed'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('edit_block', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:applyFormChanges', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Form PDF As', defaultSavePath(entry, '-form'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('apply_form_changes', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:applyStamp', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const suffix = payload?.kind === 'watermark' ? '-watermarked' : '-numbered';
    const outputPath = await pickSavePath('Save Stamped PDF As', defaultSavePath(entry, suffix), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('apply_stamp', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:scanPatterns', async (_event, docId: unknown, payload: Record<string, unknown>) => {
    const entry = requireDoc(docId);
    const res = await runPdfEngine('scan_patterns', {
      inputPath: getDocDiskPath(entry),
      ...payload
    });
    return res;
  });

  ipcMain.handle('pdf:preflightAudit', async (_event, docId: unknown, password?: string) => {
    const entry = requireDoc(docId);
    const res = await runPdfEngine('preflight_audit', {
      inputPath: getDocDiskPath(entry),
      password
    });
    return res;
  });

  ipcMain.handle('pdf:fixMetadata', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Accessible Copy As', defaultSavePath(entry, '-fixed'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('fix_metadata', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:addText', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save PDF With Added Text As', defaultSavePath(entry, '-added-text'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('add_text', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:replaceImage', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save PDF With Replaced Image As', defaultSavePath(entry, '-image-replaced'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('replace_image', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:ocr', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Searchable OCR PDF As', defaultSavePath(entry, '-ocr'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('ocr_pdf', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      language: payload?.language || 'en-US',
      skipTextPages: payload?.skipTextPages !== false,
      dpi: Number(payload?.dpi || 200),
      password: payload?.password
    }, 300000);
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:convert', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const format = String(payload?.format || 'docx');
    const diskPath = getDocDiskPath(entry);
    if (format === 'docx') {
      const outputPath = await pickSavePath('Export PDF to Word (.docx)', defaultSavePath(entry, '', '.docx'), 'Word Document', '.docx');
      if (!outputPath) return { ok: false, cancelled: true };
      return (await runPdfEngine('convert_docx', { inputPath: diskPath, outputPath, password: payload?.password })) as OpResult;
    }
    if (format === 'pptx') {
      const outputPath = await pickSavePath('Export PDF to PowerPoint (.pptx)', defaultSavePath(entry, '', '.pptx'), 'PowerPoint Presentation', '.pptx');
      if (!outputPath) return { ok: false, cancelled: true };
      return (await runPdfEngine('convert_pptx', { inputPath: diskPath, outputPath, password: payload?.password })) as OpResult;
    }
    if (format === 'xlsx') {
      const outputPath = await pickSavePath('Export PDF to Excel (.xlsx)', defaultSavePath(entry, '', '.xlsx'), 'Excel Workbook', '.xlsx');
      if (!outputPath) return { ok: false, cancelled: true };
      const data = await runPdfEngine('extract_xlsx_data', { inputPath: diskPath, password: payload?.password });
      if (!data.ok) return data as OpResult;
      const xlsxMeta = await writeXlsxFromSheets(
        (data.sheets as Array<{ name: string; rows: string[][] }>) ?? [],
        outputPath
      );
      return {
        ok: true,
        outputPath,
        tablesDetected: data.tablesDetected,
        warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : undefined,
        ...xlsxMeta
      };
    }
    return { ok: false, error: `Unsupported export format: ${format}` };
  });

  ipcMain.handle('pdf:protect', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Password-Protected PDF As', defaultSavePath(entry, '-protected'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('protect_pdf', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:redact', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Permanently Redacted PDF As', defaultSavePath(entry, '-redacted'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('apply_redaction', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:signVisual', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Visually Signed PDF As', defaultSavePath(entry, '-signed-visual'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('sign_visual', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:createTestCert', async (_event, payload: Record<string, unknown>): Promise<OpResult> => {
    const outputPath = await pickSavePath(
      'Save Local Test Signing Identity (.p12)',
      path.join(app.getPath('documents'), 'folio-test-signer.p12'),
      'PKCS#12 Identity',
      '.p12'
    );
    if (!outputPath) return { ok: false, cancelled: true };
    return (await runPdfEngine('create_test_cert', { outputPath, ...payload })) as OpResult;
  });

  ipcMain.handle('pdf:signCertificate', async (_event, docId: unknown, payload: Record<string, unknown>): Promise<OpResult> => {
    const entry = requireDoc(docId);
    const outputPath = await pickSavePath('Save Digitally Signed PDF As', defaultSavePath(entry, '-signed'), 'PDF Document', '.pdf');
    if (!outputPath) return { ok: false, cancelled: true };
    const res = await runPdfEngine('sign_certificate', {
      inputPath: getDocDiskPath(entry),
      outputPath,
      ...payload
    });
    if (res.ok) markCreatedOutput(outputPath);
    return res as OpResult;
  });

  ipcMain.handle('pdf:verifySignatures', async (_event, docId: unknown, password?: string) => {
    const entry = requireDoc(docId);
    const res = await runPdfEngine('verify_signatures', { inputPath: getDocDiskPath(entry), password });
    return res as { ok: boolean; signatureCount: number; signatures: VerifiedSignature[]; error?: string };
  });

  ipcMain.handle('pdf:extractTextPages', async (_event, docId: unknown, password?: string) => {
    const entry = requireDoc(docId);
    try {
      const insp = await runPdfEngine('inspect', {
        inputPath: getDocDiskPath(entry),
        password,
        includeSpans: true
      });
      if (!insp.ok) return { ok: false, pages: [], error: insp.error };
      const count = Number(insp.pageCount || 0);
      const spans = (insp.spans as Array<{ pageIndex: number; text: string }>) ?? [];
      const pages: string[] = new Array(count).fill('');
      for (const sp of spans) {
        if (sp.pageIndex >= 0 && sp.pageIndex < count) {
          pages[sp.pageIndex] += (pages[sp.pageIndex] ? ' ' : '') + sp.text;
        }
      }
      return { ok: true, pages };
    } catch (err) {
      return { ok: false, pages: [], error: err instanceof Error ? err.message : 'Failed to extract text.' };
    }
  });
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed =
      details.url.startsWith('file://') ||
      details.url.startsWith('blob:') ||
      details.url.startsWith('data:') ||
      details.url.startsWith('devtools://');
    callback({ cancel: !allowed });
  });

  cachedOcrLangs = await detectWindowsOcrLanguages();
  historyStore = new HistoryStore(path.join(app.getPath('userData'), 'history.json'));
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const [, entry] of docRegistry) {
    if (entry.tempDiskPath) {
      try {
        fs.rmSync(path.dirname(entry.tempDiskPath), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
  if (process.platform !== 'darwin') app.quit();
});
