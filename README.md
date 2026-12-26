# Folio PDF

An independent, **100% offline** Windows desktop PDF suite with zero subscriptions, zero accounts, zero telemetry, and zero cloud uploads.

Built with Electron, React, TypeScript, Mozilla PDF.js, and a local Python PDF engine bundled into a single standalone Windows installer.

> **Independent project:** Folio PDF is not affiliated with, endorsed by, or sponsored by Adobe Inc.

## Download (Windows 10/11 64-bit)

Download the latest standalone installer from the **[Releases](https://github.com/prahas12/folio-pdf/releases)** page (or **[Direct Download — v1.1.1](https://github.com/prahas12/folio-pdf/releases/download/v1.1.1/Folio-PDF-Setup-1.1.1.exe)**):

- **Installer:** `Folio-PDF-Setup-1.1.1.exe` (140.0 MB — includes the full offline engine; no Python or Node.js required)
- **SHA-256:** `7FB21531BA07A213C8E7FBAF1F690EC61C416DA6A3E4DC3A9923373522A28B64`

### SmartScreen Note
Because this free community build is not code-signed with a paid certificate, Windows SmartScreen may display *"Windows protected your PC"* on first run. Verify the SHA-256 hash above matches, then click **More info → Run anyway**.

## Features

- **Reader:** Virtualized multi-tab PDF viewer, smooth cursor-anchored `Ctrl + Scroll` / pinch zoom, fit page/width, rotation, outline bookmarks, page thumbnails, interactive internal & confirmed external links, text selection/copy, fast Find (`Ctrl+F`), password-protected PDFs, and local recents/favorites history.
- **Annotate & Fill Forms:** Highlight, freehand ink, sticky notes, undo/redo, dirty-tab guard, and interactive AcroForm filling (text, multiline, checkbox, dropdown). Edits always save to a **new copy** by default.
- **Edit PDF:** True content-stream text replacement (`fill=None`, zero white-box overlay), multi-line **Paragraph Reflow**, **Windows system TTF font matching** (`C:\Windows\Fonts`), Add text (click-to-place), and raster image replacement.
- **Prepare a Form:** Add/delete real AcroForm widgets (`text`, `multiline`, `checkbox`, `dropdown`) with drag-on-page placement.
- **Organize & Convert:** Visual page reorder/rotate/duplicate/delete/extract, Split, Combine, Images → PDF, Compress (before/after report), Export to Word (`.docx`), Excel (`.xlsx` with borderless column clustering), PowerPoint (`.pptx`), and PNG.
- **Offline Scan & OCR:** Uses Windows' built-in `Windows.Media.Ocr` to add an invisible, aligned, searchable text layer locally.
- **Protect & Permanently Redact:** AES-256 encryption with permissions, plus permanent content/pixel/metadata redaction with **Smart PII Auto-Detect** (emails, phones, SSNs, Luhn-checked credit cards, URLs) verified independently by both PyMuPDF and `pypdf`.
- **Sign & Verify:** Visual signature stamp (drag-on-page) and real ISO 32000-1 detached **PKCS#7/CMS** signing (`.p12`/`.pfx`), verified against RSA/ECDSA public keys and the offline **Windows Trusted Root Store**.
- **Watermark, Headers, Footers & Bates:** Translucent rotated watermarks and 6-slot headers/footers with `{page}`, `{pages}`, `{date}`, and `{bates}` tokens.
- **Preflight & Accessibility Check:** Audits title, `/Lang`, font embedding, low-DPI images, page geometry, `/StructTreeRoot`, form names, searchability, encryption, and signatures, with one-click metadata + `/Lang` fixer.
- **Compare PDFs:** Side-by-side visual pixel diff and text diff between two open PDFs.

## Screenshots

![Edit PDF Paragraph Reflow](docs/screenshots/v11-edit-paragraphs.png)
![Prepare a Form](docs/screenshots/v11-form-builder.png)
![Watermark, Headers and Bates](docs/screenshots/v11-stamp-bates.png)
![Preflight and Accessibility](docs/screenshots/v11-preflight.png)

## Honest Limitations

- **Digital signature trust:** Offline verification checks cryptographic integrity and the local Windows Trusted Root Store; it does not connect to Adobe AATL lists or live OCSP/CRL/timestamp servers.
- **No cloud e-sign routing:** There is no server-hosted envelope sharing, email signing requests, or cloud audit trail (intentionally offline).
- **Fonts:** Embedded subset fonts not installed in `C:\Windows\Fonts` fall back to standard PDF font families during editing.
- **Windows OCR languages:** OCR uses whichever Windows OCR language packs are installed on the user's PC.

## Build From Source

Requirements: Windows 10/11 x64, Node.js 20+, Python 3.10+.

```powershell
# 1. Install JS dependencies
npm install

# 2. Install Python backend dependencies
pip install pymupdf pypdf cryptography python-docx python-pptx Pillow pyinstaller

# 3. Typecheck, test, and build the app
npm run typecheck
npm test
npm run build

# 4. Freeze the offline Python PDF engine
npm run build:engine

# 5. Package the standalone Windows installer (dist-release/Folio-PDF-Setup-1.1.1.exe)
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
npx electron-builder --win --config electron-builder.yml
```

## License

Folio PDF is free and open-source software licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** because it bundles PyMuPDF (MuPDF, AGPL-3.0).

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the full list of open-source libraries and OS components.
