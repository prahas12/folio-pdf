import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const pdfjsRoot = path.join(appRoot, 'node_modules', 'pdfjs-dist');
const outRoot = path.join(appRoot, 'public', 'pdfjs');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(outRoot, { recursive: true });

// Copy matching PDF.js legacy worker (includes polyfills such as Uint8Array.toHex for Electron's Chromium)
const workerCandidates = [
  path.join(pdfjsRoot, 'legacy', 'build', 'pdf.worker.min.mjs'),
  path.join(pdfjsRoot, 'legacy', 'build', 'pdf.worker.mjs'),
  path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs'),
  path.join(pdfjsRoot, 'build', 'pdf.worker.mjs')
];
const workerSrc = workerCandidates.find((p) => fs.existsSync(p));
if (!workerSrc) {
  throw new Error('Could not find pdfjs-dist worker in ' + pdfjsRoot);
}
fs.copyFileSync(workerSrc, path.join(outRoot, 'pdf.worker.min.mjs'));

// Copy CMaps, standard fonts, ICCs, and wasm decoders for offline PDF support
for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
  copyDir(path.join(pdfjsRoot, dir), path.join(outRoot, dir));
}

// Copy viewer text/annotation CSS if present
const viewerCss = path.join(pdfjsRoot, 'web', 'pdf_viewer.css');
if (fs.existsSync(viewerCss)) {
  fs.copyFileSync(viewerCss, path.join(outRoot, 'pdf_viewer.css'));
}

console.log('Copied PDF.js offline assets to', outRoot);
