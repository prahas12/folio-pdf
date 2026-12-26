# Folio PDF - Third-Party Dependency Notices

Folio PDF runs strictly locally and offline. Core workflows do not upload documents, collect telemetry, or depend on Adobe software/accounts.

| Component | Purpose | License |
|---|---|---|
| Electron | Windows desktop shell | MIT |
| React / React DOM | User interface | MIT |
| TypeScript | Type system | Apache-2.0 |
| Vite | Frontend bundler | MIT |
| Mozilla PDF.js (`pdfjs-dist`) | Local PDF rendering, text & link layers | Apache-2.0 |
| `lucide-react` | Vector UI icons | ISC |
| `exceljs` | `.xlsx` workbook export | MIT |
| `pdf-lib` | Optional pure-JS PDF utilities | MIT |
| `pypdf` | Independent PDF verification & encryption check | BSD-3-Clause |
| `python-docx` | `.docx` Word export | MIT |
| `python-pptx` | `.pptx` PowerPoint export | MIT |
| `cryptography` | X.509 / PKCS#12 / PKCS#7 CMS signing & RSA/ECDSA verification | Apache-2.0 / BSD |
| `Pillow` | Image decoding & PDF compression | HPND |
| **PyMuPDF (MuPDF)** | Content-stream editing, redaction, AES-256, organize, OCR layer embedding | **AGPL-3.0** |
| Windows OCR (`Windows.Media.Ocr`) | Offline OS optical character recognition | Microsoft Windows OS component |

> **Important licensing notice:** PyMuPDF/MuPDF is licensed under **AGPL-3.0**. Personal, internal, and AGPL-compatible open-source use is permitted; distributing a closed-source commercial product incorporating PyMuPDF requires either a commercial license from Artifex Software or replacing those engine handlers with permissively licensed libraries.
