"""
Folio PDF v1.1 Pro Handlers — modular extension loaded by pdf_engine.py:
- Windows system TTF/OTF font matching (Georgia, Calibri, Arial, Consolas, etc.)
- Multi-line paragraph reflow editing (no white rectangle overlay)
- Visual Form Builder (add/delete text, multiline, checkbox, dropdown widgets)
- Watermarks, Headers, Footers, Page Numbers, and Bates Numbering
- Smart PII Pattern Scanner (Emails, Phones, SSNs, Luhn-checked Cards, URLs)
- Borderless X-coordinate table clustering for XLSX / DOCX
- Preflight & Accessibility Audit + Metadata / Language Fixer
- Offline Windows Trusted Root Store certificate check
"""

from __future__ import annotations

import datetime
import os
import re
import ssl
from typing import Any

import pymupdf
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import padding, rsa, ec

# ==================== WINDOWS FONT MATCHING ====================

_WIN_FONT_CANDIDATES: dict[str, tuple[str, str, str, str]] = {
    # key: (regular, bold, italic, bold_italic)
    "georgia": ("georgia.ttf", "georgiab.ttf", "georgiai.ttf", "georgiaz.ttf"),
    "times": ("times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"),
    "timesnewroman": ("times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"),
    "arial": ("arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf"),
    "helvetica": ("arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf"),
    "calibri": ("calibri.ttf", "calibrib.ttf", "calibrii.ttf", "calibriz.ttf"),
    "cambria": ("cambria.ttc", "cambriab.ttf", "cambriai.ttf", "cambriaz.ttf"),
    "consolas": ("consola.ttf", "consolab.ttf", "consolai.ttf", "consolaz.ttf"),
    "courier": ("cour.ttf", "courbd.ttf", "couri.ttf", "courbi.ttf"),
    "couriernew": ("cour.ttf", "courbd.ttf", "couri.ttf", "courbi.ttf"),
    "segoeui": ("segoeui.ttf", "segoeuib.ttf", "segoeuii.ttf", "segoeuiz.ttf"),
    "verdana": ("verdana.ttf", "verdanab.ttf", "verdanai.ttf", "verdanaz.ttf"),
    "tahoma": ("tahoma.ttf", "tahomabd.ttf", "tahoma.ttf", "tahomabd.ttf"),
    "trebuchet": ("trebuc.ttf", "trebucbd.ttf", "trebucit.ttf", "trebucbi.ttf"),
    "palatino": ("pala.ttf", "palab.ttf", "palai.ttf", "palabi.ttf"),
    "garamond": ("gara.ttf", "garabd.ttf", "garait.ttf", "gara.ttf"),
}


def match_windows_font(pdf_font_name: str, flags: int = 0) -> tuple[str | None, str | None]:
    """Returns (display_name, full_font_path) for an installed Windows TTF matching pdf_font_name."""
    win_fonts_dir = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")
    if not os.path.isdir(win_fonts_dir):
        return None, None

    cleaned = re.sub(r"^[A-Z]{6}\+", "", pdf_font_name or "").lower()
    is_bold = bool(flags & 16) or "bold" in cleaned or cleaned.endswith("-bd") or "demi" in cleaned
    is_italic = bool(flags & 2) or "italic" in cleaned or "oblique" in cleaned
    base = re.sub(r"[-_,\s]*(bold|italic|oblique|regular|mt|psmt|std|bd|it|bi|light|medium|semibold|black)+", "", cleaned)
    base_compact = re.sub(r"[^a-z]", "", base)

    variant_idx = 3 if (is_bold and is_italic) else 1 if is_bold else 2 if is_italic else 0

    for key, files in _WIN_FONT_CANDIDATES.items():
        if base_compact == key or base_compact.startswith(key) or key in cleaned:
            target = files[variant_idx]
            full = os.path.join(win_fonts_dir, target)
            if not os.path.exists(full):
                full = os.path.join(win_fonts_dir, files[0])
            if os.path.exists(full) and full.lower().endswith(".ttf"):
                style = " Bold Italic" if variant_idx == 3 else " Bold" if variant_idx == 1 else " Italic" if variant_idx == 2 else ""
                return f"{key.title()}{style}", full
    return None, None


# ==================== WINDOWS TRUSTED ROOT STORE ====================

def check_windows_root_trust(cert: x509.Certificate) -> tuple[bool, str]:
    """Checks offline whether cert is self-signed or issued by a trusted Windows Root CA."""
    if cert.subject == cert.issuer:
        return False, "Self-signed (local identity — not trusted by a public CA)"
    try:
        roots = list(ssl.enum_certificates("ROOT"))
        for raw_bytes, encoding, _trust in roots:
            if encoding != "x509_asn":
                continue
            try:
                root_cert = x509.load_der_x509_certificate(raw_bytes)
                if root_cert.subject != cert.issuer:
                    continue
                pub = root_cert.public_key()
                if isinstance(pub, rsa.RSAPublicKey):
                    pub.verify(cert.signature, cert.tbs_certificate_bytes, padding.PKCS1v15(), cert.signature_hash_algorithm)
                    cn = root_cert.subject.get_attributes_for_oid(x509.oid.NameOID.COMMON_NAME)
                    return True, f"Trusted by Windows Root Store ({cn[0].value if cn else 'Root CA'})"
                elif isinstance(pub, ec.EllipticCurvePublicKey):
                    pub.verify(cert.signature, cert.tbs_certificate_bytes, ec.ECDSA(cert.signature_hash_algorithm))
                    cn = root_cert.subject.get_attributes_for_oid(x509.oid.NameOID.COMMON_NAME)
                    return True, f"Trusted by Windows Root Store ({cn[0].value if cn else 'Root CA'})"
            except Exception:
                continue
        return False, "Issuer not found in Windows Trusted Root Store (intermediate CA or untrusted issuer)"
    except Exception:
        return False, "Could not query Windows Trusted Root Store"


# ==================== BORDERLESS TABLE CLUSTERING ====================

def cluster_borderless_rows(page: pymupdf.Page, y_tol: float = 4.5, x_gap: float = 16.0) -> list[list[str]]:
    """
    Reconstructs columns for borderless tables (like North-Pier page 2)
    by grouping text spans into visual rows and clustering X start positions.
    """
    words = page.get_text("words")  # (x0, y0, x1, y1, word, block_no, line_no, word_no)
    if not words:
        return []
    words_sorted = sorted(words, key=lambda w: (round(w[1], 1), round(w[0], 1)))

    # Group into visual lines by vertical center
    rows: list[list[tuple[float, float, float, float, str]]] = []
    for w in words_sorted:
        x0, y0, x1, y1, txt = float(w[0]), float(w[1]), float(w[2]), float(w[3]), str(w[4])
        cy = (y0 + y1) / 2.0
        if not rows or abs(((rows[-1][0][1] + rows[-1][0][3]) / 2.0) - cy) > y_tol:
            rows.append([(x0, y0, x1, y1, txt)])
        else:
            rows[-1].append((x0, y0, x1, y1, txt))

    # Merge adjacent words separated by < x_gap into cells
    cell_rows: list[list[tuple[float, str]]] = []
    for row in rows:
        row.sort(key=lambda item: item[0])
        cells: list[tuple[float, str]] = []
        cur_x0, cur_x1, cur_txt = row[0][0], row[0][2], row[0][4]
        for x0, _y0, x1, _y1, txt in row[1:]:
            if x0 - cur_x1 <= x_gap:
                cur_txt += " " + txt
                cur_x1 = max(cur_x1, x1)
            else:
                cells.append((cur_x0, cur_txt))
                cur_x0, cur_x1, cur_txt = x0, x1, txt
        cells.append((cur_x0, cur_txt))
        cell_rows.append(cells)

    # Identify column anchors from multi-cell rows (>= 2 cells)
    multi_x0s = sorted(x0 for cr in cell_rows if len(cr) >= 2 for x0, _t in cr)
    if not multi_x0s:
        return [[t for _x, t in cr] for cr in cell_rows]

    anchors: list[float] = []
    for x in multi_x0s:
        if not anchors or x - anchors[-1] > 28.0:
            anchors.append(x)
        else:
            anchors[-1] = (anchors[-1] + x) / 2.0

    # Place each cell into nearest column anchor when row is multi-column
    out_rows: list[list[str]] = []
    ncols = len(anchors)
    for cr in cell_rows:
        if len(cr) == 1:
            out_rows.append([cr[0][1]])
            continue
        grid = [""] * ncols
        for x0, txt in cr:
            idx = min(range(ncols), key=lambda i: abs(anchors[i] - x0))
            grid[idx] = (grid[idx] + " " + txt).strip() if grid[idx] else txt
        out_rows.append(grid)
    return out_rows


# ==================== SMART PII PATTERN SCANNER ====================

def _luhn_valid(digits: str) -> bool:
    if len(digits) < 13 or len(digits) > 19 or not digits.isdigit():
        return False
    total = 0
    for i, ch in enumerate(reversed(digits)):
        n = int(ch)
        if i % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


_PATTERNS: dict[str, re.Pattern[str]] = {
    "email": re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b"),
    "phone": re.compile(r"(?<!\d)(?:\+?\d{1,3}[\s.\-]?)?(?:\(?\d{3}\)?[\s.\-])\d{3}[\s.\-]\d{4}(?!\d)"),
    "ssn": re.compile(r"\b\d{3}-\d{2}-\d{4}\b"),
    "card": re.compile(r"\b(?:\d[ \-]?){13,18}\d\b"),
    "url": re.compile(r"\bhttps?://[^\s<>\"')]+"),
}


def scan_sensitive_patterns(doc: pymupdf.Document, kinds: list[str]) -> list[dict[str, Any]]:
    hits: list[dict[str, Any]] = []
    seen: set[tuple[int, str, int, int]] = set()
    active = [k for k in kinds if k in _PATTERNS]
    for pno in range(len(doc)):
        page = doc[pno]
        txt = page.get_text("text")
        for kind in active:
            for m in _PATTERNS[kind].finditer(txt):
                val = m.group(0).strip()
                if kind == "card":
                    digits = re.sub(r"\D", "", val)
                    if not _luhn_valid(digits):
                        continue
                rects = page.search_for(val)
                for r in rects:
                    sig = (pno, kind, round(r.x0), round(r.y0))
                    if sig in seen:
                        continue
                    seen.add(sig)
                    hits.append({
                        "kind": kind,
                        "text": val,
                        "pageIndex": pno,
                        "rect": [round(float(r.x0), 2), round(float(r.y0), 2), round(float(r.x1), 2), round(float(r.y1), 2)],
                    })
    return hits


# ==================== PARAGRAPH BLOCKS EXTRACTION ====================

def extract_text_blocks(page: pymupdf.Page, pno: int, int_color_to_hex: Any) -> list[dict[str, Any]]:
    blocks_out: list[dict[str, Any]] = []
    d = page.get_text("dict")
    for b in d.get("blocks", []):
        if b.get("type") != 0:
            continue
        lines = b.get("lines", [])
        if not lines:
            continue
        text_lines = []
        first_span = None
        for ln in lines:
            lt = "".join(sp.get("text", "") for sp in ln.get("spans", []))
            if lt.strip():
                text_lines.append(lt)
                if first_span is None:
                    for sp in ln.get("spans", []):
                        if sp.get("text", "").strip():
                            first_span = sp
                            break
        if not text_lines or first_span is None:
            continue
        font = str(first_span.get("font", ""))
        flags = int(first_span.get("flags", 0))
        matched_name, _matched_path = match_windows_font(font, flags)
        blocks_out.append({
            "pageIndex": pno,
            "text": "\n".join(text_lines),
            "lineCount": len(text_lines),
            "bbox": [round(float(v), 2) for v in b["bbox"]],
            "font": font,
            "matchedFontName": matched_name,
            "size": round(float(first_span.get("size", 11.0)), 2),
            "color": int_color_to_hex(int(first_span.get("color", 0))),
            "flags": flags,
            "isSubset": bool(re.match(r"^[A-Z]{6}\+", font)),
        })
    return blocks_out


# ==================== WATERMARKS / HEADERS / FOOTERS / BATES ====================

def apply_stamp_to_doc(doc: pymupdf.Document, payload: dict[str, Any], hex_to_rgb01: Any) -> dict[str, Any]:
    kind = str(payload.get("kind", "watermark"))  # 'watermark' | 'header-footer'
    color = hex_to_rgb01(payload.get("color"), (0.35, 0.38, 0.44))
    opacity = max(0.05, min(1.0, float(payload.get("opacity", 0.22 if kind == "watermark" else 0.9))))
    font_size = max(6.0, min(140.0, float(payload.get("fontSize", 48.0 if kind == "watermark" else 9.0))))
    page_range = payload.get("pageIndices")
    indices = [int(i) for i in page_range] if page_range else list(range(len(doc)))

    total = len(doc)
    today = datetime.date.today().isoformat()
    bates_prefix = str(payload.get("batesPrefix", "DOC-"))
    bates_digits = max(2, min(10, int(payload.get("batesDigits", 6))))
    bates_start = max(1, int(payload.get("batesStart", 1)))
    applied = 0

    def render_tokens(tpl: str, pno: int, seq: int) -> str:
        bates_val = f"{bates_prefix}{str(bates_start + seq).zfill(bates_digits)}"
        return (
            tpl.replace("{page}", str(pno + 1))
            .replace("{pages}", str(total))
            .replace("{date}", today)
            .replace("{bates}", bates_val)
        )

    for seq, pno in enumerate(indices):
        if pno < 0 or pno >= total:
            continue
        page = doc[pno]
        rect = page.rect

        if kind == "watermark":
            raw_text = str(payload.get("text") or "CONFIDENTIAL")
            angle = float(payload.get("rotation", 45.0))
            txt = render_tokens(raw_text, pno, seq)
            font = pymupdf.Font("hebo")
            tw = float(font.text_length(txt, fontsize=font_size))
            cx, cy = rect.width / 2.0, rect.height / 2.0
            # Center baseline around (cx, cy), rotated around center
            origin = pymupdf.Point(cx - tw / 2.0, cy + font_size * 0.3)
            mat = pymupdf.Matrix(-angle)
            page.insert_text(
                origin,
                txt,
                fontname="hebo",
                fontsize=font_size,
                color=color,
                fill_opacity=opacity,
                morph=(pymupdf.Point(cx, cy), mat),
                overlay=True,
            )
            applied += 1
        else:
            margin_x = float(payload.get("marginX", 36.0))
            margin_y = float(payload.get("marginY", 22.0))
            slots = [
                ("headerLeft", margin_x, margin_y, "left"),
                ("headerCenter", rect.width / 2.0, margin_y, "center"),
                ("headerRight", rect.width - margin_x, margin_y, "right"),
                ("footerLeft", margin_x, rect.height - margin_y + font_size * 0.3, "left"),
                ("footerCenter", rect.width / 2.0, rect.height - margin_y + font_size * 0.3, "center"),
                ("footerRight", rect.width - margin_x, rect.height - margin_y + font_size * 0.3, "right"),
            ]
            font = pymupdf.Font("helv")
            wrote_any = False
            for key, x, y, align in slots:
                tpl = str(payload.get(key) or "").strip()
                if not tpl:
                    continue
                txt = render_tokens(tpl, pno, seq)
                tw = float(font.text_length(txt, fontsize=font_size))
                draw_x = x if align == "left" else x - tw / 2.0 if align == "center" else x - tw
                page.insert_text(
                    pymupdf.Point(draw_x, y),
                    txt,
                    fontname="helv",
                    fontsize=font_size,
                    color=color,
                    fill_opacity=opacity,
                    overlay=True,
                )
                wrote_any = True
            if wrote_any:
                applied += 1

    return {"appliedPages": applied, "kind": kind}


# ==================== PREFLIGHT & ACCESSIBILITY AUDIT ====================

def run_preflight_audit(doc: pymupdf.Document, sigs: list[dict[str, Any]]) -> dict[str, Any]:
    meta = doc.metadata or {}
    checks: list[dict[str, Any]] = []

    def add(name: str, status: str, detail: str, fixable: bool = False) -> None:
        checks.append({"name": name, "status": status, "detail": detail, "fixable": fixable})

    has_title = bool((meta.get("title") or "").strip())
    add("Document Title", "pass" if has_title else "warn", meta.get("title") or "Missing title metadata (needed for accessibility).", not has_title)

    catalog = doc.pdf_catalog()
    lang_key = doc.xref_get_key(catalog, "Lang")
    has_lang = bool(lang_key and lang_key[0] == "string" and lang_key[1].strip())
    add("Document Language (/Lang)", "pass" if has_lang else "warn", lang_key[1] if has_lang else "No language tag set (e.g. en-US) for screen readers.", not has_lang)

    # Check fonts
    unembedded = set()
    subset_count = 0
    total_fonts = set()
    for pno in range(len(doc)):
        for f in doc[pno].get_fonts(full=True):
            fname = f[3] or f[4] or ""
            total_fonts.add(fname)
            if re.match(r"^[A-Z]{6}\+", fname):
                subset_count += 1
            if not f[0] and fname not in ("Helvetica", "Times-Roman", "Courier", "Symbol", "ZapfDingbats"):
                unembedded.add(fname)
    add(
        "Font Embedding",
        "warn" if unembedded else "pass",
        f"{len(total_fonts)} font(s) used, {subset_count} subset ref(s)" + (f"; unembedded: {', '.join(sorted(unembedded))}" if unembedded else "; all non-standard fonts embedded."),
    )

    # Check low-DPI raster images
    low_dpi_pages = []
    img_total = 0
    for pno in range(len(doc)):
        page = doc[pno]
        for img in page.get_images(full=True):
            img_total += 1
            xref = img[0]
            rects = page.get_image_rects(xref)
            if not rects:
                continue
            r = rects[0]
            if r.width > 12 and r.height > 12:
                dpi_x = (img[2] / r.width) * 72.0
                dpi_y = (img[3] / r.height) * 72.0
                if min(dpi_x, dpi_y) < 120:
                    low_dpi_pages.append(f"p.{pno+1} ({int(min(dpi_x, dpi_y))} DPI)")
    add(
        "Image Resolution",
        "warn" if low_dpi_pages else "pass",
        f"{img_total} raster image(s) checked" + (f"; low resolution: {', '.join(low_dpi_pages[:6])}" if low_dpi_pages else "; no low-DPI raster images detected."),
    )

    # Check page size consistency
    sizes = {(round(doc[i].rect.width), round(doc[i].rect.height)) for i in range(len(doc))}
    add(
        "Page Geometry",
        "info" if len(sizes) > 1 else "pass",
        f"{len(doc)} page(s), {len(sizes)} unique dimension(s) (mixed portrait/landscape supported)." if len(sizes) > 1 else f"{len(doc)} page(s), uniform dimensions.",
    )

    # Check tagged PDF / accessibility structure tree
    mark_info = doc.xref_get_key(catalog, "StructTreeRoot")
    has_struct = bool(mark_info and mark_info[0] in ("xref", "dict"))
    add(
        "Tagged Structure (/StructTreeRoot)",
        "pass" if has_struct else "info",
        "Document has an accessibility tag tree." if has_struct else "Not tagged for advanced screen-reader navigation (PDF/UA).",
    )

    # Check form fields
    unnamed_fields = 0
    total_fields = 0
    for pno in range(len(doc)):
        for w in doc[pno].widgets() or []:
            total_fields += 1
            if not (w.field_name or "").strip():
                unnamed_fields += 1
    if total_fields > 0:
        add("Form Fields", "warn" if unnamed_fields else "pass", f"{total_fields} field(s), {unnamed_fields} unnamed.")

    # Check searchability (scanned pages)
    blank_text_pages = [str(p + 1) for p in range(len(doc)) if len(doc[p].get_text("text").strip()) < 10]
    add(
        "Searchable Text",
        "warn" if blank_text_pages else "pass",
        f"Pages with little/no searchable text (consider Scan & OCR): {', '.join(blank_text_pages[:8])}" if blank_text_pages else "All pages contain searchable text.",
    )

    # Security / signatures summary
    is_enc = bool(doc.is_encrypted or doc.needs_pass or meta.get("encryption"))
    add("Security & Encryption", "pass" if is_enc else "info", "Encrypted PDF." if is_enc else "Unencrypted PDF.")
    add("Digital Signatures", "pass" if sigs else "info", f"{len(sigs)} signature field(s) found." if sigs else "No cryptographic signature fields.")

    passed = sum(1 for c in checks if c["status"] == "pass")
    warns = sum(1 for c in checks if c["status"] == "warn")
    return {
        "checks": checks,
        "summary": {
            "passed": passed,
            "warnings": warns,
            "total": len(checks),
            "title": meta.get("title") or "",
            "author": meta.get("author") or "",
            "subject": meta.get("subject") or "",
            "language": lang_key[1].strip("()") if has_lang else "",
        },
    }
