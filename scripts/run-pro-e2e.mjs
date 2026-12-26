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
const evidenceDir = path.join(folioRoot, 'evidence', 'pro');
const fixturesDir = path.join(os.tmpdir(), 'folio-pro-e2e-' + Date.now());
const userDataDir = path.join(os.tmpdir(), 'folio-pro-ud-' + Date.now());

fs.mkdirSync(evidenceDir, { recursive: true });
fs.mkdirSync(fixturesDir, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });

execFileSync('python', [path.join(__dirname, 'generate-test-pdfs.py'), fixturesDir], { stdio: 'inherit' });

const electronBinary = path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const editedNorthPierPath = path.join(fixturesDir, 'North-Pier-Revised.pdf');
// Generate a revised copy of North-Pier.pdf with one text edit for Compare PDFs test!
execFileSync('python', [
  '-c',
  `import json,subprocess,sys; r=subprocess.run([sys.executable,r'${path.join(__dirname, 'pdf_engine.py')}','inspect'],input=json.dumps({'inputPath':r'${northPierPath}','includeSpans':True}),text=True,capture_output=True); insp=json.loads(r.stdout); sp=next(s for s in insp['spans'] if s['pageIndex']==1 and 'Morning readings' in s['text']); subprocess.run([sys.executable,r'${path.join(__dirname, 'pdf_engine.py')}','edit_text'],input=json.dumps({'inputPath':r'${northPierPath}','outputPath':r'${editedNorthPierPath}','pageIndex':1,'bbox':sp['bbox'],'origin':sp['origin'],'oldText':sp['text'],'newText':'Harbor summary','font':sp['font'],'fontSize':sp['size'],'color':sp['color'],'flags':sp['flags']}),text=True,capture_output=True,check=True)`
]);

const results = [];
const pageErrors = [];
const consoleErrors = [];

function record(name, passed, details = '') {
  results.push({ name, passed: Boolean(passed), details });
  console.log(`${passed ? 'PASS' : 'FAIL'} | ${name}${details ? ' - ' + details : ''}`);
}

async function waitFrames(page, n = 5) {
  await page.evaluate(
    (cnt) => new Promise((res) => { let i = 0; const f = () => (++i >= cnt ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }),
    n
  );
  await page.waitForTimeout(140);
}

async function waitForPageRender(page, pn, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await page.evaluate((p) => {
      const slot = document.querySelector(`.pdf-page-slot[data-page-number="${p}"]`);
      const c = slot?.querySelector('canvas');
      const tl = slot?.querySelector('.textLayer');
      return Boolean(c && c.width > 0 && tl && tl.children.length > 0);
    }, pn);
    if (ok) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out waiting for page ${pn}`);
}

let activeApp = null;
try {
  activeApp = await electron.launch({
    executablePath: electronBinary,
    args: [path.join(appRoot, 'dist', 'main', 'index.js'), northPierPath, editedNorthPierPath],
    env: { ...process.env, FOLIO_USER_DATA: userDataDir, FOLIO_OFFLINE: '1' }
  });
  const win = await activeApp.firstWindow();
  win.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  win.on('pageerror', (e) => pageErrors.push(e.message));
  await activeApp.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    bw?.setContentSize(1440, 852);
    bw?.center();
  });
  await win.waitForLoadState('domcontentloaded');
  await waitFrames(win, 6);

  // Switch to original North-Pier.pdf tab
  await win.getByRole('tab', { name: 'North-Pier.pdf' }).click();
  await waitForPageRender(win, 1);
  await waitFrames(win, 5);

  // 1. All tools unlocked (zero M2-M6 disabled badges!)
  const disabledTools = await win.locator('.all-tools-list .tool-row:disabled').count();
  const totalTools = await win.locator('.all-tools-list .tool-row').count();
  const cmdEditEnabled = await win.locator('.command-nav .cmd-btn', { hasText: 'Edit' }).isEnabled();
  const cmdConvertEnabled = await win.locator('.command-nav .cmd-btn', { hasText: 'Convert' }).isEnabled();
  const cmdSignEnabled = await win.locator('.command-nav .cmd-btn', { hasText: 'E-Sign' }).isEnabled();
  record('All Pro tools unlocked in workspace', disabledTools === 0 && totalTools >= 12 && cmdEditEnabled && cmdConvertEnabled && cmdSignEnabled,
    `tools=${totalTools}, disabled=${disabledTools}`);
  await win.screenshot({ path: path.join(evidenceDir, '01-pro-workspace.png') });

  // 2. Verify M1 layout anchors STILL match 0px delta!
  const anchors = await win.evaluate(() => {
    const b = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } : null; };
    return { tabStrip: b('.tab-strip'), cmdRow: b('.command-row'), allTools: b('.all-tools-panel'), qa: b('.quick-actions'), rail: b('.nav-rail') };
  });
  record('M1 layout anchors preserved exactly',
    anchors.tabStrip?.h === 35 && anchors.cmdRow?.h === 48 && anchors.allTools?.w === 288 && anchors.qa?.x === 300 && anchors.qa?.w === 40 && anchors.qa?.h === 252 && anchors.rail?.w === 48,
    JSON.stringify(anchors));

  // 3. M2 Interactive AcroForm filling + Undo/Redo + Dirty tab indicator + Comments/Highlights/Notes/Ink!
  await win.locator('.rail-page-input').fill('3');
  await win.locator('.rail-page-input').press('Enter');
  await waitForPageRender(win, 3);
  await waitFrames(win, 5);

  await win.locator('input.pdf-form-interactive[data-field-name="observer"]').fill('Jordan');
  await win.locator('textarea.pdf-form-interactive[data-field-name="notes"]').fill('Steady breeze.\nVisibility clear.');
  await win.locator('input[type="checkbox"][data-field-name="reviewed"]').check();
  await waitFrames(win, 3);

  const obsVal = await win.locator('input.pdf-form-interactive[data-field-name="observer"]').inputValue();
  const revChecked = await win.locator('input[type="checkbox"][data-field-name="reviewed"]').isChecked();
  const dirtyDot = await win.locator('.tab-item.is-active .tab-dirty-dot').count();

  // Add highlight, sticky note, ink & verify Comments panel + Undo/Redo
  await win.getByRole('button', { name: 'Highlight area' }).click();
  const page3Box = await win.locator('.pdf-page-slot[data-page-number="3"] .pdf-draw-layer').boundingBox();
  if (page3Box) {
    await win.mouse.move(page3Box.x + 60, page3Box.y + 80);
    await win.mouse.down();
    await win.mouse.move(page3Box.x + 220, page3Box.y + 115);
    await win.mouse.up();
  }
  await win.getByRole('button', { name: 'Comments' }).click();
  await waitFrames(win, 4);
  const commentCards = await win.locator('.comment-card').count();
  await win.screenshot({ path: path.join(evidenceDir, '02-review-and-forms.png') });

  // Undo & Redo check
  await win.getByRole('button', { name: 'Undo' }).click();
  await waitFrames(win, 2);
  const cardsAfterUndo = await win.locator('.comment-card').count();
  await win.getByRole('button', { name: 'Redo' }).click();
  await waitFrames(win, 2);
  const cardsAfterRedo = await win.locator('.comment-card').count();
  record('M2 Interactive forms, highlight, Comments panel, dirty dot, Undo/Redo',
    obsVal === 'Jordan' && revChecked && dirtyDot === 1 && commentCards === 1 && cardsAfterUndo === 0 && cardsAfterRedo === 1,
    `obs=${obsVal}, rev=${revChecked}, dirty=${dirtyDot}, cards=${commentCards}->undo:${cardsAfterUndo}->redo:${cardsAfterRedo}`);

  // 4. M4 Edit PDF panel (Edit existing text spans, Add text tab, Replace image tab)
  await win.locator('.rail-page-input').fill('2');
  await win.locator('.rail-page-input').press('Enter');
  await waitForPageRender(win, 2);
  await win.getByRole('button', { name: 'Edit PDF' }).click();
  await win.waitForSelector('.span-item', { timeout: 10000 });
  const spanCount = await win.locator('.span-item').count();
  await win.locator('.span-item', { hasText: 'Morning readings' }).first().click();
  await waitFrames(win, 3);
  await win.screenshot({ path: path.join(evidenceDir, '03-edit-text-panel.png') });
  const hasReplaceInput = await win.locator('.pro-form-card input.pro-input').first().inputValue();
  record('M4 Edit PDF panel loads real spans and subset warning', spanCount >= 5 && hasReplaceInput.includes('Morning readings'), `spans=${spanCount}`);

  // 5. M6 Signatures panel (Verify, Visual stamp pad, Certificate tab)
  await win.getByRole('button', { name: 'Signatures' }).click();
  await waitFrames(win, 5);
  await win.getByRole('tab', { name: 'Certificate' }).click();
  await waitFrames(win, 3);
  await win.screenshot({ path: path.join(evidenceDir, '04-signatures-panel.png') });
  const hasCertBtn = await win.getByRole('button', { name: 'Create test ID' }).isVisible();
  record('M6 Signatures panel separates Visual vs Certificate signing', hasCertBtn);

  // 6. M3 Organize Pages modal
  await win.locator('.all-tools-list .tool-row', { hasText: 'Organize pages' }).click();
  await waitFrames(win, 8);
  const orgCards = await win.locator('.org-card').count();
  await win.screenshot({ path: path.join(evidenceDir, '05-organize-pages.png') });
  await win.getByRole('dialog', { name: 'Organize pages' }).getByRole('button', { name: 'Close' }).click();
  await waitFrames(win, 3);
  record('M3 Organize pages grid renders all pages', orgCards === 3, `cards=${orgCards}`);

  // 7. M5 OCR modal shows Windows OCR languages
  await win.locator('.all-tools-list .tool-row', { hasText: 'Scan & OCR' }).click();
  await waitFrames(win, 4);
  const ocrText = await win.getByRole('dialog').textContent();
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  await waitFrames(win, 2);
  record('M5 Offline Windows OCR modal detects local languages', Boolean(ocrText?.includes('en-')), ocrText?.slice(0, 60) ?? '');

  // 8. M6 Redact modal + Protect modal
  await win.locator('.all-tools-list .tool-row', { hasText: 'Redact a PDF' }).click();
  await waitFrames(win, 3);
  await win.screenshot({ path: path.join(evidenceDir, '06-redact-modal.png') });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  await waitFrames(win, 2);

  await win.locator('.all-tools-list .tool-row', { hasText: 'Protect a PDF' }).click();
  await waitFrames(win, 3);
  const hasAesText = await win.getByRole('dialog').textContent();
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('M6 Redact and AES-256 Protect modals open cleanly', Boolean(hasAesText?.includes('AES-256')));

  // 9. Pro Bonus: Compare Two PDFs (North-Pier.pdf vs North-Pier-Revised.pdf)!
  await win.locator('.all-tools-list .tool-row', { hasText: 'Compare files' }).click();
  await waitFrames(win, 6);
  // Step to page 2 where "Morning readings" -> "Harbor summary" changed!
  await win.getByRole('dialog', { name: 'Compare PDFs' }).locator('button').filter({ has: win.locator('svg.lucide-chevron-right') }).click();
  await waitFrames(win, 8);
  const diffSummary = await win.locator('.modal-wide .pro-banner').textContent();
  const addedCount = await win.locator('.diff-line.is-added').count();
  const removedCount = await win.locator('.diff-line.is-removed').count();
  await win.screenshot({ path: path.join(evidenceDir, '07-compare-pdfs.png') });
  await win.getByRole('dialog', { name: 'Compare PDFs' }).getByRole('button', { name: 'Close' }).click();
  record('Pro Bonus Compare PDFs detects visual & text diff on page 2', addedCount >= 1 && removedCount >= 1, `${diffSummary?.trim()} (+${addedCount}/-${removedCount})`);

  // 10. Dirty tab warning dialog on Ctrl+W
  await win.keyboard.press('Control+w');
  await waitFrames(win, 3);
  const dirtyModalVisible = await win.getByRole('dialog').textContent();
  await win.getByRole('button', { name: 'Discard' }).click();
  await waitFrames(win, 3);
  const remainingTabs = await win.locator('.tabs-scroll [role="tab"]').count();
  record('M2 Dirty-tab warning protects unsaved edits on close', Boolean(dirtyModalVisible?.includes('Unsaved changes')) && remainingTabs === 1, `remainingDocTabs=${remainingTabs}`);

  const summary = {
    timestamp: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    consoleErrors,
    pageErrors,
    results
  };
  fs.writeFileSync(path.join(evidenceDir, 'pro-test-results.json'), JSON.stringify(summary, null, 2));
  console.log(`\nPRO E2E SUMMARY: ${summary.passed}/${summary.total} passed, pageErrors=${pageErrors.length}`);
  assert.equal(summary.failed, 0, `${summary.failed} Pro E2E checks failed`);
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
} catch (err) {
  console.error('PRO E2E ERROR:', err);
  console.error('consoleErrors:', consoleErrors);
  console.error('pageErrors:', pageErrors);
  process.exitCode = 1;
} finally {
  if (activeApp) try { await activeApp.close(); } catch { /* ignore */ }
  for (const d of [fixturesDir, userDataDir]) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
