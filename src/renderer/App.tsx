import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  ActiveModal,
  DocumentTabState,
  FormFieldDraft,
  HistoryItem,
  HomeFilter,
  InspectorPanel as InspectorKind,
  OpenedDocumentInfo,
  OpenResult,
  OutlineNode,
  PageSearchMatch,
  PdfRect,
  PickedPlacement,
  PlacementMode,
  QuickTool,
  UserAnnotation
} from '../shared/types';
import { computeResponsiveLayout, rotateClockwise, stepZoom } from '../shared/geometry';
import { buildPageSearchMatches, pickInitialSearchMatch, stepSearchMatch } from '../shared/search';
import { isSafeExternalUrl } from '../shared/validation';
import { pushEditSnapshot, redoEdit, undoEdit } from '../shared/editState';
import {
  createPdfLoadingTask,
  extractOutline,
  extractPageDimensions,
  resolveDestinationPageIndex
} from './pdfEngine';
import { TabStrip } from './components/TabStrip';
import { CommandRow } from './components/CommandRow';
import { AllToolsPanel } from './components/AllToolsPanel';
import { HomeView } from './components/HomeView';
import { InspectorPanel } from './components/InspectorPanel';
import { NavRail } from './components/NavRail';
import { DocumentViewport, type ScrollRequest } from './components/DocumentViewport';
import { ExternalLinkModal } from './components/ExternalLinkModal';
import { OrganizeModal } from './components/OrganizeModal';
import { ToolsModal } from './components/ToolsModal';
import { CompareModal } from './components/CompareModal';
import { AboutModal } from './components/AboutModal';
import { StampModal } from './components/StampModal';
import { PreflightModal } from './components/PreflightModal';
import { FormBuilderModal } from './components/FormBuilderModal';

interface DocRuntime {
  bytes: Uint8Array | null;
  pdfDoc: PDFDocumentProxy | null;
  pageTexts: Array<Array<{ str: string; hasEOL?: boolean }> | null>;
}

export function App() {
  const [tabs, setTabs] = useState<DocumentTabState[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [isHomeActive, setIsHomeActive] = useState(true);
  const [homeFilter, setHomeFilter] = useState<HomeFilter>('recent');
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [appVersion, setAppVersion] = useState('1.0.0');
  const [ocrLanguages, setOcrLanguages] = useState<string[]>(['en-US']);
  const [allToolsOpen, setAllToolsOpen] = useState(true);
  const [inspectorPanel, setInspectorPanel] = useState<InspectorKind>('none');
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [placementMode, setPlacementMode] = useState<PlacementMode>(null);
  const [pickedPlacement, setPickedPlacement] = useState<PickedPlacement | null>(null);
  const [draftFormFields, setDraftFormFields] = useState<FormFieldDraft[]>([]);
  const [deletedFormFieldNames, setDeletedFormFieldNames] = useState<string[]>([]);
  const placementNonceRef = useRef(0);
  const [isMaximized, setIsMaximized] = useState(false);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingExternalUrl, setPendingExternalUrl] = useState<string | null>(null);
  const [dirtyCloseTarget, setDirtyCloseTarget] = useState<'quit' | string | null>(null);
  const [searchMatchesMap, setSearchMatchesMap] = useState<Map<string, PageSearchMatch[]>>(new Map());
  const [searchingTabId, setSearchingTabId] = useState<string | null>(null);
  const [scrollRequest, setScrollRequest] = useState<{ tabId: string; req: ScrollRequest } | null>(null);
  const [findFocusToken, setFindFocusToken] = useState(0);
  const [viewportFocusToken, setViewportFocusToken] = useState(0);

  const runtimeRef = useRef<Map<string, DocRuntime>>(new Map());
  const tabsRef = useRef<DocumentTabState[]>([]);
  tabsRef.current = tabs;
  const tabSeqRef = useRef(0);
  const annSeqRef = useRef(1);
  const scrollNonceRef = useRef(0);
  const searchRunRef = useRef(0);
  const lastNoteEditRef = useRef<{ id: string; at: number } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);

  const showNotice = useCallback((message: string, durationMs = 4500) => {
    setNotice(message);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), durationMs);
  }, []);

  const updateTab = useCallback((tabId: string, updater: (prev: DocumentTabState) => DocumentTabState) => {
    setTabs((prev) => prev.map((t) => (t.tabId === tabId ? updater(t) : t)));
  }, []);

  const refreshHistory = useCallback(async () => {
    const items = await window.folio.listHistory();
    setHistory(items);
  }, []);

  const loadPdfIntoTab = useCallback(
    async (tabId: string, docId: string, bytesOverride?: Uint8Array, password?: string) => {
      let rt = runtimeRef.current.get(tabId);
      if (!rt) {
        rt = { bytes: null, pdfDoc: null, pageTexts: [] };
        runtimeRef.current.set(tabId, rt);
      }

      try {
        const bytes = bytesOverride ?? rt.bytes ?? (await window.folio.readDocumentBytes(docId));
        rt.bytes = bytes;

        if (rt.pdfDoc) {
          try {
            await rt.pdfDoc.destroy();
          } catch {
            // no-op
          }
          rt.pdfDoc = null;
        }

        const task = createPdfLoadingTask(bytes, password);
        const doc = await task.promise;

        if (!runtimeRef.current.has(tabId)) {
          await doc.destroy();
          return;
        }

        const [pageDimensions, outline] = await Promise.all([
          extractPageDimensions(doc),
          extractOutline(doc)
        ]);

        if (!runtimeRef.current.has(tabId)) {
          await doc.destroy();
          return;
        }

        rt.pdfDoc = doc;
        rt.pageTexts = new Array(doc.numPages).fill(null);

        await window.folio.updateDocumentMeta(docId, { pageCount: doc.numPages });
        refreshHistory();

        // Inspect widgets, existing annotations, encryption, and signatures via local PDF engine
        let hasSignatures = false;
        let isEncrypted = false;
        let formWidgets: DocumentTabState['formWidgets'] = [];
        let initialFormValues: Record<string, string | boolean> = {};
        let existingAnnots: UserAnnotation[] = [];
        try {
          const insp = await window.folio.inspectDocument(docId, { password });
          if (insp.ok) {
            hasSignatures = Boolean(insp.hasSignatures);
            isEncrypted = Boolean(insp.isEncrypted);
            formWidgets = insp.widgets ?? [];
            for (const w of formWidgets) {
              if (!w.fieldName) continue;
              if (w.fieldType === 'checkbox') {
                initialFormValues[w.fieldName] = w.value !== '' && w.value !== 'Off';
              } else if (w.fieldType === 'text' || w.fieldType === 'combobox') {
                initialFormValues[w.fieldName] = w.value;
              }
            }
            existingAnnots = (insp.annotations ?? [])
              .filter((a) => a.type === 'Highlight' || a.type === 'Text' || a.type === 'Ink')
              .map((a) => ({
                id: a.id,
                pageIndex: a.pageIndex,
                type: a.type === 'Highlight' ? 'highlight' : a.type === 'Ink' ? 'ink' : 'note',
                color: a.color || (a.type === 'Highlight' ? '#facc15' : a.type === 'Ink' ? '#dc2626' : '#f59e0b'),
                opacity: typeof a.opacity === 'number' ? a.opacity : undefined,
                content: a.content,
                author: a.title || 'Author',
                createdAt: Date.now(),
                rects: a.type === 'Highlight' ? (a.rects && a.rects.length > 0 ? a.rects : [a.rect]) : undefined,
                strokes: a.type === 'Ink' ? a.strokes : undefined,
                strokeWidth: a.type === 'Ink' ? a.strokeWidth : undefined,
                point: a.type === 'Text' ? [a.rect[0] + 10, a.rect[1] + 10] : undefined,
                fromPdf: true
              }));
          }
        } catch {
          // Non-fatal: reading still works via PDF.js even if engine inspect fails
        }

        updateTab(tabId, (prev) => ({
          ...prev,
          status: 'ready',
          password,
          passwordError: undefined,
          errorMessage: undefined,
          numPages: doc.numPages,
          pageDimensions,
          outline,
          currentPage: 1,
          hasSignatures,
          isEncrypted,
          formWidgets,
          formValues: initialFormValues,
          annotations: existingAnnots
        }));
      } catch (err) {
        if (!runtimeRef.current.has(tabId)) return;
        const anyErr = err as { name?: string; code?: number; message?: string };
        if (anyErr?.name === 'PasswordException') {
          const incorrect = anyErr.code === 2;
          updateTab(tabId, (prev) => ({
            ...prev,
            status: 'password-required',
            passwordError: incorrect ? 'Incorrect password. Please try again.' : undefined
          }));
          return;
        }
        updateTab(tabId, (prev) => ({
          ...prev,
          status: 'error',
          errorMessage: anyErr?.message || 'The file is not a valid or supported PDF document.'
        }));
      }
    },
    [refreshHistory, updateTab]
  );

  const openDocumentInfos = useCallback(
    async (docs: OpenedDocumentInfo[]) => {
      if (docs.length === 0) return;
      let lastTabId: string | null = null;
      const existingTabs = tabsRef.current;
      const toAdd: DocumentTabState[] = [];

      for (const info of docs) {
        const existing = info.path
          ? [...existingTabs, ...toAdd].find((t) => t.path && t.path.toLowerCase() === info.path!.toLowerCase())
          : undefined;
        if (existing) {
          lastTabId = existing.tabId;
          void window.folio.closeDocument(info.docId);
          continue;
        }
        const tabId = `tab-${++tabSeqRef.current}`;
        toAdd.push({
          tabId,
          docId: info.docId,
          historyId: info.historyId,
          name: info.name,
          path: info.path,
          starred: info.starred,
          currentPage: 1,
          numPages: info.pageCount ?? 0,
          zoomScale: 1,
          fitMode: 'fit-page',
          rotation: 0,
          scrollTop: 0,
          scrollLeft: 0,
          thumbnailScale: 1,
          findOpen: false,
          findQuery: '',
          findCaseSensitive: false,
          findActiveIndex: -1,
          status: 'loading',
          pageDimensions: [],
          outline: [],
          activeBookmarkId: null,
          quickTool: 'select',
          activeColor: '#facc15',
          hasSignatures: false,
          isEncrypted: false,
          annotations: [],
          deletedAnnotationIds: [],
          formWidgets: [],
          formValues: {},
          redactions: [],
          undoStack: [],
          redoStack: [],
          dirty: false
        });
        lastTabId = tabId;
      }

      if (toAdd.length > 0) {
        for (const nt of toAdd) {
          runtimeRef.current.set(nt.tabId, { bytes: null, pdfDoc: null, pageTexts: [] });
        }
        setTabs((prev) => [...prev, ...toAdd]);
      }

      if (lastTabId) {
        setActiveTabId(lastTabId);
        setIsHomeActive(false);
      }

      for (const nt of toAdd) {
        void loadPdfIntoTab(nt.tabId, nt.docId);
      }
      await refreshHistory();
    },
    [loadPdfIntoTab, refreshHistory]
  );

  const handleOpenResult = useCallback(
    async (result: OpenResult) => {
      if (result.failures.length > 0) {
        showNotice(result.failures[0].message, 6000);
        await refreshHistory();
      }
      if (result.opened.length > 0) await openDocumentInfos(result.opened);
    },
    [openDocumentInfos, refreshHistory, showNotice]
  );

  const handleOpenPdfDialog = useCallback(async () => {
    const result = await window.folio.openPdfDialog();
    if (!result.cancelled) await handleOpenResult(result);
  }, [handleOpenResult]);

  const handleOpenCreatedOutput = useCallback(
    async (outputPath: string) => {
      const res = await window.folio.openCreatedOutput(outputPath);
      await handleOpenResult(res);
    },
    [handleOpenResult]
  );

  const performCloseTab = useCallback(
    (tabId: string) => {
      const target = tabsRef.current.find((t) => t.tabId === tabId);
      if (!target) return;

      const rt = runtimeRef.current.get(tabId);
      runtimeRef.current.delete(tabId);
      if (rt?.pdfDoc) void rt.pdfDoc.destroy().catch(() => undefined);
      void window.folio.closeDocument(target.docId);

      setSearchMatchesMap((prev) => {
        if (!prev.has(tabId)) return prev;
        const next = new Map(prev);
        next.delete(tabId);
        return next;
      });

      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.tabId === tabId);
        const remaining = prev.filter((t) => t.tabId !== tabId);
        if (activeTabId === tabId) {
          if (remaining.length === 0) {
            setActiveTabId(null);
            setIsHomeActive(true);
          } else {
            const nextIdx = Math.min(idx, remaining.length - 1);
            setActiveTabId(remaining[nextIdx].tabId);
          }
        }
        return remaining;
      });
    },
    [activeTabId]
  );

  const requestCloseTab = useCallback(
    (tabId: string) => {
      const target = tabsRef.current.find((t) => t.tabId === tabId);
      if (target?.dirty) {
        setDirtyCloseTarget(tabId);
        return;
      }
      performCloseTab(tabId);
    },
    [performCloseTab]
  );

  // Startup & quit confirmation listener
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [info, items, max] = await Promise.all([
        window.folio.getAppInfo(),
        window.folio.listHistory(),
        window.folio.windowIsMaximized()
      ]);
      if (!mounted) return;
      setHistory(items);
      setIsMaximized(max);
      if (info.version) setAppVersion(info.version);
      if (info.ocrLanguages?.length) setOcrLanguages(info.ocrLanguages);
      if (info.initialFailures.length > 0) showNotice(info.initialFailures[0].message, 6000);
      if (info.initialDocs.length > 0) await openDocumentInfos(info.initialDocs);
    })();

    const unsubMax = window.folio.onWindowMaximizedChange((max) => setIsMaximized(max));
    const unsubQuit = window.folio.onConfirmQuitRequest(() => {
      if (tabsRef.current.some((t) => t.dirty)) {
        setDirtyCloseTarget('quit');
      } else {
        void window.folio.windowForceClose();
      }
    });
    const onResize = () => setWindowWidth(window.innerWidth);
    const onGlobalWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('wheel', onGlobalWheel, { passive: false });

    return () => {
      mounted = false;
      unsubMax();
      unsubQuit();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('wheel', onGlobalWheel);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
      for (const [, rt] of runtimeRef.current) void rt.pdfDoc?.destroy().catch(() => undefined);
      runtimeRef.current.clear();
    };
  }, [openDocumentInfos, showNotice]);

  // Global drag-and-drop overlay (drop handling itself runs in preload capture phase)
  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragActive(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragActive(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
    };
    const unsubDrop = window.folio.onFileOpenResult((res) => {
      dragDepthRef.current = 0;
      setDragActive(false);
      void handleOpenResult(res);
    });

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      unsubDrop();
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleOpenResult]);

  const activeTab = useMemo(
    () => (isHomeActive ? null : tabs.find((t) => t.tabId === activeTabId) ?? null),
    [isHomeActive, tabs, activeTabId]
  );

  const activePdfDoc = activeTab ? runtimeRef.current.get(activeTab.tabId)?.pdfDoc ?? null : null;
  const activeMatches = activeTab ? searchMatchesMap.get(activeTab.tabId) ?? [] : [];

  const issueScroll = useCallback(
    (tabId: string, pageNumber: number, opts?: { focusViewport?: boolean; matchIndex?: number }) => {
      scrollNonceRef.current += 1;
      setScrollRequest({
        tabId,
        req: { pageNumber, nonce: scrollNonceRef.current, focusViewport: opts?.focusViewport, matchIndex: opts?.matchIndex }
      });
    },
    []
  );

  const jumpToPage = useCallback(
    (tabId: string, pageNumber: number, bookmarkId?: string | null) => {
      updateTab(tabId, (prev) => {
        if (prev.numPages === 0) return prev;
        return {
          ...prev,
          currentPage: Math.max(1, Math.min(prev.numPages, pageNumber)),
          activeBookmarkId: bookmarkId !== undefined ? bookmarkId : null
        };
      });
      issueScroll(tabId, pageNumber);
    },
    [issueScroll, updateTab]
  );

  const handleSaveAs = useCallback(
    async (tabId: string) => {
      const target = tabsRef.current.find((t) => t.tabId === tabId);
      if (!target || target.status !== 'ready') return;
      const newAnnots = target.annotations.filter((a) => !a.fromPdf);
      const res = await window.folio.saveEditsAs(target.docId, {
        password: target.password,
        suggestedSuffix: '-reviewed',
        annotations: newAnnots,
        deletedAnnotationIds: target.deletedAnnotationIds,
        formValues: target.formValues
      });
      if (res.cancelled) return;
      if (res.ok && res.outputPath) {
        updateTab(tabId, (prev) => ({ ...prev, dirty: false }));
        showNotice(`Saved copy to ${res.outputPath}`);
        void handleOpenCreatedOutput(res.outputPath);
      } else {
        showNotice(res.error || 'Could not save PDF copy.', 6000);
      }
    },
    [handleOpenCreatedOutput, showNotice, updateTab]
  );

  const handlePrint = useCallback(
    async (tabId: string) => {
      const target = tabsRef.current.find((t) => t.tabId === tabId);
      if (!target || target.status !== 'ready') return;
      const newAnnots = target.annotations.filter((a) => !a.fromPdf);
      const res = await window.folio.printDocument(target.docId, {
        password: target.password,
        dirty: target.dirty,
        annotations: newAnnots,
        deletedAnnotationIds: target.deletedAnnotationIds,
        formValues: target.formValues
      });
      if (!res.ok && res.error && !res.error.toLowerCase().includes('cancel')) {
        showNotice(`Print failed: ${res.error}`, 5500);
      }
    },
    [showNotice]
  );

  const runSearch = useCallback(
    async (tabId: string, query: string, caseSensitive: boolean, startPageOneBased: number, autoSelectInitial: boolean) => {
      const runId = ++searchRunRef.current;
      if (!query) {
        setSearchMatchesMap((prev) => {
          const next = new Map(prev);
          next.set(tabId, []);
          return next;
        });
        updateTab(tabId, (prev) => ({ ...prev, findActiveIndex: -1 }));
        setSearchingTabId(null);
        return;
      }

      const rt = runtimeRef.current.get(tabId);
      if (!rt?.pdfDoc) return;
      const doc = rt.pdfDoc;
      setSearchingTabId(tabId);

      const allMatches: PageSearchMatch[] = [];
      for (let i = 0; i < doc.numPages; i++) {
        if (runId !== searchRunRef.current) return;
        let items = rt.pageTexts[i];
        if (!items) {
          const page = await doc.getPage(i + 1);
          const content = await page.getTextContent();
          items = content.items.map((it) => {
            const obj = it as { str?: string; hasEOL?: boolean };
            return { str: typeof obj.str === 'string' ? obj.str : '', hasEOL: Boolean(obj.hasEOL) };
          });
          rt.pageTexts[i] = items;
        }
        const pageHits = buildPageSearchMatches(items, query, caseSensitive, i);
        if (pageHits.length > 0) allMatches.push(...pageHits);
      }

      if (runId !== searchRunRef.current) return;
      setSearchingTabId(null);
      setSearchMatchesMap((prev) => {
        const next = new Map(prev);
        next.set(tabId, allMatches);
        return next;
      });

      const initialIdx = autoSelectInitial ? pickInitialSearchMatch(allMatches, Math.max(0, startPageOneBased - 1)) : -1;
      updateTab(tabId, (prev) => ({ ...prev, findActiveIndex: initialIdx }));

      if (initialIdx >= 0 && allMatches[initialIdx]) {
        const hitPage = allMatches[initialIdx].pageIndex + 1;
        updateTab(tabId, (prev) => ({ ...prev, currentPage: hitPage, activeBookmarkId: null }));
        issueScroll(tabId, hitPage, { matchIndex: initialIdx });
      }
    },
    [issueScroll, updateTab]
  );

  useEffect(() => {
    if (!activeTab || !activeTab.findOpen || activeTab.status !== 'ready') return;
    const handle = window.setTimeout(() => {
      void runSearch(activeTab.tabId, activeTab.findQuery, activeTab.findCaseSensitive, activeTab.currentPage, true);
    }, 80);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.tabId, activeTab?.findOpen, activeTab?.findQuery, activeTab?.findCaseSensitive, activeTab?.status]);

  const stepMatch = useCallback(
    (tabId: string, direction: 'next' | 'prev') => {
      const tab = tabs.find((t) => t.tabId === tabId);
      const matches = searchMatchesMap.get(tabId) ?? [];
      if (!tab) return;
      if (tab.findQuery && matches.length === 0) {
        void runSearch(tabId, tab.findQuery, tab.findCaseSensitive, tab.currentPage, true);
        return;
      }
      const nextIdx = stepSearchMatch(matches.length, tab.findActiveIndex, direction);
      if (nextIdx < 0 || !matches[nextIdx]) return;
      const hitPage = matches[nextIdx].pageIndex + 1;
      updateTab(tabId, (prev) => ({ ...prev, findActiveIndex: nextIdx, currentPage: hitPage, activeBookmarkId: null }));
      issueScroll(tabId, hitPage, { matchIndex: nextIdx });
    },
    [issueScroll, runSearch, searchMatchesMap, tabs, updateTab]
  );

  const openFindForActiveTab = useCallback(() => {
    if (!activeTab || activeTab.status !== 'ready') return;
    updateTab(activeTab.tabId, (prev) => ({ ...prev, findOpen: true }));
    setFindFocusToken((n) => n + 1);
  }, [activeTab, updateTab]);

  const closeFindForActiveTab = useCallback(() => {
    if (!activeTab) return;
    updateTab(activeTab.tabId, (prev) => ({ ...prev, findOpen: false }));
    setViewportFocusToken((n) => n + 1);
  }, [activeTab, updateTab]);

  const handleNavigateDest = useCallback(
    async (tabId: string, dest: unknown) => {
      const rt = runtimeRef.current.get(tabId);
      if (!rt?.pdfDoc) return;
      const pageIdx = await resolveDestinationPageIndex(rt.pdfDoc, dest);
      if (pageIdx !== null) jumpToPage(tabId, pageIdx + 1);
      else showNotice('Could not resolve that internal document destination.');
    },
    [jumpToPage, showNotice]
  );

  const handleSelectBookmark = useCallback(
    async (tabId: string, node: OutlineNode) => {
      if (node.pageIndex !== null) jumpToPage(tabId, node.pageIndex + 1, node.id);
      else if (node.dest) {
        const rt = runtimeRef.current.get(tabId);
        if (!rt?.pdfDoc) return;
        const pageIdx = await resolveDestinationPageIndex(rt.pdfDoc, node.dest);
        if (pageIdx !== null) jumpToPage(tabId, pageIdx + 1, node.id);
      } else if (node.url && isSafeExternalUrl(node.url)) setPendingExternalUrl(node.url);
    },
    [jumpToPage]
  );

  const handleZoomStep = useCallback(
    (tabId: string, direction: 'in' | 'out') => {
      updateTab(tabId, (prev) => ({ ...prev, fitMode: 'custom', zoomScale: stepZoom(prev.zoomScale, direction) }));
    },
    [updateTab]
  );

  const handleSetFitMode = useCallback(
    (tabId: string, mode: 'fit-page' | 'fit-width') => {
      updateTab(tabId, (prev) => ({ ...prev, fitMode: mode }));
    },
    [updateTab]
  );

  const handleRotate = useCallback((tabId: string) => {
    updateTab(tabId, (prev) => ({ ...prev, rotation: rotateClockwise(prev.rotation) }));
  }, [updateTab]);

  const handleToggleStarTab = useCallback(
    async (tabId: string) => {
      const target = tabs.find((t) => t.tabId === tabId);
      if (!target || !target.historyId) return;
      const res = await window.folio.toggleStarByDocId(target.docId);
      setHistory(res.history);
      updateTab(tabId, (prev) => ({ ...prev, starred: res.starred }));
    },
    [tabs, updateTab]
  );

  const handleToggleStarHistory = useCallback(async (historyId: string) => {
    const items = await window.folio.toggleStarHistory(historyId);
    setHistory(items);
    const updated = items.find((i) => i.id === historyId);
    if (updated) {
      setTabs((prev) => prev.map((t) => (t.historyId === historyId ? { ...t, starred: updated.starred } : t)));
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'o') {
          e.preventDefault();
          void handleOpenPdfDialog();
          return;
        }
        if (key === 'w' && activeTab) {
          e.preventDefault();
          requestCloseTab(activeTab.tabId);
          return;
        }
        if (key === 's' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          void handleSaveAs(activeTab.tabId);
          return;
        }
        if (key === 'p' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          void handlePrint(activeTab.tabId);
          return;
        }
        if (key === 'f' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          openFindForActiveTab();
          return;
        }
        if (!isTextField && key === 'z' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          updateTab(activeTab.tabId, (prev) => (e.shiftKey ? redoEdit(prev) : undoEdit(prev)));
          return;
        }
        if (!isTextField && key === 'y' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          updateTab(activeTab.tabId, (prev) => redoEdit(prev));
          return;
        }
        if (key === 'tab' && tabs.length > 1) {
          e.preventDefault();
          const currentIdx = tabs.findIndex((t) => t.tabId === activeTabId);
          const nextIdx = e.shiftKey ? (currentIdx - 1 + tabs.length) % tabs.length : (currentIdx + 1) % tabs.length;
          setActiveTabId(tabs[nextIdx].tabId);
          setIsHomeActive(false);
          return;
        }
        if (key === '0' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          handleSetFitMode(activeTab.tabId, 'fit-page');
          return;
        }
        if (key === '1' && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          handleSetFitMode(activeTab.tabId, 'fit-width');
          return;
        }
        if ((e.key === '+' || e.key === '=') && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          handleZoomStep(activeTab.tabId, 'in');
          return;
        }
        if ((e.key === '-' || e.key === '_') && activeTab && activeTab.status === 'ready') {
          e.preventDefault();
          handleZoomStep(activeTab.tabId, 'out');
          return;
        }
      }

      if (isTextField) return;
      if (e.key === 'Escape') {
        if (placementMode) {
          const wasForm = placementMode.kind === 'form-field';
          setPlacementMode(null);
          if (wasForm) setActiveModal('forms');
        } else if (dirtyCloseTarget) setDirtyCloseTarget(null);
        else if (activeModal) setActiveModal(null);
        else if (pendingExternalUrl) setPendingExternalUrl(null);
        else if (activeTab?.findOpen) closeFindForActiveTab();
        return;
      }

      if (activeTab && activeTab.status === 'ready') {
        if (e.key === 'PageDown') {
          e.preventDefault();
          jumpToPage(activeTab.tabId, Math.min(activeTab.numPages, activeTab.currentPage + 1));
        } else if (e.key === 'PageUp') {
          e.preventDefault();
          jumpToPage(activeTab.tabId, Math.max(1, activeTab.currentPage - 1));
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeModal,
    activeTab,
    activeTabId,
    closeFindForActiveTab,
    dirtyCloseTarget,
    handleOpenPdfDialog,
    handlePrint,
    handleSaveAs,
    handleSetFitMode,
    handleZoomStep,
    jumpToPage,
    openFindForActiveTab,
    pendingExternalUrl,
    placementMode,
    requestCloseTab,
    tabs,
    updateTab
  ]);

  const responsive = computeResponsiveLayout(windowWidth, allToolsOpen, inspectorPanel);
  const narrowCommands = windowWidth < 960;

  return (
    <div className="app-shell">
      <TabStrip
        tabs={tabs}
        activeTabId={activeTabId}
        isHomeActive={isHomeActive}
        isMaximized={isMaximized}
        onSelectHome={() => setIsHomeActive(true)}
        onSelectTab={(id) => {
          setActiveTabId(id);
          setIsHomeActive(false);
        }}
        onCloseTab={requestCloseTab}
        onToggleStarTab={handleToggleStarTab}
        onOpenFile={() => void handleOpenPdfDialog()}
        onMinimize={() => void window.folio.windowMinimize()}
        onToggleMaximize={() => void window.folio.windowToggleMaximize().then(setIsMaximized)}
        onCloseWindow={() => void window.folio.windowClose()}
      />

      <CommandRow
        allToolsOpen={allToolsOpen}
        inspectorPanel={inspectorPanel}
        hasActiveDoc={Boolean(activeTab && activeTab.status === 'ready')}
        dirty={Boolean(activeTab?.dirty)}
        canUndo={Boolean(activeTab && activeTab.undoStack.length > 0)}
        canRedo={Boolean(activeTab && activeTab.redoStack.length > 0)}
        findOpen={Boolean(activeTab?.findOpen)}
        narrowMode={narrowCommands}
        onToggleAllTools={() => setAllToolsOpen((v) => !v)}
        onSelectRead={() => {
          setAllToolsOpen(false);
          if (inspectorPanel === 'edit' || inspectorPanel === 'signatures') setInspectorPanel('none');
        }}
        onOpenEdit={() => setInspectorPanel((p) => (p === 'edit' ? 'none' : 'edit'))}
        onOpenSignatures={() => setInspectorPanel((p) => (p === 'signatures' ? 'none' : 'signatures'))}
        onOpenModal={(m) => setActiveModal(m)}
        onOpenFind={openFindForActiveTab}
        onOpenFile={() => void handleOpenPdfDialog()}
        onSaveAs={() => activeTab && void handleSaveAs(activeTab.tabId)}
        onPrint={() => activeTab && void handlePrint(activeTab.tabId)}
        onUndo={() => activeTab && updateTab(activeTab.tabId, undoEdit)}
        onRedo={() => activeTab && updateTab(activeTab.tabId, redoEdit)}
      />

      {isHomeActive || !activeTab ? (
        <HomeView
          history={history}
          filter={homeFilter}
          onFilterChange={setHomeFilter}
          onOpenFileDialog={() => void handleOpenPdfDialog()}
          onOpenHistoryItem={async (item) => {
            const res = await window.folio.openByHistoryId(item.id);
            await handleOpenResult(res);
          }}
          onToggleStar={(id) => void handleToggleStarHistory(id)}
          onLocateItem={async (id) => {
            const res = await window.folio.locateHistoryItem(id);
            if (!res.cancelled) await handleOpenResult(res);
          }}
          onRemoveItem={async (id) => {
            const updated = await window.folio.removeHistory(id);
            setHistory(updated);
          }}
        />
      ) : (
        <main className="workspace">
          {responsive.showAllTools && (
            <AllToolsPanel
              width={responsive.allToolsWidth}
              overlay={responsive.allToolsOverlay}
              hasActiveDoc={activeTab.status === 'ready'}
              onClose={() => setAllToolsOpen(false)}
              onOpenModal={(m) => setActiveModal(m)}
              onOpenPanel={(p) => setInspectorPanel(p)}
            />
          )}

          <DocumentViewport
            key={activeTab.tabId}
            tab={activeTab}
            doc={activePdfDoc}
            searchMatches={activeMatches}
            searching={searchingTabId === activeTab.tabId}
            scrollRequest={scrollRequest?.tabId === activeTab.tabId ? scrollRequest.req : null}
            findFocusToken={findFocusToken}
            viewportFocusToken={viewportFocusToken}
            onCurrentPageChange={(page) =>
              updateTab(activeTab.tabId, (prev) => (prev.currentPage === page ? prev : { ...prev, currentPage: page }))
            }
            onZoomChange={(zoomScale) =>
              updateTab(activeTab.tabId, (prev) => (Math.abs(prev.zoomScale - zoomScale) < 0.0005 ? prev : { ...prev, zoomScale }))
            }
            onManualZoom={(zoomScale) =>
              updateTab(activeTab.tabId, (prev) =>
                prev.fitMode === 'custom' && Math.abs(prev.zoomScale - zoomScale) < 0.0005
                  ? prev
                  : { ...prev, fitMode: 'custom', zoomScale }
              )
            }
            onScrollChange={(scrollTop, scrollLeft) =>
              updateTab(activeTab.tabId, (prev) =>
                prev.scrollTop === scrollTop && prev.scrollLeft === scrollLeft ? prev : { ...prev, scrollTop, scrollLeft }
              )
            }
            onQuickToolChange={(quickTool: QuickTool) => {
              setPlacementMode(null);
              updateTab(activeTab.tabId, (prev) => ({ ...prev, quickTool }));
            }}
            placementMode={placementMode}
            onCancelPlacement={() => {
              const prevKind = placementMode?.kind;
              setPlacementMode(null);
              if (prevKind === 'form-field') setActiveModal('forms');
            }}
            onPickPlacement={(pageIndex, point, rect) => {
              const pm = placementMode;
              setPlacementMode(null);
              if (!pm) return;
              placementNonceRef.current += 1;
              setPickedPlacement({
                nonce: placementNonceRef.current,
                kind: pm.kind,
                pageIndex,
                point,
                rect,
                fieldType: pm.kind === 'form-field' ? pm.fieldType : undefined
              });
              if (pm.kind === 'form-field') {
                setActiveModal('forms');
              } else if (pm.kind === 'add-text') {
                setInspectorPanel('edit');
                showNotice(`Text position set on page ${pageIndex + 1} (${Math.round(point[0])}, ${Math.round(point[1])}).`);
              } else if (pm.kind === 'sign-visual') {
                setInspectorPanel('signatures');
                showNotice(`Signature area set on page ${pageIndex + 1}.`);
              }
            }}
            onFormValueChange={(fieldName, value) =>
              updateTab(activeTab.tabId, (prev) =>
                pushEditSnapshot(prev, (s) => ({
                  ...s,
                  formValues: { ...s.formValues, [fieldName]: value }
                }))
              )
            }
            onAddAnnotation={(ann) => {
              const id = `folio-ann-${Date.now()}-${annSeqRef.current++}`;
              updateTab(activeTab.tabId, (prev) =>
                pushEditSnapshot(prev, (s) => ({
                  ...s,
                  annotations: [...s.annotations, { ...ann, id, author: 'Folio User', createdAt: Date.now() }]
                }))
              );
              if (ann.type === 'note') {
                setInspectorPanel('comments');
                showNotice('Sticky note placed — type your note in the Comments panel.');
              }
            }}
            onAddRedaction={(pageIndex: number, rect: PdfRect) => {
              const id = `folio-red-${Date.now()}-${annSeqRef.current++}`;
              updateTab(activeTab.tabId, (prev) =>
                pushEditSnapshot(prev, (s) => ({
                  ...s,
                  redactions: [...s.redactions, { id, pageIndex, rect }]
                }))
              );
              setInspectorPanel('comments');
              showNotice('Redaction area marked. Open Redact PDF to remove permanently.');
            }}
            onSelectNote={() => setInspectorPanel('comments')}
            onNavigateDest={(dest) => void handleNavigateDest(activeTab.tabId, dest)}
            onConfirmExternalUrl={(url) => {
              if (isSafeExternalUrl(url)) setPendingExternalUrl(url);
            }}
            onFindQueryChange={(q) => updateTab(activeTab.tabId, (prev) => ({ ...prev, findQuery: q }))}
            onFindToggleCase={() =>
              updateTab(activeTab.tabId, (prev) => ({ ...prev, findCaseSensitive: !prev.findCaseSensitive }))
            }
            onFindNext={() => stepMatch(activeTab.tabId, 'next')}
            onFindPrev={() => stepMatch(activeTab.tabId, 'prev')}
            onFindSubmit={() => {
              if (activeMatches.length === 0 && activeTab.findQuery) {
                void runSearch(activeTab.tabId, activeTab.findQuery, activeTab.findCaseSensitive, activeTab.currentPage, true);
              } else {
                stepMatch(activeTab.tabId, 'next');
              }
            }}
            onFindClose={closeFindForActiveTab}
            onSubmitPassword={(pw) => void loadPdfIntoTab(activeTab.tabId, activeTab.docId, undefined, pw)}
            onCancelPassword={() => performCloseTab(activeTab.tabId)}
            onCloseTab={() => requestCloseTab(activeTab.tabId)}
          />

          {responsive.showInspector && inspectorPanel !== 'none' && (
            <InspectorPanel
              kind={inspectorPanel}
              width={responsive.inspectorWidth}
              overlay={responsive.inspectorOverlay}
              docId={activeTab.docId}
              password={activeTab.password}
              doc={activePdfDoc}
              pageDimensions={activeTab.pageDimensions}
              currentPage={activeTab.currentPage}
              viewRotation={activeTab.rotation}
              thumbnailScale={activeTab.thumbnailScale}
              outline={activeTab.outline}
              activeBookmarkId={activeTab.activeBookmarkId}
              annotations={activeTab.annotations}
              redactions={activeTab.redactions}
              hasSignatures={activeTab.hasSignatures}
              dirty={activeTab.dirty}
              pickedPlacement={pickedPlacement}
              onStartPickAddText={() => {
                setPlacementMode({ kind: 'add-text' });
                showNotice('Click on the PDF page to choose where to insert text.');
              }}
              onStartPickSignRect={() => {
                setPlacementMode({ kind: 'sign-visual' });
                showNotice('Drag a rectangle on the PDF page for your visual signature.');
              }}
              onClearPickedPlacement={() => setPickedPlacement(null)}
              onThumbnailScaleChange={(val) => updateTab(activeTab.tabId, (prev) => ({ ...prev, thumbnailScale: val }))}
              onSelectPage={(pageNum) => jumpToPage(activeTab.tabId, pageNum)}
              onSelectBookmark={(node) => void handleSelectBookmark(activeTab.tabId, node)}
              onOpenOrganize={() => setActiveModal('organize')}
              onOpenRedactModal={() => setActiveModal('redact')}
              onUpdateAnnotationContent={(id, content) =>
                updateTab(activeTab.tabId, (prev) => {
                  const now = Date.now();
                  const prevEdit = lastNoteEditRef.current;
                  const coalesce = Boolean(prevEdit && prevEdit.id === id && now - prevEdit.at < 1500);
                  lastNoteEditRef.current = { id, at: now };
                  if (coalesce) {
                    return {
                      ...prev,
                      dirty: true,
                      annotations: prev.annotations.map((a) => (a.id === id ? { ...a, content } : a))
                    };
                  }
                  return pushEditSnapshot(prev, (s) => ({
                    ...s,
                    annotations: s.annotations.map((a) => (a.id === id ? { ...a, content } : a))
                  }));
                })
              }
              onDeleteAnnotation={(id) =>
                updateTab(activeTab.tabId, (prev) => {
                  const target = prev.annotations.find((a) => a.id === id);
                  return pushEditSnapshot(prev, (s) => ({
                    ...s,
                    annotations: s.annotations.filter((a) => a.id !== id),
                    deletedAnnotationIds: target?.fromPdf ? [...s.deletedAnnotationIds, id] : s.deletedAnnotationIds
                  }));
                })
              }
              onDeleteRedaction={(id) =>
                updateTab(activeTab.tabId, (prev) =>
                  pushEditSnapshot(prev, (s) => ({
                    ...s,
                    redactions: s.redactions.filter((r) => r.id !== id)
                  }))
                )
              }
              onSaveAs={() => void handleSaveAs(activeTab.tabId)}
              onOpenOutput={(p) => void handleOpenCreatedOutput(p)}
              onNotify={showNotice}
              onClose={() => setInspectorPanel('none')}
            />
          )}

          <NavRail
            inspectorPanel={inspectorPanel}
            currentPage={activeTab.currentPage}
            numPages={activeTab.numPages}
            zoomScale={activeTab.zoomScale}
            fitMode={activeTab.fitMode}
            ready={activeTab.status === 'ready'}
            commentCount={activeTab.annotations.length + activeTab.redactions.length}
            onToggleInspector={(panel) => setInspectorPanel((prev) => (prev === panel ? 'none' : panel))}
            onJumpToPage={(pageNum) => jumpToPage(activeTab.tabId, pageNum)}
            onRotateClockwise={() => handleRotate(activeTab.tabId)}
            onToggleFitMode={() =>
              handleSetFitMode(activeTab.tabId, activeTab.fitMode === 'fit-page' ? 'fit-width' : 'fit-page')
            }
            onZoomIn={() => handleZoomStep(activeTab.tabId, 'in')}
            onZoomOut={() => handleZoomStep(activeTab.tabId, 'out')}
          />
        </main>
      )}

      {/* Pro Feature Modals */}
      {activeModal === 'organize' && activeTab && activePdfDoc && (
        <OrganizeModal
          docId={activeTab.docId}
          docName={activeTab.name}
          password={activeTab.password}
          doc={activePdfDoc}
          pageDimensions={activeTab.pageDimensions}
          hasSignatures={activeTab.hasSignatures}
          onClose={() => setActiveModal(null)}
          onOpenOutput={(p) => {
            setActiveModal(null);
            void handleOpenCreatedOutput(p);
          }}
          onNotify={showNotice}
        />
      )}

      {activeModal &&
        activeModal !== 'organize' &&
        activeModal !== 'compare' &&
        activeModal !== 'about' &&
        activeModal !== 'stamp' &&
        activeModal !== 'preflight' &&
        activeModal !== 'forms' && (
          <ToolsModal
            mode={activeModal}
            docId={activeTab?.docId ?? null}
            docName={activeTab?.name ?? 'PDF'}
            password={activeTab?.password}
            ocrLanguages={ocrLanguages}
            redactions={activeTab?.redactions ?? []}
            onClearRedactions={() => {
              if (activeTab) {
                updateTab(activeTab.tabId, (prev) => ({ ...prev, redactions: [] }));
              }
            }}
            onOpenOutput={(p) => {
              setActiveModal(null);
              void handleOpenCreatedOutput(p);
            }}
            onClose={() => setActiveModal(null)}
            onNotify={showNotice}
          />
        )}

      {activeModal === 'compare' && activeTab && (
        <CompareModal
          tabs={tabs}
          defaultTabA={activeTab.tabId}
          getPdfDoc={(tid) => runtimeRef.current.get(tid)?.pdfDoc ?? null}
          onBrowseSecondPdf={() => {
            setActiveModal(null);
            void handleOpenPdfDialog();
          }}
          onClose={() => setActiveModal(null)}
        />
      )}

      {activeModal === 'stamp' && activeTab && (
        <StampModal
          docId={activeTab.docId}
          docName={activeTab.name}
          password={activeTab.password}
          hasSignatures={activeTab.hasSignatures}
          onOpenOutput={(p) => {
            setActiveModal(null);
            void handleOpenCreatedOutput(p);
          }}
          onClose={() => setActiveModal(null)}
          onNotify={showNotice}
        />
      )}

      {activeModal === 'preflight' && activeTab && (
        <PreflightModal
          docId={activeTab.docId}
          docName={activeTab.name}
          password={activeTab.password}
          onOpenOutput={(p) => {
            setActiveModal(null);
            void handleOpenCreatedOutput(p);
          }}
          onClose={() => setActiveModal(null)}
          onNotify={showNotice}
        />
      )}

      {activeModal === 'forms' && activeTab && (
        <FormBuilderModal
          docId={activeTab.docId}
          docName={activeTab.name}
          password={activeTab.password}
          currentPage={activeTab.currentPage}
          hasSignatures={activeTab.hasSignatures}
          existingWidgets={activeTab.formWidgets}
          draftFields={draftFormFields}
          deletedFieldNames={deletedFormFieldNames}
          pickedPlacement={pickedPlacement}
          onDraftFieldsChange={setDraftFormFields}
          onDeletedFieldNamesChange={setDeletedFormFieldNames}
          onStartDragPlace={(fieldType) => {
            setActiveModal(null);
            setPlacementMode({ kind: 'form-field', fieldType });
            showNotice(`Drag or click on a PDF page to place a ${fieldType} field.`);
          }}
          onClearPickedPlacement={() => setPickedPlacement(null)}
          onOpenOutput={(p) => {
            setActiveModal(null);
            void handleOpenCreatedOutput(p);
          }}
          onClose={() => setActiveModal(null)}
          onNotify={showNotice}
        />
      )}

      {activeModal === 'about' && (
        <AboutModal version={appVersion} onClose={() => setActiveModal(null)} />
      )}

      {dirtyCloseTarget && (
        <div className="modal-backdrop" role="presentation" onClick={() => setDirtyCloseTarget(null)}>
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2>Unsaved changes</h2>
            <p style={{ margin: 0, color: '#4a4a4a' }}>
              {dirtyCloseTarget === 'quit'
                ? 'One or more open documents have unsaved review or form changes. Discard changes and quit?'
                : 'This document has unsaved review or form changes. Discard them and close this tab?'}
            </p>
            <div className="status-actions">
              <button type="button" className="btn-secondary" onClick={() => setDirtyCloseTarget(null)}>
                Cancel
              </button>
              {dirtyCloseTarget !== 'quit' && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    const tid = dirtyCloseTarget;
                    setDirtyCloseTarget(null);
                    void handleSaveAs(tid);
                  }}
                >
                  Save Copy As…
                </button>
              )}
              <button
                type="button"
                className="btn-danger"
                onClick={() => {
                  const target = dirtyCloseTarget;
                  setDirtyCloseTarget(null);
                  if (target === 'quit') void window.folio.windowForceClose();
                  else performCloseTab(target);
                }}
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}

      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-card">Drop PDF to open in Folio</div>
        </div>
      )}

      {notice && (
        <div className="notice-toast" role="status" aria-live="polite">
          <span>{notice}</span>
          <button type="button" aria-label="Dismiss notice" onClick={() => setNotice(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {pendingExternalUrl && (
        <ExternalLinkModal
          url={pendingExternalUrl}
          onCancel={() => setPendingExternalUrl(null)}
          onConfirm={() => {
            const url = pendingExternalUrl;
            setPendingExternalUrl(null);
            void window.folio.openExternalUrl(url).then((res) => {
              if (!res.ok) showNotice(res.error || 'Unable to open link.');
            });
          }}
        />
      )}
    </div>
  );
}
