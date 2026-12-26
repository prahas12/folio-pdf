# Folio PDF

An offline Windows desktop PDF app with no subscriptions, accounts, telemetry, or cloud uploads.

Built with Electron, React, TypeScript, Mozilla PDF.js, and a local Python PDF engine bundled into one standalone Windows installer.

> Folio PDF is an independent project and is not affiliated with or endorsed by Adobe Inc.

## Download (Windows 10/11, 64-bit)

Download the installer from **[Releases](https://github.com/prahas12/folio-pdf/releases)** or grab **[Folio-PDF-Setup-1.1.2.exe](https://github.com/prahas12/folio-pdf/releases/download/v1.1.2/Folio-PDF-Setup-1.1.2.exe)** directly.

- **File size:** 140.0 MB (includes the full offline engine, no Python or Node.js needed)
- **SHA-256:** `675315CFD01469E23757E389BC48DD4D3515F900F718030B0EF520E9BB45E22E`

### Windows SmartScreen
This free build is not code-signed, so Windows SmartScreen may show *"Windows protected your PC"* the first time you run it. Check that the SHA-256 matches above, then click **More info -> Run anyway**.

## What It Does

- **Reading:** Multi-tab PDF viewer with virtualized pages, cursor-anchored `Ctrl + Scroll` and pinch zoom, fit page/width, rotate, outline bookmarks, page thumbnails, clickable internal links, confirmed external links, text selection/copy, fast Find (`Ctrl+F`), password-protected PDFs, and local recents/favorites.
- **Comments & Forms:** Highlight, freehand ink, sticky notes, undo/redo, unsaved-tab warnings, and interactive AcroForm filling (text, multiline, checkbox, dropdown). Edits save to a **new copy** by default so originals stay safe.
- **Edit PDF:** Direct content-stream text replacement (no white box cover-ups), multi-line paragraph reflow, Windows system TTF font matching (`C:\Windows\Fonts`), click-to-place Add Text, and raster image replacement.
- **Prepare a Form:** Create or remove real AcroForm fields (text, multiline, checkbox, dropdown) by dragging on the page or entering coordinates.
- **Organize & Export:** Reorder, rotate, duplicate, delete, or extract pages; Split and Combine PDFs; Images to PDF; Compress with before/after sizes; Export to Word (`.docx`), Excel (`.xlsx` with borderless table clustering), PowerPoint (`.pptx`), and PNG.
- **Offline OCR:** Uses Windows' built-in `Windows.Media.Ocr` to add an invisible, aligned, searchable text layer locally.
- **Protect & Redact:** AES-256 encryption with permissions, plus permanent redaction of text, image pixels, and metadata. Includes local PII scanning for emails, phone numbers, SSNs, Luhn-checked card numbers, and URLs, verified by both PyMuPDF and `pypdf`.
- **Sign & Verify:** Draw or type a visual signature stamp (drag-to-place), or sign cryptographically with a `.p12`/`.pfx` certificate (ISO 32000-1 detached PKCS#7/CMS). Verification checks RSA/ECDSA integrity and the offline Windows Trusted Root Store.
- **Watermarks, Headers, Footers & Bates:** Rotated translucent watermarks and 6-slot headers/footers with `{page}`, `{pages}`, `{date}`, and `{bates}` tokens.
- **Preflight & Accessibility Check:** Checks title, `/Lang`, font embedding, low-DPI images, page sizes, `/StructTreeRoot`, form names, searchable text, encryption, and signatures, with a quick metadata and `/Lang` fixer.
- **Compare PDFs:** Side-by-side visual pixel diff and text diff between two open PDFs.

## Screenshots

![Edit PDF Paragraph Reflow](docs/screenshots/v11-edit-paragraphs.png)
![Prepare a Form](docs/screenshots/v11-form-builder.png)
![Watermark, Headers and Bates](docs/screenshots/v11-stamp-bates.png)
![Preflight and Accessibility](docs/screenshots/v11-preflight.png)

## Limitations

- **Certificate trust:** Offline verification checks signature integrity and the local Windows Trusted Root Store, not Adobe AATL lists or live OCSP/CRL/timestamp servers.
- **No cloud signing:** No hosted envelope sharing, email signing links, or cloud audit logs.
- **Fonts:** Embedded subset fonts missing from `C:\Windows\Fonts` fall back to standard PDF fonts when edited.
- **OCR languages:** Depends on which Windows OCR language packs are installed on your PC.

## Build From Source

Requires Windows 10/11 (64-bit), Node.js 20+, and Python 3.10+.

```powershell
# 1. Install JS dependencies
npm install

# 2. Install Python dependencies
pip install pymupdf pypdf cryptography python-docx python-pptx Pillow pyinstaller

# 3. Typecheck, test, and build the app
npm run typecheck
npm test
npm run build

# 4. Freeze the offline Python PDF engine
npm run build:engine

# 5. Package the Windows installer (dist-release/Folio-PDF-Setup-1.1.2.exe)
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
npx electron-builder --win --config electron-builder.yml
```

## License

Free and open source under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** because it bundles PyMuPDF (MuPDF, AGPL-3.0).

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the full list of dependencies.
