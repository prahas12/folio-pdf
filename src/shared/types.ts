export type Rotation = 0 | 90 | 180 | 270;

export type FitMode = 'fit-page' | 'fit-width' | 'custom';

export type InspectorPanel = 'none' | 'pages' | 'bookmarks' | 'comments' | 'edit' | 'signatures';

export type QuickTool = 'select' | 'hand' | 'highlight' | 'ink' | 'note' | 'redact';

export type HomeFilter = 'recent' | 'starred';

export type ActiveModal =
  | null
  | 'organize'
  | 'combine'
  | 'split'
  | 'create-images'
  | 'export'
  | 'compress'
  | 'ocr'
  | 'protect'
  | 'redact'
  | 'stamp'
  | 'preflight'
  | 'forms'
  | 'compare'
  | 'about';

export type PlacementMode =
  | null
  | { kind: 'add-text' }
  | { kind: 'sign-visual' }
  | { kind: 'form-field'; fieldType: 'text' | 'multiline' | 'checkbox' | 'dropdown' };

export interface PickedPlacement {
  nonce: number;
  kind: 'add-text' | 'sign-visual' | 'form-field';
  pageIndex: number;
  point: [number, number];
  rect: PdfRect;
  fieldType?: 'text' | 'multiline' | 'checkbox' | 'dropdown';
}

export interface HistoryItem {
  id: string;
  path: string;
  name: string;
  directory: string;
  lastOpenedAt: number;
  pageCount?: number;
  starred: boolean;
  exists: boolean;
}

export interface OpenedDocumentInfo {
  docId: string;
  historyId: string | null;
  name: string;
  path: string | null;
  directory: string;
  starred: boolean;
  byteLength: number;
  pageCount?: number;
}

export interface PageDimension {
  width: number;
  height: number;
  rotation: number;
}

export interface OutlineNode {
  id: string;
  title: string;
  dest: unknown;
  url: string | null;
  pageIndex: number | null;
  children: OutlineNode[];
}

export interface TextItemSlice {
  itemIndex: number;
  startOffset: number;
  endOffset: number;
}

export interface PageSearchMatch {
  pageIndex: number;
  text: string;
  slices: TextItemSlice[];
}

export type PdfRect = [number, number, number, number]; // [x0, y0, x1, y1] in PyMuPDF top-left PDF user points

export interface UserAnnotation {
  id: string;
  pageIndex: number;
  type: 'highlight' | 'ink' | 'note';
  color: string;
  content: string;
  author: string;
  createdAt: number;
  rects?: PdfRect[];
  strokes?: Array<Array<[number, number]>>;
  strokeWidth?: number;
  point?: [number, number];
  opacity?: number;
  fromPdf?: boolean;
}

export interface PendingRedaction {
  id: string;
  pageIndex: number;
  rect: PdfRect;
  label?: string;
}

export interface FormWidgetInfo {
  pageIndex: number;
  fieldName: string;
  fieldType: 'text' | 'checkbox' | 'radio' | 'combobox' | 'listbox' | 'signature' | 'button' | 'other';
  multiline: boolean;
  readOnly: boolean;
  value: string;
  rect: PdfRect;
}

export interface TextSpanInfo {
  pageIndex: number;
  text: string;
  bbox: PdfRect;
  origin: [number, number];
  font: string;
  matchedFontName?: string | null;
  size: number;
  color: string;
  flags: number;
  isSubset: boolean;
}

export interface TextBlockInfo {
  pageIndex: number;
  text: string;
  lineCount: number;
  bbox: PdfRect;
  font: string;
  matchedFontName?: string | null;
  size: number;
  color: string;
  flags: number;
  isSubset: boolean;
}

export interface FormFieldDraft {
  id: string;
  pageIndex: number;
  fieldType: 'text' | 'multiline' | 'checkbox' | 'dropdown';
  fieldName: string;
  rect: PdfRect;
  defaultValue?: string;
  options?: string[];
  fontSize?: number;
  readOnly?: boolean;
  required?: boolean;
}

export interface PatternHit {
  kind: 'email' | 'phone' | 'ssn' | 'card' | 'url';
  text: string;
  pageIndex: number;
  rect: PdfRect;
}

export interface PreflightCheck {
  name: string;
  status: 'pass' | 'warn' | 'info';
  detail: string;
  fixable?: boolean;
}

export interface PreflightReport {
  ok: boolean;
  checks: PreflightCheck[];
  summary: {
    passed: number;
    warnings: number;
    total: number;
    title: string;
    author: string;
    subject: string;
    language: string;
  };
  error?: string;
}

export interface ImageInfo {
  pageIndex: number;
  xref: number;
  widthPx: number;
  heightPx: number;
  bbox: PdfRect;
}

export interface SignatureFieldInfo {
  pageIndex: number;
  fieldName: string;
  signed: boolean;
  rect: PdfRect;
}

export interface VerifiedSignature {
  fieldName: string;
  signed: boolean;
  valid: boolean;
  integrityIntact?: boolean;
  signerName?: string;
  subjectCN?: string;
  issuerCN?: string;
  selfSigned?: boolean;
  validFrom?: string;
  validTo?: string;
  signingTime?: string;
  reason?: string;
  coversWholeFile?: boolean;
  trustedByWindowsRoot?: boolean;
  trustStatus?: string;
  reasonDetail?: string;
  error?: string;
}

export interface DocumentInspection {
  ok: boolean;
  pageCount: number;
  isEncrypted: boolean;
  permissions: number;
  metadata: Record<string, string>;
  hasSignatures: boolean;
  signatures: SignatureFieldInfo[];
  pages: Array<{ pageIndex: number; width: number; height: number; rotation: number }>;
  widgets: FormWidgetInfo[];
  annotations: Array<{
    pageIndex: number;
    xref: number;
    type: string;
    rect: PdfRect;
    rects?: PdfRect[];
    strokes?: Array<Array<[number, number]>>;
    strokeWidth?: number;
    opacity?: number | null;
    content: string;
    title: string;
    id: string;
    color?: string;
  }>;
  spans: TextSpanInfo[];
  blocks?: TextBlockInfo[];
  images: ImageInfo[];
}

export interface EditableSnapshot {
  annotations: UserAnnotation[];
  deletedAnnotationIds: string[];
  formValues: Record<string, string | boolean>;
  redactions: PendingRedaction[];
}

export interface DocumentTabState {
  tabId: string;
  docId: string;
  historyId: string | null;
  name: string;
  path: string | null;
  starred: boolean;
  currentPage: number;
  numPages: number;
  zoomScale: number;
  fitMode: FitMode;
  rotation: Rotation;
  scrollTop: number;
  scrollLeft: number;
  thumbnailScale: number;
  findOpen: boolean;
  findQuery: string;
  findCaseSensitive: boolean;
  findActiveIndex: number;
  status: 'loading' | 'password-required' | 'ready' | 'error';
  password?: string;
  passwordError?: string;
  errorMessage?: string;
  pageDimensions: PageDimension[];
  outline: OutlineNode[];
  activeBookmarkId: string | null;
  quickTool: QuickTool;
  activeColor: string;
  hasSignatures: boolean;
  isEncrypted: boolean;
  annotations: UserAnnotation[];
  deletedAnnotationIds: string[];
  formWidgets: FormWidgetInfo[];
  formValues: Record<string, string | boolean>;
  redactions: PendingRedaction[];
  undoStack: EditableSnapshot[];
  redoStack: EditableSnapshot[];
  dirty: boolean;
}

export interface OpenFailure {
  name: string;
  path?: string;
  message: string;
  missing?: boolean;
  historyId?: string;
}

export interface OpenResult {
  opened: OpenedDocumentInfo[];
  failures: OpenFailure[];
  cancelled: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  ocrLanguages: string[];
  initialDocs: OpenedDocumentInfo[];
  initialFailures: OpenFailure[];
}

export interface OpResult {
  ok: boolean;
  cancelled?: boolean;
  blocked?: boolean;
  error?: string;
  outputPath?: string;
  outputDir?: string;
  warnings?: string[];
  [key: string]: unknown;
}

export interface OrganizeEntry {
  source: 'main' | string;
  pageIndex: number;
  rotationDelta: number;
}

export interface FolioBridge {
  getAppInfo(): Promise<AppInfo>;
  openPdfDialog(): Promise<OpenResult>;
  openMultiplePdfsForCombine(): Promise<{ cancelled: boolean; paths: Array<{ name: string; path: string }> }>;
  openImagesDialog(): Promise<{ cancelled: boolean; paths: Array<{ name: string; path: string }> }>;
  openSingleImageDialog(): Promise<{ cancelled: boolean; path?: string; name?: string }>;
  openP12Dialog(): Promise<{ cancelled: boolean; path?: string; name?: string }>;
  openByHistoryId(historyId: string): Promise<OpenResult>;
  locateHistoryItem(historyId: string): Promise<OpenResult>;
  readDocumentBytes(docId: string): Promise<Uint8Array>;
  updateDocumentMeta(docId: string, meta: { pageCount?: number }): Promise<void>;
  closeDocument(docId: string): Promise<void>;
  openCreatedOutput(outputPath: string): Promise<OpenResult>;
  listHistory(): Promise<HistoryItem[]>;
  toggleStarHistory(historyId: string): Promise<HistoryItem[]>;
  toggleStarByDocId(docId: string): Promise<{ starred: boolean; history: HistoryItem[] }>;
  removeHistory(historyId: string): Promise<HistoryItem[]>;
  openExternalUrl(url: string): Promise<{ ok: boolean; error?: string }>;
  windowMinimize(): Promise<void>;
  windowToggleMaximize(): Promise<boolean>;
  windowClose(): Promise<void>;
  windowForceClose(): Promise<void>;
  windowIsMaximized(): Promise<boolean>;
  onWindowMaximizedChange(cb: (maximized: boolean) => void): () => void;
  onFileOpenResult(cb: (result: OpenResult) => void): () => void;
  onConfirmQuitRequest(cb: () => void): () => void;

  // Pro PDF Engine operations (M2-M6 + Compare)
  inspectDocument(
    docId: string,
    opts?: { password?: string; includeSpans?: boolean; includeBlocks?: boolean; includeImages?: boolean; pageIndex?: number }
  ): Promise<DocumentInspection>;
  saveEditsAs(
    docId: string,
    payload: {
      password?: string;
      suggestedSuffix?: string;
      annotations: UserAnnotation[];
      deletedAnnotationIds: string[];
      formValues: Record<string, string | boolean>;
    }
  ): Promise<OpResult>;
  printDocument(
    docId: string,
    payload?: {
      password?: string;
      dirty?: boolean;
      annotations?: UserAnnotation[];
      deletedAnnotationIds?: string[];
      formValues?: Record<string, string | boolean>;
    }
  ): Promise<{ ok: boolean; error?: string }>;
  organizePages(
    docId: string,
    payload: { password?: string; entries: OrganizeEntry[]; mode?: 'save' | 'extract'; force?: boolean }
  ): Promise<OpResult>;
  splitPdf(docId: string, payload: { password?: string; everyNPages: number }): Promise<OpResult>;
  combinePdfs(paths: string[]): Promise<OpResult>;
  imagesToPdf(imagePaths: string[]): Promise<OpResult>;
  exportPngs(docId: string, payload: { password?: string; dpi: number }): Promise<OpResult>;
  compressPdf(docId: string, payload: { password?: string; preset: 'balanced' | 'smaller' | 'maximum' }): Promise<OpResult>;
  editText(
    docId: string,
    payload: {
      password?: string;
      pageIndex: number;
      bbox: PdfRect;
      origin: [number, number];
      oldText: string;
      newText: string;
      font: string;
      fontSize: number;
      color: string;
      flags: number;
    }
  ): Promise<OpResult>;
  editBlock(
    docId: string,
    payload: {
      password?: string;
      pageIndex: number;
      bbox: PdfRect;
      oldText: string;
      newText: string;
      font: string;
      fontSize: number;
      color: string;
      flags: number;
      align?: number;
    }
  ): Promise<OpResult>;
  applyFormChanges(
    docId: string,
    payload: {
      password?: string;
      addedFields: Array<Omit<FormFieldDraft, 'id'>>;
      deletedFieldNames: string[];
    }
  ): Promise<OpResult>;
  applyStamp(
    docId: string,
    payload: {
      password?: string;
      kind: 'watermark' | 'header-footer';
      text?: string;
      rotation?: number;
      opacity?: number;
      fontSize?: number;
      color?: string;
      headerLeft?: string;
      headerCenter?: string;
      headerRight?: string;
      footerLeft?: string;
      footerCenter?: string;
      footerRight?: string;
      batesPrefix?: string;
      batesDigits?: number;
      batesStart?: number;
      pageIndices?: number[];
    }
  ): Promise<OpResult>;
  scanPatterns(
    docId: string,
    payload: { password?: string; kinds: Array<'email' | 'phone' | 'ssn' | 'card' | 'url'> }
  ): Promise<{ ok: boolean; count: number; hits: PatternHit[]; error?: string }>;
  preflightAudit(docId: string, password?: string): Promise<PreflightReport>;
  fixMetadata(
    docId: string,
    payload: {
      password?: string;
      title?: string;
      author?: string;
      subject?: string;
      keywords?: string;
      language?: string;
    }
  ): Promise<OpResult>;
  addText(
    docId: string,
    payload: {
      password?: string;
      pageIndex: number;
      x: number;
      y: number;
      text: string;
      fontSize: number;
      fontFamily: string;
      color: string;
    }
  ): Promise<OpResult>;
  replaceImage(
    docId: string,
    payload: { password?: string; pageIndex: number; xref: number; imagePath: string }
  ): Promise<OpResult>;
  ocrPdf(
    docId: string,
    payload: { password?: string; language: string; skipTextPages: boolean; dpi?: number }
  ): Promise<OpResult>;
  convertPdf(
    docId: string,
    payload: { password?: string; format: 'docx' | 'xlsx' | 'pptx' }
  ): Promise<OpResult>;
  protectPdf(
    docId: string,
    payload: {
      currentPassword?: string;
      userPassword: string;
      ownerPassword: string;
      permissions: { print: boolean; copy: boolean; modify: boolean; annotate: boolean };
    }
  ): Promise<OpResult>;
  applyRedaction(
    docId: string,
    payload: {
      password?: string;
      regions: PendingRedaction[];
      terms: string[];
      scrubMetadata: boolean;
    }
  ): Promise<OpResult>;
  signVisual(
    docId: string,
    payload: {
      password?: string;
      pageIndex: number;
      rect: PdfRect;
      imageDataUrl: string;
      caption?: string;
    }
  ): Promise<OpResult>;
  createTestCert(payload: { commonName: string; certPassword: string }): Promise<OpResult>;
  signCertificate(
    docId: string,
    payload: {
      p12Path: string;
      certPassword: string;
      pdfPassword?: string;
      pageIndex: number;
      rect?: PdfRect;
      reason: string;
      location?: string;
    }
  ): Promise<OpResult>;
  verifySignatures(docId: string, password?: string): Promise<{ ok: boolean; signatureCount: number; signatures: VerifiedSignature[]; error?: string }>;
  extractTextPages(docId: string, password?: string): Promise<{ ok: boolean; pages: string[]; error?: string }>;
}

declare global {
  interface Window {
    folio: FolioBridge;
  }
}
