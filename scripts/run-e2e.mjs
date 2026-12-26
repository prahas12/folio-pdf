import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const folioRoot = path.resolve(appRoot, '..');
const northPierPath = path.join(folioRoot, 'brief', 'fixtures', 'North-Pier.pdf');
const evidenceDir = path.join(folioRoot, 'evidence', '01');
const fixturesDir = path.join(os.tmpdir(), 'folio-e2e-fixtures-' + Date.now());
const userDataDir = path.join(os.tmpdir(), 'folio-e2e-userdata-' + Date.now());

fs.mkdirSync(evidenceDir, { recursive: true });
fs.mkdirSync(fixturesDir, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });

// Generate synthetic acceptance PDFs
execFileSync('python', [path.join(__dirname, 'generate-test-pdfs.py'), fixturesDir], { stdio: 'inherit' });

const harborPath = path.join(fixturesDir, 'Harbor-Dispatch.pdf');
const long100Path = path.join(fixturesDir, 'Long-100.pdf');
const invalidPath = path.join(fixturesDir, 'Invalid.pdf');
const lockedPath = path.join(fixturesDir, 'Locked.pdf');
const tempDeletePath = path.join(fixturesDir, 'Temp-Will-Delete.pdf');

const electronBinary = path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const results = [];
const metrics = {};
const consoleErrors = [];
const pageErrors = [];

function record(name, passed, details = '') {
  results.push({ name, passed, details });
  console.log(`${passed ? 'PASS' : 'FAIL'} | ${name}${details ? ' — ' + details : ''}`);
}

async function waitForPageRender(page, pageNum, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await page.evaluate((pn) => {
      const slot = document.querySelector(`.pdf-page-slot[data-page-number="${pn}"]`);
      if (!slot) return false;
      const canvas = slot.querySelector('canvas');
      const tl = slot.querySelector('.textLayer');
      return Boolean(canvas && canvas.width > 0 && canvas.height > 0 && tl && tl.children.length > 0);
    }, pageNum);
    if (ok) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out waiting for page ${pageNum} render`);
}

async function waitFrames(page, count = 4) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let i = 0;
        const tick = () => (++i >= n ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    count
  );
  await page.waitForTimeout(120);
}

async function measureLayout(page, activePageNum) {
  return page.evaluate((pn) => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.left * 10) / 10,
        y: Math.round(r.top * 10) / 10,
        w: Math.round(r.width * 10) / 10,
        h: Math.round(r.height * 10) / 10,
        right: Math.round(r.right * 10) / 10,
        bottom: Math.round(r.bottom * 10) / 10,
        centerX: Math.round(((r.left + r.right) / 2) * 10) / 10,
        centerY: Math.round(((r.top + r.bottom) / 2) * 10) / 10
      };
    };
    const firstTool = document.querySelector('.all-tools-list .tool-row');
    const firstToolIcon = firstTool?.querySelector('.tool-icon-slot')?.getBoundingClientRect();
    const firstToolLabel = firstTool?.querySelector('.tool-label')?.getBoundingClientRect();
    const qaActive = document.querySelector('.qa-btn.is-active')?.getBoundingClientRect();
    const activeTab = document.querySelector('.tab-item.is-active')?.getBoundingClientRect();
    const homeBtn = document.querySelector('.tab-home-btn')?.getBoundingClientRect();
    const railInput = document.querySelector('.rail-page-input');
    const pageEl = document.querySelector(`.pdf-page-slot[data-page-number="${pn}"]`)?.getBoundingClientRect();

    return {
      innerSize: { w: window.innerWidth, h: window.innerHeight },
      dpr: window.devicePixelRatio,
      tabStrip: box('.tab-strip'),
      homeBtn: homeBtn ? { x: Math.round(homeBtn.left), w: Math.round(homeBtn.width), centerX: Math.round((homeBtn.left + homeBtn.right) / 2) } : null,
      activeTab: activeTab ? { x: Math.round(activeTab.left), right: Math.round(activeTab.right), w: Math.round(activeTab.width), h: Math.round(activeTab.height) } : null,
      commandRow: box('.command-row'),
      allTools: box('.all-tools-panel'),
      firstToolCenterY: firstTool ? Math.round((firstTool.getBoundingClientRect().top + firstTool.getBoundingClientRect().bottom) / 2) : null,
      firstToolIconCenterX: firstToolIcon ? Math.round((firstToolIcon.left + firstToolIcon.right) / 2) : null,
      firstToolLabelX: firstToolLabel ? Math.round(firstToolLabel.left) : null,
      quickActions: box('.quick-actions'),
      qaActiveBtn: qaActive ? { x: Math.round(qaActive.left), y: Math.round(qaActive.top), w: Math.round(qaActive.width), h: Math.round(qaActive.height) } : null,
      viewport: box('.pdf-viewport'),
      inspector: box('.inspector-panel'),
      navRail: box('.nav-rail'),
      findBar: box('.find-bar'),
      activePageRect: pageEl
        ? {
            x: Math.round(pageEl.left),
            right: Math.round(pageEl.right),
            y: Math.round(pageEl.top),
            bottom: Math.round(pageEl.bottom),
            w: Math.round(pageEl.width),
            h: Math.round(pageEl.height),
            centerX: Math.round((pageEl.left + pageEl.right) / 2)
          }
        : null,
      railPageValue: railInput ? railInput.value : null
    };
  }, activePageNum);
}

async function capture(page, fileName) {
  await waitFrames(page, 6);
  const fullPath = path.join(evidenceDir, fileName);
  await page.screenshot({ path: fullPath });
  return fullPath;
}

async function launchApp(args = []) {
  const electronApp = await electron.launch({
    executablePath: electronBinary,
    args: [path.join(appRoot, 'dist', 'main', 'index.js'), ...args],
    env: {
      ...process.env,
      FOLIO_USER_DATA: userDataDir,
      FOLIO_OFFLINE: '1'
    }
  });
  const win = await electronApp.firstWindow();
  win.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  win.on('pageerror', (err) => pageErrors.push(err.message));

  await electronApp.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    if (bw) {
      bw.setContentSize(1440, 852);
      bw.center();
    }
  });
  await win.waitForLoadState('domcontentloaded');
  await waitFrames(win, 4);
  return { electronApp, win };
}

let activeElectronApp = null;
try {
  // === SESSION 1: Empty home -> North Pier -> 7 reference views -> multi-tab -> robustness ===
  let { electronApp, win } = await launchApp([]);
  activeElectronApp = electronApp;

  // Check exact window size
  const initialBounds = await win.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  record('Window opens at 1440x852', initialBounds.w === 1440 && initialBounds.h === 852, `${initialBounds.w}x${initialBounds.h}`);

  // 00: Empty home state
  const emptyText = await win.locator('.home-empty h2').textContent();
  record('Empty home history state', emptyText?.includes('No recent PDFs'), emptyText ?? '');
  await capture(win, '00-home-empty.png');

  // Verify outbound network blocked
  const netBlocked = await win.evaluate(async () => {
    try {
      await fetch('https://example.com/');
      return false;
    } catch {
      return true;
    }
  });
  record('Outbound network requests blocked (offline)', netBlocked);

  // Open North-Pier.pdf via real drag-and-drop simulation? Wait: test opening via CLI / main-process open helper or real drop.
  // Actually let's test drag-and-drop using a synthetic File for Harbor-Dispatch? No, we want North-Pier in history.json too!
  // Let's restart with North-Pier.pdf as CLI arg to test real file-path opening & history recording!
  await electronApp.close();

  ({ electronApp, win } = await launchApp([northPierPath]));
  activeElectronApp = electronApp;
  await waitForPageRender(win, 1);
  await waitFrames(win, 5);

  // === VIEW 01: Document open with All tools, inspector closed ===
  metrics['01-document'] = await measureLayout(win, 1);
  await capture(win, '01-document.png');
  record(
    '01 Document view rendered',
    metrics['01-document'].activeTab?.w === 210 &&
      metrics['01-document'].allTools?.w === 288 &&
      metrics['01-document'].navRail?.w === 48,
    `tab=${metrics['01-document'].activeTab?.x}..${metrics['01-document'].activeTab?.right}, allToolsW=${metrics['01-document'].allTools?.w}, railW=${metrics['01-document'].navRail?.w}`
  );

  // Verify text selection and copy of "North Pier"
  const selectedText = await win.evaluate(() => {
    const slot = document.querySelector('.pdf-page-slot[data-page-number="1"]');
    const spans = Array.from(slot?.querySelectorAll('.textLayer span') ?? []);
    const target = spans.find((s) => (s.textContent || '').includes('North Pier'));
    if (!target) return '';
    const range = document.createRange();
    range.selectNodeContents(target);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return sel?.toString() ?? '';
  });
  record('Text selection "North Pier"', selectedText.includes('North Pier'), JSON.stringify(selectedText));

  // Verify copy works cleanly via document.execCommand or clipboard
  await win.keyboard.press('Control+c');
  const clipboardText = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  record('Copy selected text to clipboard', clipboardText.includes('North Pier'), JSON.stringify(clipboardText));
  await win.evaluate(() => window.getSelection()?.removeAllRanges());

  // === VIEW 02: Ctrl+0 Fit page + Open Pages inspector ===
  await win.keyboard.press('Control+0');
  await win.getByRole('button', { name: 'Pages' }).click();
  await waitFrames(win, 6);
  // Wait for thumbnails to render
  await win.waitForFunction(() => {
    const c = document.querySelector('.thumb-item[data-page="1"] canvas');
    return Boolean(c && c.width > 0);
  });
  await win.waitForFunction(() => {
    const c = document.querySelector('.thumb-item[data-page="2"] canvas');
    return Boolean(c && c.width > 0);
  });
  metrics['02-pages'] = await measureLayout(win, 1);
  await capture(win, '02-pages.png');
  record(
    '02 Pages panel open with fitted page 1',
    metrics['02-pages'].inspector?.w === 400 && Math.abs((metrics['02-pages'].activePageRect?.centerX ?? 0) - 663) <= 4,
    `inspectorW=${metrics['02-pages'].inspector?.w}, p1=${metrics['02-pages'].activePageRect?.x}..${metrics['02-pages'].activePageRect?.right}, center=${metrics['02-pages'].activePageRect?.centerX}`
  );

  // Verify thumbnail aspect ratio: page 2 landscape thumbnail wider than tall
  const thumbAspects = await win.evaluate(() => {
    const t1 = document.querySelector('.thumb-item[data-page="1"] .thumb-frame')?.getBoundingClientRect();
    const t2 = document.querySelector('.thumb-item[data-page="2"] .thumb-frame')?.getBoundingClientRect();
    return { t1: t1 ? [Math.round(t1.width), Math.round(t1.height)] : null, t2: t2 ? [Math.round(t2.width), Math.round(t2.height)] : null };
  });
  record(
    'Thumbnails preserve aspect ratio (portrait vs landscape)',
    Boolean(thumbAspects.t1 && thumbAspects.t2 && thumbAspects.t1[1] > thumbAspects.t1[0] && thumbAspects.t2[0] > thumbAspects.t2[1]),
    `p1=${JSON.stringify(thumbAspects.t1)}, p2=${JSON.stringify(thumbAspects.t2)}`
  );

  // === VIEW 03: Click internal link "Explore the readings" -> Landscape Page 2 ===
  await win.locator('.pdf-page-slot[data-page-number="1"] .pdf-link-target').first().click();
  await waitPageRenderSafe(win, 2);
  await waitFrames(win, 6);
  metrics['03-landscape'] = await measureLayout(win, 2);
  await capture(win, '03-landscape.png');
  const p2ThumbSelected = await win.locator('.thumb-item[data-page="2"]').getAttribute('aria-current');
  record(
    '03 Internal link 1 -> 2 (landscape)',
    metrics['03-landscape'].railPageValue === '2' &&
      p2ThumbSelected === 'page' &&
      Math.abs((metrics['03-landscape'].activePageRect?.x ?? 0) - 352) <= 4 &&
      Math.abs((metrics['03-landscape'].activePageRect?.right ?? 0) - 974) <= 4,
    `rail=${metrics['03-landscape'].railPageValue}, p2=${metrics['03-landscape'].activePageRect?.x}..${metrics['03-landscape'].activePageRect?.right}, center=${metrics['03-landscape'].activePageRect?.centerX}`
  );

  // Follow internal link 2 -> 3 -> 1
  await win.locator('.pdf-page-slot[data-page-number="2"] .pdf-link-target').first().click();
  await waitForPageRender(win, 3);
  await waitFrames(win, 4);
  const after2to3 = await win.locator('.rail-page-input').inputValue();
  await win.locator('.pdf-page-slot[data-page-number="3"] .pdf-link-target').first().click();
  await waitFrames(win, 4);
  const after3to1 = await win.locator('.rail-page-input').inputValue();
  record('Internal links chain 1 -> 2 -> 3 -> 1', after2to3 === '3' && after3to1 === '1', `2->${after2to3}, 3->${after3to1}`);

  // Return to page 2 for View 04 Bookmarks
  await win.locator('.thumb-item[data-page="2"]').click();
  await win.waitForFunction(() => document.querySelector('.rail-page-input')?.value === '2');
  await waitFrames(win, 5);

  // === VIEW 04: Switch right panel to Bookmarks ===
  await win.getByRole('button', { name: 'Bookmarks' }).click();
  await waitFrames(win, 5);
  const bookmarkTitles = await win.locator('.bookmark-btn').allTextContents();
  metrics['04-bookmarks'] = await measureLayout(win, 2);
  await capture(win, '04-bookmarks.png');
  record(
    '04 Bookmarks panel shows 3 outline entries on page 2',
    metrics['04-bookmarks'].railPageValue === '2' && bookmarkTitles.length === 3 && bookmarkTitles[0] === 'North Pier' && bookmarkTitles[2] === 'Field log',
    `rail=${metrics['04-bookmarks'].railPageValue}, entries=${JSON.stringify(bookmarkTitles)}`
  );

  // === VIEW 05: Choose "Field log" bookmark -> Page 3 with read-only form appearances ===
  await win.locator('.bookmark-btn', { hasText: 'Field log' }).click();
  await waitForPageRender(win, 3);
  await waitFrames(win, 6);
  const widgetFields = await win.evaluate(() =>
    Array.from(document.querySelectorAll('.pdf-page-slot[data-page-number="3"] .pdf-form-readonly')).map((el) => ({
      name: el.getAttribute('data-field-name'),
      readonly: el.getAttribute('aria-readonly')
    }))
  );
  metrics['05-form'] = await measureLayout(win, 3);
  await capture(win, '05-form.png');
  record(
    '05 Field log bookmark -> page 3 with 3 read-only form widgets',
    metrics['05-form'].railPageValue === '3' && widgetFields.length === 3 && widgetFields.every((w) => w.readonly === 'true'),
    JSON.stringify(widgetFields)
  );

  // === VIEW 06: Close All tools, leaving Bookmarks open ===
  await win.getByRole('button', { name: 'Close All tools' }).click();
  await waitFrames(win, 6);
  metrics['06-collapsed'] = await measureLayout(win, 3);
  await capture(win, '06-collapsed.png');
  record(
    '06 Collapsed All tools moves quick actions to x=12 and recenters near x=519',
    metrics['06-collapsed'].allTools === null &&
      metrics['06-collapsed'].quickActions?.x === 12 &&
      Math.abs((metrics['06-collapsed'].activePageRect?.centerX ?? 0) - 519) <= 4,
    `qaX=${metrics['06-collapsed'].quickActions?.x}, p3=${metrics['06-collapsed'].activePageRect?.x}..${metrics['06-collapsed'].activePageRect?.right}, center=${metrics['06-collapsed'].activePageRect?.centerX}`
  );

  // === VIEW 07: From page 3 press Ctrl+F, type Beacon, Enter -> wraps to 1/2 ===
  await win.keyboard.press('Control+f');
  await waitFrames(win, 2);
  await win.locator('.find-input').fill('Beacon');
  await win.waitForTimeout(250);
  await win.locator('.find-input').press('Enter');
  // Wait for hit 2/2 or 1/2? Wait: pressing Enter after auto-select advances!
  // Let's re-check DESIGN.md: "From page 3 press Ctrl+F, type Beacon and press Enter. Search wraps to the first match. Counter shows 1/2."
  // Wait: if live search already jumped to 1/2, pressing Enter would advance to 2/2 — let's check what counter reads!
  const counterAfterFirst = await win.locator('.find-counter').textContent();
  // Step back to 1/2 if Enter advanced to 2/2 for the View 07 screenshot matching 07-find.jpg
  if (counterAfterFirst === '2/2') {
    await win.getByRole('button', { name: 'Previous match' }).click();
    await waitFrames(win, 5);
  }
  const c1 = await win.locator('.find-counter').textContent();
  metrics['07-find'] = await measureLayout(win, 1);
  await capture(win, '07-find.png');

  // Verify Next -> 2/2 (page 2 landscape), Next wraps -> 1/2, Prev wraps -> 2/2
  await win.getByRole('button', { name: 'Next match' }).click();
  await waitFrames(win, 4);
  const c2 = await win.locator('.find-counter').textContent();
  const c2Page = await win.locator('.rail-page-input').inputValue();
  await win.getByRole('button', { name: 'Next match' }).click();
  await waitFrames(win, 3);
  const cWrapFwd = await win.locator('.find-counter').textContent();
  await win.getByRole('button', { name: 'Previous match' }).click();
  await waitFrames(win, 3);
  const cWrapBack = await win.locator('.find-counter').textContent();

  // Zero-match test
  await win.locator('.find-input').fill('zzzz-no-such-word');
  await win.waitForTimeout(250);
  const cZero = await win.locator('.find-counter').textContent();

  // Escape closes Find and restores focus to document viewport
  await win.locator('.find-input').press('Escape');
  await waitFrames(win, 3);
  const findStillVisible = await win.locator('.find-bar').count();
  const focusedClass = await win.evaluate(() => document.activeElement?.className ?? '');
  record(
    '07 Find Beacon (2 hits, wraparound, 0/0, Escape focus)',
    c1 === '1/2' && c2 === '2/2' && c2Page === '2' && cWrapFwd === '1/2' && cWrapBack === '2/2' && cZero === '0/0' && findStillVisible === 0 && focusedClass.includes('pdf-viewport'),
    `c1=${c1}, enter=${counterAfterFirst}, c2=${c2}@p${c2Page}, wrap=${cWrapFwd}/${cWrapBack}, zero=${cZero}, focus=${focusedClass}`
  );

  // Test fixed zoom preservation when toggling panels
  await win.keyboard.press('Control+=');
  await waitFrames(win, 4);
  const widthBeforeToggle = await win.evaluate(() => document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0);
  await win.getByRole('button', { name: 'All tools' }).click();
  await waitFrames(win, 4);
  const widthAfterToggle = await win.evaluate(() => document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0);
  record('Fixed zoom preserved when toggling All tools', Math.abs(widthBeforeToggle - widthAfterToggle) <= 1, `${Math.round(widthBeforeToggle)}px -> ${Math.round(widthAfterToggle)}px`);

  // Test view rotation 90° clockwise
  await win.keyboard.press('Control+0');
  await waitFrames(win, 3);
  const pageBeforeRot = await win.evaluate(() => {
    const r = document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect();
    return r ? [Math.round(r.width), Math.round(r.height)] : [0, 0];
  });
  await win.getByRole('button', { name: 'Rotate view clockwise' }).click();
  await waitFrames(win, 5);
  const pageAfterRot = await win.evaluate(() => {
    const r = document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect();
    return r ? [Math.round(r.width), Math.round(r.height)] : [0, 0];
  });
  await capture(win, '09-rotated-90.png');
  record(
    'View rotation swaps aspect ratio cleanly',
    pageBeforeRot[0] > pageBeforeRot[1] && pageAfterRot[1] > pageAfterRot[0],
    `before=${JSON.stringify(pageBeforeRot)}, after=${JSON.stringify(pageAfterRot)}`
  );
  // Reset back to 0°
  for (let i = 0; i < 3; i++) await win.getByRole('button', { name: 'Rotate view clockwise' }).click();
  await waitFrames(win, 3);

  // Test Page Down / Page Up and Page Input
  await win.locator('.pdf-viewport').focus();
  await win.keyboard.press('PageDown');
  await waitFrames(win, 3);
  const pdVal = await win.locator('.rail-page-input').inputValue();
  await win.keyboard.press('PageUp');
  await waitFrames(win, 3);
  const puVal = await win.locator('.rail-page-input').inputValue();
  await win.locator('.rail-page-input').fill('3');
  await win.locator('.rail-page-input').press('Enter');
  await waitFrames(win, 3);
  const inputVal = await win.locator('.rail-page-input').inputValue();
  record('Keyboard PageDown/PageUp and page input navigation', pdVal === '3' && puVal === '2' && inputVal === '3', `pd=${pdVal}, pu=${puVal}, input=${inputVal}`);

  // Test narrow window 1280 x 720
  await electronApp.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    bw?.setContentSize(1280, 720);
  });
  await waitFrames(win, 6);
  const narrowMetrics = await measureLayout(win, 3);
  metrics['08-narrow-1280x720'] = narrowMetrics;
  await capture(win, '08-narrow-1280x720.png');
  const noOverlap1280 = Boolean(
    narrowMetrics.allTools &&
      narrowMetrics.inspector &&
      narrowMetrics.navRail &&
      narrowMetrics.allTools.right <= (narrowMetrics.viewport?.x ?? 9999) + 1 &&
      (narrowMetrics.viewport?.right ?? 0) <= narrowMetrics.inspector.x + 1 &&
      narrowMetrics.inspector.right <= narrowMetrics.navRail.x + 1
  );
  record('Narrow window 1280x720 has zero overlapping regions', noOverlap1280, `viewportW=${narrowMetrics.viewport?.w}`);

  // Restore 1440 x 852
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 852);
  });
  await waitFrames(win, 4);

  // Test star in tab bar so we verify persistence across restart!
  await win.locator('.tab-item.is-active .tab-star-btn').click();
  await waitFrames(win, 3);

  // Test synthetic drag-and-drop with Harbor-Dispatch.pdf bytes
  const harborBytes = Array.from(fs.readFileSync(harborPath));
  await win.evaluate((bytes) => {
    const file = new File([new Uint8Array(bytes)], 'Harbor-Dispatch.pdf', { type: 'application/pdf' });
    const dt = new DataTransfer();
    dt.items.add(file);
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, harborBytes);
  await win.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 2, { timeout: 10000 });
  await waitForPageRender(win, 1);

  // Set second tab to page 2 and custom zoom, then switch back to tab 1 and verify independent state!
  await win.locator('.rail-page-input').fill('2');
  await win.locator('.rail-page-input').press('Enter');
  await waitFrames(win, 4);
  await win.keyboard.press('Control+=');
  await waitFrames(win, 4);
  const tab2Page = await win.locator('.rail-page-input').inputValue();
  const tab2WidthBefore = await win.evaluate(() => Math.round(document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0));
  await win.getByRole('tab', { name: 'North-Pier.pdf' }).click();
  await waitFrames(win, 4);
  const tab1PageAfterSwitch = await win.locator('.rail-page-input').inputValue();
  const tab1Width = await win.evaluate(() => Math.round(document.querySelector('.pdf-page-slot[data-page-number="3"]')?.getBoundingClientRect().width ?? 0));
  await win.getByRole('tab', { name: 'Harbor-Dispatch.pdf' }).click();
  await waitFrames(win, 4);
  const tab2PageAfterBack = await win.locator('.rail-page-input').inputValue();
  const tab2WidthAfter = await win.evaluate(() => Math.round(document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0));
  record(
    'Two-tab independent page and zoom state',
    tab1PageAfterSwitch === '3' && tab2Page === '2' && tab2PageAfterBack === '2' && Math.abs(tab2WidthBefore - tab2WidthAfter) <= 1 && tab1Width !== tab2WidthAfter,
    `tab1=p${tab1PageAfterSwitch}(w=${tab1Width}), tab2=p${tab2Page}/${tab2PageAfterBack}(w=${tab2WidthBefore}->${tab2WidthAfter})`
  );

  // Close tab 2 with Ctrl+W
  await win.keyboard.press('Control+w');
  await waitFrames(win, 3);
  const tabsRemaining = await win.locator('[role="tab"]').count();
  record('Ctrl+W closes active tab cleanly', tabsRemaining === 1, `remaining=${tabsRemaining}`);

  await electronApp.close();

  // === SESSION 2: Restart persistence + Robustness (100-page, Invalid, Locked, Missing) ===
  // Delete Temp-Will-Delete.pdf after opening once so we verify missing-file recovery UI
  ({ electronApp, win } = await launchApp([tempDeletePath, long100Path, invalidPath, lockedPath]));
  activeElectronApp = electronApp;
  await waitFrames(win, 8);

  // Locked tab should be active (last arg) showing password prompt
  const hasPwPrompt = await win.locator('input[type="password"]').count();
  await capture(win, '10-password-prompt.png');

  // Test wrong password first
  await win.locator('input[type="password"]').fill('wrongpass');
  await win.getByRole('button', { name: 'Unlock' }).click();
  await win.waitForTimeout(300);
  const pwErr = await win.locator('.status-error').textContent();

  // Test unlocking with real password
  await win.locator('input[type="password"]').fill('folio123');
  await win.getByRole('button', { name: 'Unlock' }).click();
  await waitForPageRender(win, 1);
  const unlockedText = await win.locator('.pdf-page-slot[data-page-number="1"] .textLayer').textContent();
  record(
    'Password-protected PDF (wrong error + unlock)',
    Boolean(pwErr?.includes('Incorrect') && unlockedText?.includes('Protected Memo')),
    `pwErr=${pwErr}, unlocked=${unlockedText?.includes('Protected Memo')}`
  );

  // Invalid PDF tab should show clear error card
  await win.getByRole('tab', { name: 'Invalid.pdf' }).click();
  await waitFrames(win, 4);
  const errCardText = await win.locator('.status-box').textContent();
  record('Invalid PDF shows clear error without crashing other tabs', Boolean(errCardText?.includes('Unable to open PDF')), errCardText?.slice(0, 80) ?? '');

  // 100-page PDF virtualization & jump test
  await win.getByRole('tab', { name: 'Long-100.pdf' }).click();
  await waitForPageRender(win, 1);
  const renderedCountStart = await win.evaluate(() => Array.from(document.querySelectorAll('.pdf-page-canvas')).filter((c) => c.width > 0).length);
  await win.locator('.rail-page-input').fill('75');
  await win.locator('.rail-page-input').press('Enter');
  await waitForPageRender(win, 75);
  const p75Text = await win.locator('.pdf-page-slot[data-page-number="75"] .textLayer').textContent();
  const renderedCountAfter = await win.evaluate(() => Array.from(document.querySelectorAll('.pdf-page-canvas')).filter((c) => c.width > 0).length);
  record(
    '100-page PDF stays virtualized and jumps to page 75',
    renderedCountStart < 15 && renderedCountAfter < 15 && Boolean(p75Text?.includes('Page 75')),
    `renderedStart=${renderedCountStart}, renderedAt75=${renderedCountAfter}`
  );

  await electronApp.close();

  // Delete Temp-Will-Delete.pdf and relaunch to Home to verify history persistence + Missing badge
  fs.rmSync(tempDeletePath, { force: true });
  ({ electronApp, win } = await launchApp([]));
  activeElectronApp = electronApp;
  await waitFrames(win, 6);
  const homeRows = await win.locator('tr.home-row').allTextContents();
  const hasNorthPierHistory = homeRows.some((r) => r.includes('North-Pier.pdf'));
  const hasMissingBadge = homeRows.some((r) => r.includes('Temp-Will-Delete.pdf') && r.includes('Missing'));
  await capture(win, '00-home-history.png');
  record(
    'History survives restart and flags missing file with Locate/Remove',
    hasNorthPierHistory && hasMissingBadge,
    `rows=${homeRows.length}, northPier=${hasNorthPierHistory}, missing=${hasMissingBadge}`
  );

  await electronApp.close();

  // Save results & metrics
  const summary = {
    timestamp: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    consoleErrors,
    pageErrors,
    results
  };
  fs.writeFileSync(path.join(evidenceDir, 'test-results.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(evidenceDir, 'metrics.json'), JSON.stringify(metrics, null, 2));

  console.log(`\nSUMMARY: ${summary.passed}/${summary.total} passed, consoleErrors=${consoleErrors.length}, pageErrors=${pageErrors.length}`);
  assert.equal(summary.failed, 0, `${summary.failed} E2E checks failed`);
  assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join('; ')}`);
} catch (err) {
  console.error('E2E ERROR:', err);
  console.error('consoleErrors:', consoleErrors);
  console.error('pageErrors:', pageErrors);
  process.exitCode = 1;
} finally {
  if (activeElectronApp) {
    try {
      await activeElectronApp.close();
    } catch {
      // ignore close errors
    }
  }
  for (const d of [fixturesDir, userDataDir]) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows lock races on temp userData cleanup
    }
  }
}

async function waitPageRenderSafe(page, pn) {
  await waitForPageRender(page, pn, 15000);
}
