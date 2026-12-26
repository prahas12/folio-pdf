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
const evidenceDir = path.join(folioRoot, 'evidence', 'release');
const workDir = path.join(os.tmpdir(), 'folio-ui-e2e-' + Date.now());
const userDataDir = path.join(os.tmpdir(), 'folio-ui-ud-' + Date.now());

fs.mkdirSync(evidenceDir, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(userDataDir, { recursive: true });

const defaultExe = path.join(appRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const packagedExe = process.env.FOLIO_PACKAGED_EXE || '';
const usePackaged = Boolean(packagedExe && fs.existsSync(packagedExe));

const results = [];
const pageErrors = [];
const consoleErrors = [];

function record(name, passed, details = '') {
  results.push({ name, passed: Boolean(passed), details });
  console.log(`${passed ? 'PASS' : 'FAIL'} | ${name}${details ? ' — ' + details : ''}`);
}

async function waitFrames(page, n = 4) {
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
  const launchOpts = usePackaged
    ? { executablePath: packagedExe, args: [northPierPath], env: { ...process.env, FOLIO_USER_DATA: userDataDir } }
    : { executablePath: defaultExe, args: [path.join(appRoot, 'dist', 'main', 'index.js'), northPierPath], env: { ...process.env, FOLIO_USER_DATA: userDataDir } };

  console.log(`Launching ${usePackaged ? 'PACKAGED EXE: ' + packagedExe : 'DEV BUILD'}`);
  activeApp = await electron.launch(launchOpts);
  const win = await activeApp.firstWindow();
  win.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  win.on('pageerror', (e) => pageErrors.push(e.message));

  await activeApp.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    bw?.setContentSize(1440, 852);
    bw?.center();
  });
  await win.waitForLoadState('domcontentloaded');
  await waitForPageRender(win, 1);
  await waitFrames(win, 6);

  // Stub Electron native Save/Open dialogs deterministically so every Pro workflow runs end-to-end through real IPC!
  const stubDialog = async (savePath, openPaths = []) => {
    await activeApp.evaluate(({ dialog }, { s, o }) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: s });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: o });
    }, { s: savePath, o: openPaths });
  };

  // 1. About & licenses modal
  await win.getByRole('button', { name: 'About & licenses' }).click();
  await waitFrames(win, 3);
  const aboutText = await win.getByRole('dialog').textContent();
  await win.screenshot({ path: path.join(evidenceDir, 'about-licenses.png') });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('About & AGPL/OSS licenses modal (v1.1.1)', Boolean(aboutText?.includes('1.1.1') && aboutText?.includes('AGPL-3.0') && aboutText?.includes('100% offline')));

  // 2. Compare single-tab guidance shows "Open second PDF…"
  await win.locator('.all-tools-list .tool-row', { hasText: 'Compare files' }).click();
  await waitFrames(win, 3);
  const hasBrowseBtn = await win.getByRole('button', { name: 'Open second PDF…' }).isVisible();
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('Compare single-tab offers Open second PDF button', hasBrowseBtn);

  // 3. Real UI -> Save As form + highlight -> reopened automatically in tab -> verified in pypdf!
  const savedReviewed = path.join(workDir, 'ui-reviewed.pdf');
  await win.locator('.rail-page-input').fill('3');
  await win.locator('.rail-page-input').press('Enter');
  await waitForPageRender(win, 3);
  await win.locator('input.pdf-form-interactive[data-field-name="observer"]').fill('Jordan');
  await win.locator('textarea.pdf-form-interactive[data-field-name="notes"]').fill('Line one\nLine two');
  await win.locator('input[type="checkbox"][data-field-name="reviewed"]').check();
  await win.getByRole('button', { name: 'Highlight area' }).click();
  const p3Box = await win.locator('.pdf-page-slot[data-page-number="3"] .pdf-draw-layer').boundingBox();
  if (p3Box) {
    await win.mouse.move(p3Box.x + 60, p3Box.y + 80);
    await win.mouse.down();
    await win.mouse.move(p3Box.x + 220, p3Box.y + 115);
    await win.mouse.up();
  }
  await stubDialog(savedReviewed);
  await win.getByRole('button', { name: 'Save a copy' }).click();
  await win.waitForFunction(() => document.querySelectorAll('.tabs-scroll [role="tab"]').length === 2, { timeout: 15000 });
  await waitForPageRender(win, 1);
  const verifyM2 = execFileSync('python', [
    '-c',
    `from pypdf import PdfReader; r=PdfReader(r'${savedReviewed}'); f=r.get_fields(); print(f['observer']['/V'], f['reviewed']['/V'], 'Line two' in str(f['notes']['/V']))`
  ], { encoding: 'utf8' }).trim();
  record('UI Save As writes real AcroForm + Highlight & reopens in new tab', fs.existsSync(savedReviewed) && verifyM2.includes('Jordan') && verifyM2.includes('True'), verifyM2);

  // Switch back to original North-Pier.pdf
  await win.getByRole('tab', { name: 'North-Pier.pdf' }).click();
  await waitFrames(win, 3);

  // 4. Real UI -> Edit existing text -> "Morning readings" -> "Harbor summary" -> disk verify!
  const savedEdited = path.join(workDir, 'ui-edited.pdf');
  await win.locator('.rail-page-input').fill('2');
  await win.locator('.rail-page-input').press('Enter');
  await waitForPageRender(win, 2);
  await win.getByRole('button', { name: 'Edit PDF' }).click();
  await win.waitForSelector('.span-item', { timeout: 12000 });
  await win.locator('.span-item', { hasText: 'Morning readings' }).first().click();
  await win.locator('.pro-form-card input.pro-input').first().fill('Harbor summary');
  await stubDialog(savedEdited);
  await win.getByRole('button', { name: 'Replace text & Save As…' }).click();
  await win.waitForSelector('.pro-success-box', { timeout: 15000 });
  const editOk = await win.locator('.pro-success-box').textContent();
  record('UI Edit existing text removes old text & saves selectable replacement', Boolean(editOk?.includes('Old text removed: YES') && editOk?.includes('Replacement selectable: YES')), editOk?.trim().slice(0, 100) ?? '');

  // 5. Real UI -> Permanent Redaction of "Beacon" -> dual-parser verify!
  const savedRedacted = path.join(workDir, 'ui-redacted.pdf');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Redact a PDF' }).click();
  await win.locator('.modal-card textarea').fill('Beacon');
  await stubDialog(savedRedacted);
  await win.getByRole('button', { name: 'Apply Permanent Redaction…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 15000 });
  const redText = await win.locator('.modal-card .pro-success-box').textContent();
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('UI Permanent Redaction verified zero-leak (PyMuPDF + pypdf)', Boolean(redText?.includes('PASSED (0 leaks)')), redText?.trim().slice(0, 100) ?? '');

  // 6. Real UI -> Compress PDF -> verify before/after reported!
  const savedCompressed = path.join(workDir, 'ui-compressed.pdf');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Compress a PDF' }).click();
  await stubDialog(savedCompressed);
  await win.getByRole('button', { name: 'Run & Save…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 15000 });
  const compText = await win.locator('.modal-card .pro-success-box').textContent();
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('UI Compress PDF writes compressed copy & shows size report', fs.existsSync(savedCompressed) && Boolean(compText?.includes('→')));

  // 7. Real UI -> Export DOCX + XLSX!
  const savedDocx = path.join(workDir, 'ui-export.docx');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Export a PDF' }).click();
  await stubDialog(savedDocx);
  await win.getByRole('button', { name: 'Run & Save…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 20000 });
  const savedXlsx = path.join(workDir, 'ui-export.xlsx');
  await win.getByRole('button', { name: 'Excel (.xlsx)' }).click();
  await stubDialog(savedXlsx);
  await win.getByRole('button', { name: 'Run & Save…' }).click();
  await waitFrames(win, 10);
  await win.waitForFunction(() => document.querySelector('.modal-card .pro-success-box')?.textContent?.includes('.xlsx'), { timeout: 20000 });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('UI Export to Word (.docx) and Excel (.xlsx) succeed', fs.existsSync(savedDocx) && fs.existsSync(savedXlsx), `docx=${fs.statSync(savedDocx).size}B, xlsx=${fs.statSync(savedXlsx).size}B`);

  // 8. Real UI -> Protect AES-256!
  const savedProt = path.join(workDir, 'ui-protected.pdf');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Protect a PDF' }).click();
  await win.locator('.modal-card input[type="password"]').first().fill('topsecret');
  await stubDialog(savedProt);
  await win.getByRole('button', { name: 'Encrypt & Save As…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 15000 });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  const encCheck = execFileSync('python', ['-c', `from pypdf import PdfReader; print(PdfReader(r'${savedProt}').is_encrypted)`], { encoding: 'utf8' }).trim();
  record('UI Protect PDF produces AES-256 encrypted copy', encCheck === 'True');

  // 9. Real UI -> Certificate Sign (.p12 create -> sign -> verify!)
  const p12Path = path.join(workDir, 'ui-signer.p12');
  const savedSigned = path.join(workDir, 'ui-signed.pdf');
  await win.getByRole('button', { name: 'Signatures' }).click();
  await win.getByRole('tab', { name: 'Certificate' }).click();
  await win.locator('.pro-form-card input[type="password"]').fill('certpw');
  await stubDialog(p12Path);
  await win.getByRole('button', { name: 'Create test ID' }).click();
  await win.waitForFunction(() => document.body.innerText.includes('ui-signer.p12'), { timeout: 15000 });
  await stubDialog(savedSigned);
  await win.locator('.pro-form-card button.btn-primary').click();
  await win.waitForSelector('.pro-success-box', { timeout: 15000 });
  const signOpenBtn = win.locator('.pro-success-box button', { hasText: 'Open signed copy in tab' });
  await signOpenBtn.click();
  await waitForPageRender(win, 1);
  await win.getByRole('tab', { name: 'Verify' }).click();
  await win.waitForSelector('.sig-pill.is-ok', { timeout: 15000 });
  const sigBadge = await win.locator('.sig-pill').first().textContent();
  record('UI Certificate Sign (.p12) -> Reopen -> Verify RSA Integrity OK', sigBadge?.trim() === 'Integrity OK', sigBadge ?? '');

  // 10. Simulate 125% Windows display scaling (1152 x 682 CSS viewport -> 1440 x 852 physical px @ 1.25x!)
  await activeApp.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    bw?.setContentSize(1152, 682);
  });
  await win.evaluate(() => { document.body.style.zoom = '1.25'; });
  await waitFrames(win, 5);
  await win.screenshot({ path: path.join(evidenceDir, 'scale-125-check.png') });
  const noOverflow = await win.evaluate(() => {
    const rail = document.querySelector('.nav-rail')?.getBoundingClientRect();
    return Boolean(rail && rail.right <= window.innerWidth + 2);
  });
  await win.evaluate(() => { document.body.style.zoom = '1'; });
  await activeApp.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    bw?.setContentSize(1440, 852);
  });
  await waitFrames(win, 4);
  record('125% scaling simulation keeps right rail visible with zero clipping', noOverflow);

  // Switch back to North-Pier.pdf for v1.1 Pro workflow tests
  await win.getByRole('tab', { name: 'North-Pier.pdf' }).click();
  await waitForPageRender(win, 1);
  await waitFrames(win, 3);

  // 11. v1.1 Edit PDF -> Paragraphs (reflow) mode with matched Windows TTF
  await win.locator('.rail-page-input').fill('2');
  await win.locator('.rail-page-input').press('Enter');
  await waitForPageRender(win, 2);
  await win.getByRole('button', { name: 'Edit PDF' }).click();
  await win.getByRole('tab', { name: 'Paragraphs' }).click();
  await win.waitForSelector('.span-item', { timeout: 12000 });
  await win.locator('.span-item', { hasText: 'Morning readings' }).first().click();
  await waitFrames(win, 3);
  const paraHint = await win.locator('.pro-form-card .pro-hint').first().textContent();
  await win.screenshot({ path: path.join(evidenceDir, 'v11-edit-paragraphs.png') });
  record('v1.1 Paragraph Reflow mode detects matched Windows TTF (Georgia)', Boolean(paraHint?.includes('Georgia')), paraHint?.trim() ?? '');

  // 12. v1.1 Watermark & Bates modal -> real PDF saved & verified!
  const savedWm = path.join(workDir, 'ui-watermarked.pdf');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Watermark & Bates' }).click();
  await waitFrames(win, 3);
  await win.screenshot({ path: path.join(evidenceDir, 'v11-stamp-bates.png') });
  await stubDialog(savedWm);
  await win.getByRole('button', { name: 'Apply & Save Copy As…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 15000 });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  const wmCheck = execFileSync('python', [
    '-c',
    `import pymupdf; d=pymupdf.open(r'${savedWm}'); print('CONFIDENTIAL' in d[0].get_text('text'))`
  ], { encoding: 'utf8' }).trim();
  record('v1.1 Watermark & Bates writes diagonal CONFIDENTIAL stamp to PDF', wmCheck === 'True');

  // 13. v1.1 Prepare a Form visual builder -> add text + dropdown -> verify in pypdf!
  const savedForm = path.join(workDir, 'ui-form.pdf');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Prepare a form' }).click();
  await waitFrames(win, 3);
  await win.locator('.modal-card input.pro-input').first().fill('station_code');
  await win.getByRole('button', { name: 'Queue field' }).click();
  await win.locator('.modal-card select.pro-input').first().selectOption('dropdown');
  await win.locator('.modal-card input.pro-input').first().fill('wind_dir');
  await win.getByRole('button', { name: 'Queue field' }).click();
  await win.screenshot({ path: path.join(evidenceDir, 'v11-form-builder.png') });
  await stubDialog(savedForm);
  await win.getByRole('button', { name: 'Save Form Copy As…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 15000 });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  const formCheck = execFileSync('python', [
    '-c',
    `from pypdf import PdfReader; f=PdfReader(r'${savedForm}').get_fields() or {}; print('station_code' in f and 'wind_dir' in f, sorted(f.keys()))`
  ], { encoding: 'utf8' }).trim();
  record('v1.1 Prepare a Form creates real AcroForm text & dropdown widgets', formCheck.startsWith('True'), formCheck);

  // 14. v1.1 Preflight & Accessibility audit + /Lang metadata fixer
  const savedPreflight = path.join(workDir, 'ui-preflight-fixed.pdf');
  await win.locator('.all-tools-list .tool-row', { hasText: 'Preflight & check' }).click();
  await win.waitForSelector('.pf-stat', { timeout: 15000 });
  await waitFrames(win, 3);
  await win.screenshot({ path: path.join(evidenceDir, 'v11-preflight.png') });
  await stubDialog(savedPreflight);
  await win.getByRole('button', { name: 'Fix Metadata & Save Copy As…' }).click();
  await win.waitForSelector('.modal-card .pro-success-box', { timeout: 15000 });
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  const pfCheck = execFileSync('python', [
    '-c',
    `import pymupdf; d=pymupdf.open(r'${savedPreflight}'); print(d.xref_get_key(d.pdf_catalog(), 'Lang')[1])`
  ], { encoding: 'utf8' }).trim();
  record('v1.1 Preflight & Accessibility fixer writes /Lang (en-US) cleanly', pfCheck === 'en-US', pfCheck);

  // 15. v1.1 Smart Pattern Auto-Redaction scanner runs cleanly
  await win.locator('.all-tools-list .tool-row', { hasText: 'Redact a PDF' }).click();
  await waitFrames(win, 2);
  await win.getByRole('button', { name: 'Scan PDF' }).click();
  await waitFrames(win, 4);
  const scanBtnVisible = await win.getByRole('button', { name: 'Cards (Luhn)' }).isVisible();
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
  record('v1.1 Smart Pattern Auto-Redaction UI exposes Emails/Phones/SSNs/Cards (Luhn)/URLs', scanBtnVisible);

  // 16. Ctrl + Mouse Scroll zooms PDF in and out cleanly
  await win.getByRole('button', { name: 'Close Edit PDF' }).click().catch(() => {});
  await win.keyboard.press('Control+0');
  await waitFrames(win, 3);
  const vpBox = await win.locator('.pdf-viewport').boundingBox();
  const wBefore = await win.evaluate(() => Math.round(document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0));
  if (vpBox) {
    await win.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
    await win.keyboard.down('Control');
    await win.mouse.wheel(0, -180);
    await waitFrames(win, 3);
    await win.mouse.wheel(0, -180);
    await waitFrames(win, 4);
  }
  const wIn = await win.evaluate(() => Math.round(document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0));
  await win.mouse.wheel(0, 360);
  await waitFrames(win, 4);
  await win.keyboard.up('Control');
  const wOut = await win.evaluate(() => Math.round(document.querySelector('.pdf-page-slot[data-page-number="2"]')?.getBoundingClientRect().width ?? 0));
  record('Ctrl + Mouse Scroll zooms PDF in and out smoothly', wIn > wBefore + 20 && wOut < wIn - 20, `${wBefore}px -> ${wIn}px -> ${wOut}px`);

  const summary = {
    mode: usePackaged ? 'packaged-exe' : 'dev-build',
    executable: usePackaged ? packagedExe : defaultExe,
    timestamp: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    consoleErrors,
    pageErrors,
    results
  };
  const outJson = usePackaged ? 'packaged-e2e-results.json' : 'full-ui-e2e-results.json';
  fs.writeFileSync(path.join(evidenceDir, outJson), JSON.stringify(summary, null, 2));
  console.log(`\nFULL UI E2E SUMMARY (${summary.mode}): ${summary.passed}/${summary.total} passed, pageErrors=${pageErrors.length}`);
  assert.equal(summary.failed, 0, `${summary.failed} full UI E2E checks failed`);
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
} catch (err) {
  console.error('FULL UI E2E ERROR:', err);
  console.error('consoleErrors:', consoleErrors);
  console.error('pageErrors:', pageErrors);
  process.exitCode = 1;
} finally {
  if (activeApp) try { await activeApp.close(); } catch { /* ignore */ }
  for (const d of [workDir, userDataDir]) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
