"""
Folio PDF — Local Pro PDF Backend (stdin JSON -> stdout JSON)
Uses PyMuPDF (AGPL-3.0), pypdf (BSD), python-docx (MIT), python-pptx (MIT),
Pillow (HPND), cryptography (Apache-2.0/BSD), and Windows.Media.Ocr (local OS).

All operations run strictly offline on user-selected or caller-scoped paths.
Originals are NEVER overwritten: callers specify a separate outputPath and
writes use atomic temp-file + os.replace().
"""

from __future__ import annotations

import base64
import datetime
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import traceback
from typing import Any

import pymupdf
from pypdf import PdfReader
from PIL import Image

import pro_v11_handlers as v11

try:
    pymupdf.TOOLS.mupdf_display_errors(False)
except Exception:
    pass


def atomic_save_bytes(output_path: str, data: bytes) -> None:
    out = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".folio-tmp-", suffix=".pdf", dir=os.path.dirname(out))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, out)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def is_doc_encrypted(doc: pymupdf.Document) -> bool:
    return bool(doc.is_encrypted or doc.needs_pass or (doc.metadata or {}).get("encryption"))


def atomic_save_doc(doc: pymupdf.Document, output_path: str, password: str | None = None, **save_kwargs: Any) -> None:
    if "encryption" not in save_kwargs and is_doc_encrypted(doc):
        if password:
            save_kwargs["encryption"] = pymupdf.PDF_ENCRYPT_AES_256
            save_kwargs["user_pw"] = password
            save_kwargs["owner_pw"] = password
            save_kwargs["permissions"] = int(doc.permissions)
        else:
            save_kwargs["encryption"] = pymupdf.PDF_ENCRYPT_KEEP
    out = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".folio-tmp-", suffix=".pdf", dir=os.path.dirname(out))
    os.close(fd)
    try:
        doc.save(tmp_path, **save_kwargs)
        os.replace(tmp_path, out)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def open_doc(input_path: str, password: str | None = None) -> pymupdf.Document:
    doc = pymupdf.open(input_path)
    if doc.needs_pass:
        if not password or not doc.authenticate(password):
            doc.close()
            raise PermissionError("Password required or incorrect password.")
    return doc


def hex_to_rgb01(color_hex: str | None, default: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> tuple[float, float, float]:
    if not color_hex:
        return default
    s = color_hex.strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return default
    try:
        return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
    except ValueError:
        return default


def int_color_to_hex(color_int: int) -> str:
    r = (color_int >> 16) & 0xFF
    g = (color_int >> 8) & 0xFF
    b = color_int & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"


def map_pdf_font_name(font_name: str, flags: int) -> str:
    low = (font_name or "").lower()
    is_bold = bool(flags & 16) or "bold" in low
    is_italic = bool(flags & 2) or "italic" in low or "oblique" in low
    if "cour" in low or "mono" in low or "consolas" in low:
        if is_bold and is_italic:
            return "cobi"
        if is_bold:
            return "cobo"
        if is_italic:
            return "coit"
        return "cour"
    if "time" in low or "serif" in low or "georgia" in low or "garamond" in low or "palatino" in low:
        if is_bold and is_italic:
            return "tibi"
        if is_bold:
            return "tibo"
        if is_italic:
            return "tiit"
        return "tiro"
    if is_bold and is_italic:
        return "hebi"
    if is_bold:
        return "hebo"
    if is_italic:
        return "heit"
    return "helv"


def count_signatures(doc: pymupdf.Document) -> list[dict[str, Any]]:
    sigs: list[dict[str, Any]] = []
    for pno in range(len(doc)):
        page = doc[pno]
        for w in page.widgets() or []:
            if w.field_type == pymupdf.PDF_WIDGET_TYPE_SIGNATURE:
                sigs.append({
                    "pageIndex": pno,
                    "fieldName": w.field_name or "",
                    "signed": bool(w.is_signed) if hasattr(w, "is_signed") else False,
                    "rect": [round(float(v), 2) for v in w.rect],
                })
    return sigs


def cmd_inspect(payload: dict[str, Any]) -> dict[str, Any]:
    doc = open_doc(payload["inputPath"], payload.get("password"))
    try:
        include_spans = bool(payload.get("includeSpans", False))
        include_blocks = bool(payload.get("includeBlocks", False))
        include_images = bool(payload.get("includeImages", False))
        page_filter = payload.get("pageIndex")

        pages_meta = []
        widgets_out = []
        annots_out = []
        spans_out = []
        blocks_out = []
        images_out = []

        for pno in range(len(doc)):
            page = doc[pno]
            rect = page.rect
            pages_meta.append({
                "pageIndex": pno,
                "width": round(float(rect.width), 2),
                "height": round(float(rect.height), 2),
                "rotation": int(page.rotation),
            })

            for w in page.widgets() or []:
                ft_map = {
                    pymupdf.PDF_WIDGET_TYPE_TEXT: "text",
                    pymupdf.PDF_WIDGET_TYPE_CHECKBOX: "checkbox",
                    pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON: "radio",
                    pymupdf.PDF_WIDGET_TYPE_COMBOBOX: "combobox",
                    pymupdf.PDF_WIDGET_TYPE_LISTBOX: "listbox",
                    pymupdf.PDF_WIDGET_TYPE_SIGNATURE: "signature",
                    pymupdf.PDF_WIDGET_TYPE_BUTTON: "button",
                }
                ftype = ft_map.get(w.field_type, "other")
                is_multi = bool(w.field_flags & pymupdf.PDF_TX_FIELD_IS_MULTILINE) if ftype == "text" else False
                is_ro = bool(w.field_flags & pymupdf.PDF_FIELD_IS_READ_ONLY)
                widgets_out.append({
                    "pageIndex": pno,
                    "fieldName": w.field_name or "",
                    "fieldType": ftype,
                    "multiline": is_multi,
                    "readOnly": is_ro,
                    "value": "" if w.field_value is None else str(w.field_value),
                    "rect": [round(float(v), 2) for v in w.rect],
                })

            for a in page.annots() or []:
                atype = a.type[1] if a.type else ""
                if atype in ("Highlight", "Ink", "Text", "FreeText", "Redact"):
                    info = a.info or {}
                    entry: dict[str, Any] = {
                        "pageIndex": pno,
                        "xref": int(a.xref),
                        "type": atype,
                        "rect": [round(float(v), 2) for v in a.rect],
                        "content": info.get("content") or "",
                        "title": info.get("title") or "",
                        "id": info.get("id") or f"pdf-{a.xref}",
                        "opacity": round(float(a.opacity), 3) if a.opacity is not None and a.opacity >= 0 else None,
                    }
                    stroke = a.colors.get("stroke") if a.colors else None
                    if stroke and len(stroke) == 3:
                        entry["color"] = f"#{int(stroke[0]*255):02x}{int(stroke[1]*255):02x}{int(stroke[2]*255):02x}"
                    if atype == "Highlight" and a.vertices:
                        verts = a.vertices
                        quad_rects = []
                        for qi in range(0, len(verts) - 3, 4):
                            xs = [float(verts[qi + k][0]) for k in range(4)]
                            ys = [float(verts[qi + k][1]) for k in range(4)]
                            quad_rects.append([round(min(xs), 2), round(min(ys), 2), round(max(xs), 2), round(max(ys), 2)])
                        if quad_rects:
                            entry["rects"] = quad_rects
                    elif atype == "Ink" and a.vertices:
                        strokes_out = []
                        for st in a.vertices:
                            if isinstance(st, (list, tuple)) and len(st) >= 2:
                                strokes_out.append([[round(float(pt[0]), 2), round(float(pt[1]), 2)] for pt in st])
                        if strokes_out:
                            entry["strokes"] = strokes_out
                        bw = a.border.get("width") if a.border else None
                        if bw and bw > 0:
                            entry["strokeWidth"] = round(float(bw), 2)
                    annots_out.append(entry)

            if page_filter is None or int(page_filter) == pno:
                if include_spans:
                    d = page.get_text("dict")
                    for b in d.get("blocks", []):
                        if b.get("type") != 0:
                            continue
                        for line in b.get("lines", []):
                            for sp in line.get("spans", []):
                                txt = sp.get("text", "")
                                if not txt.strip():
                                    continue
                                font = str(sp.get("font", ""))
                                is_subset = bool(re.match(r"^[A-Z]{6}\+", font))
                                matched_name, _matched_path = v11.match_windows_font(font, int(sp.get("flags", 0)))
                                spans_out.append({
                                    "pageIndex": pno,
                                    "text": txt,
                                    "bbox": [round(float(v), 2) for v in sp["bbox"]],
                                    "origin": [round(float(v), 2) for v in sp["origin"]],
                                    "font": font,
                                    "matchedFontName": matched_name,
                                    "size": round(float(sp.get("size", 11)), 2),
                                    "color": int_color_to_hex(int(sp.get("color", 0))),
                                    "flags": int(sp.get("flags", 0)),
                                    "isSubset": is_subset,
                                })

                if include_blocks:
                    blocks_out.extend(v11.extract_text_blocks(page, pno, int_color_to_hex))

                if include_images:
                    seen_xrefs = set()
                    for img in page.get_images(full=True):
                        xref = int(img[0])
                        if xref in seen_xrefs:
                            continue
                        seen_xrefs.add(xref)
                        rects = page.get_image_rects(xref)
                        if not rects:
                            continue
                        r = rects[0]
                        images_out.append({
                            "pageIndex": pno,
                            "xref": xref,
                            "widthPx": int(img[2]),
                            "heightPx": int(img[3]),
                            "bbox": [round(float(v), 2) for v in r],
                        })

        sigs = count_signatures(doc)
        return {
            "ok": True,
            "pageCount": len(doc),
            "isEncrypted": bool(doc.is_encrypted),
            "permissions": int(doc.permissions),
            "metadata": doc.metadata or {},
            "hasSignatures": len(sigs) > 0,
            "signatures": sigs,
            "pages": pages_meta,
            "widgets": widgets_out,
            "annotations": annots_out,
            "spans": spans_out,
            "blocks": blocks_out,
            "images": images_out,
        }
    finally:
        doc.close()


def set_annot_id(doc: pymupdf.Document, annot: pymupdf.Annot, aid: str) -> None:
    if not aid:
        return
    safe = aid.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    doc.xref_set_key(annot.xref, "NM", f"({safe})")


def cmd_save_edits(payload: dict[str, Any]) -> dict[str, Any]:
    """
    Applies highlights, ink strokes, sticky notes, deletions, and AcroForm values
    in PDF user coordinates and saves atomically to outputPath (never overwriting input).
    """
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    password = payload.get("password")
    annotations = payload.get("annotations", [])
    deleted_ids = set(payload.get("deletedAnnotationIds", []))
    form_values = payload.get("formValues", {})  # { fieldName: str | bool }
    replace_existing_annots = bool(payload.get("replaceExistingAnnotations", False))

    doc = open_doc(input_path, password)
    try:
        # Remove explicitly deleted PDF-resident annotations
        if deleted_ids or replace_existing_annots:
            for pno in range(len(doc)):
                page = doc[pno]
                to_del = []
                for a in page.annots() or []:
                    atype = a.type[1] if a.type else ""
                    aid = (a.info or {}).get("id") or f"pdf-{a.xref}"
                    if aid in deleted_ids or f"pdf-{a.xref}" in deleted_ids:
                        to_del.append(a)
                    elif replace_existing_annots and atype in ("Highlight", "Ink", "Text"):
                        if (a.info or {}).get("subject") == "folio-managed":
                            to_del.append(a)
                for a in to_del:
                    page.delete_annot(a)

        # Add managed annotations (Highlight, Ink, Sticky Note)
        for ann in annotations:
            pno = int(ann["pageIndex"])
            if pno < 0 or pno >= len(doc):
                continue
            page = doc[pno]
            kind = ann["type"]
            color = hex_to_rgb01(ann.get("color"), (1.0, 0.9, 0.25))
            content = str(ann.get("content") or "")
            author = str(ann.get("author") or "Folio User")
            aid = str(ann.get("id") or "")

            if kind == "highlight":
                rects = ann.get("rects") or []
                quads = []
                for r in rects:
                    rr = pymupdf.Rect(r[0], r[1], r[2], r[3])
                    if not rr.is_empty:
                        quads.append(rr.quad)
                if not quads:
                    continue
                a = page.add_highlight_annot(quads)
                a.set_colors(stroke=color)
                a.set_opacity(float(ann.get("opacity", 0.38)))
                a.set_info(title=author, content=content, subject="folio-managed")
                set_annot_id(doc, a, aid)
                a.update()

            elif kind == "ink":
                strokes = ann.get("strokes") or []
                if not strokes:
                    continue
                a = page.add_ink_annot(strokes)
                a.set_colors(stroke=color)
                a.set_border(width=float(ann.get("strokeWidth", 2.0)))
                a.set_opacity(float(ann.get("opacity", 0.92)))
                a.set_info(title=author, content=content, subject="folio-managed")
                set_annot_id(doc, a, aid)
                a.update()

            elif kind == "note":
                pt = ann.get("point")
                if not pt or len(pt) != 2:
                    continue
                a = page.add_text_annot(pymupdf.Point(float(pt[0]), float(pt[1])), content, icon="Note")
                a.set_colors(stroke=color)
                a.set_info(title=author, content=content, subject="folio-managed")
                set_annot_id(doc, a, aid)
                a.update()

        # Apply AcroForm values, keeping widgets editable & generating visual appearances (/AP)
        if form_values:
            # Ensure NeedAppearances is false once we regenerate concrete /AP streams for every updated widget
            updated_fields = set()
            for pno in range(len(doc)):
                page = doc[pno]
                for w in page.widgets() or []:
                    fname = w.field_name or ""
                    if fname not in form_values:
                        continue
                    val = form_values[fname]
                    if w.field_type == pymupdf.PDF_WIDGET_TYPE_CHECKBOX:
                        on_val = w.on_state() if hasattr(w, "on_state") else "Yes"
                        if on_val in (None, "", "Off"):
                            on_val = "Yes"
                        checked = val is True or str(val).lower() in ("true", "yes", "on", "1")
                        w.field_value = on_val if checked else "Off"
                    elif w.field_type in (
                        pymupdf.PDF_WIDGET_TYPE_TEXT,
                        pymupdf.PDF_WIDGET_TYPE_COMBOBOX,
                        pymupdf.PDF_WIDGET_TYPE_LISTBOX,
                        pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON,
                    ):
                        w.field_value = "" if val is None else str(val)
                    w.update()
                    updated_fields.add(fname)

            # Update root /AcroForm /NeedAppearances to false if present so viewers display our exact /AP
            try:
                catalog = doc.pdf_catalog()
                acro_ref = doc.xref_get_key(catalog, "AcroForm")
                if acro_ref and acro_ref[0] == "xref":
                    acro_xref = int(acro_ref[1].split()[0])
                    doc.xref_set_key(acro_xref, "NeedAppearances", "false")
            except Exception:
                pass
        else:
            updated_fields = set()

        atomic_save_doc(doc, output_path, password=password, garbage=3, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "annotationsWritten": len(annotations),
            "fieldsUpdated": sorted(updated_fields),
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_organize_pages(payload: dict[str, Any]) -> dict[str, Any]:
    """
    Reorders, duplicates, rotates, deletes, inserts, or extracts pages into a new PDF.
    Attempts to preserve internal links, outline bookmarks, and AcroForm widgets,
    and returns warnings for any lost links, collisions, or unsafe inputs.
    """
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    password = payload.get("password")
    # entries: [{ source: 'main' | path, pageIndex: int, rotationDelta: int }]
    entries = payload["entries"]
    force = bool(payload.get("force", False))

    src = open_doc(input_path, password)
    extra_docs: dict[str, pymupdf.Document] = {}
    out = pymupdf.open()
    warnings: list[str] = []

    try:
        sigs = count_signatures(src)
        if sigs and not force:
            return {
                "ok": False,
                "blocked": True,
                "error": "This PDF contains digital signatures. Reorganizing pages would invalidate signatures.",
                "warnings": [f"Signature field '{s['fieldName']}' on page {s['pageIndex']+1}" for s in sigs],
            }

        # Map (source_key, old_pno) -> list of new_pnos (first occurrence wins for links/TOC)
        first_new_page: dict[tuple[str, int], int] = {}
        orig_rotations: dict[tuple[str, int], int] = {}
        seen_field_names: set[str] = set()
        field_collisions = 0
        has_forms = any(list(src[p].widgets() or []) for p in range(len(src)))

        # Capture source outline & links before mutating
        src_toc = src.get_toc(simple=False)
        src_links: dict[int, list[dict[str, Any]]] = {}
        for pno in range(len(src)):
            src_links[pno] = src[pno].get_links()

        for new_idx, entry in enumerate(entries):
            source_key = str(entry.get("source", "main"))
            old_pno = int(entry["pageIndex"])
            rot_delta = int(entry.get("rotationDelta", 0)) % 360

            if source_key == "main":
                sdoc = src
            else:
                if source_key not in extra_docs:
                    extra_docs[source_key] = open_doc(source_key, entry.get("password"))
                sdoc = extra_docs[source_key]

            if old_pno < 0 or old_pno >= len(sdoc):
                warnings.append(f"Skipped out-of-range page index {old_pno + 1} from {source_key}.")
                continue

            if (source_key, old_pno) not in first_new_page:
                first_new_page[(source_key, old_pno)] = new_idx
                orig_rotations[(source_key, old_pno)] = int(sdoc[old_pno].rotation)
            else:
                # Duplicate page: check form field collisions
                for w in sdoc[old_pno].widgets() or []:
                    if w.field_name in seen_field_names:
                        field_collisions += 1

            for w in sdoc[old_pno].widgets() or []:
                if w.field_name:
                    seen_field_names.add(w.field_name)

            out.insert_pdf(sdoc, from_page=old_pno, to_page=old_pno, links=False, annots=True, widgets=True)
            target_page = out[-1]
            if rot_delta:
                target_page.set_rotation((int(target_page.rotation) + rot_delta) % 360)

        if len(out) == 0:
            raise ValueError("Cannot export a PDF with zero pages.")

        # Rename duplicate widget fields when pages were duplicated to prevent silent collisions
        if field_collisions > 0:
            name_counts: dict[str, int] = {}
            for pno in range(len(out)):
                for w in out[pno].widgets() or []:
                    if not w.field_name:
                        continue
                    c = name_counts.get(w.field_name, 0) + 1
                    name_counts[w.field_name] = c
                    if c > 1:
                        w.field_name = f"{w.field_name}_copy{c}"
                        w.update()
            warnings.append(f"Renamed {field_collisions} duplicated form field(s) to avoid field-name collisions.")

        # Remap internal links from main source pages (and transform link rects if page rotated!)
        lost_links = 0
        for new_idx, entry in enumerate(entries):
            if str(entry.get("source", "main")) != "main":
                continue
            old_pno = int(entry["pageIndex"])
            rot_delta = int(entry.get("rotationDelta", 0)) % 360
            dest_page = out[new_idx]
            old_page = src[old_pno]
            # Remove stale links inserted, then re-add remapped links
            for link in src_links.get(old_pno, []):
                kind = link.get("kind")
                if kind == pymupdf.LINK_GOTO:
                    target_old = link.get("page")
                    if ("main", target_old) not in first_new_page:
                        lost_links += 1
                        continue
                    target_new = first_new_page[("main", target_old)]
                    from_rect = pymupdf.Rect(link["from"])
                    if rot_delta:
                        # Map unrotated->rotated via derotation/rotation matrix diff
                        from_rect = from_rect * old_page.derotation_matrix * dest_page.rotation_matrix
                    dest_page.insert_link({
                        "kind": pymupdf.LINK_GOTO,
                        "from": from_rect,
                        "page": target_new,
                        "to": link.get("to") or pymupdf.Point(0, 0),
                    })
                elif kind == pymupdf.LINK_URI and link.get("uri"):
                    from_rect = pymupdf.Rect(link["from"])
                    if rot_delta:
                        from_rect = from_rect * old_page.derotation_matrix * dest_page.rotation_matrix
                    dest_page.insert_link({
                        "kind": pymupdf.LINK_URI,
                        "from": from_rect,
                        "uri": link["uri"],
                    })

        if lost_links > 0:
            warnings.append(f"{lost_links} internal link(s) pointed to deleted/excluded pages and were dropped.")

        # Remap outline bookmarks (TOC)
        new_toc = []
        lost_bookmarks = 0
        for row in src_toc:
            lvl, title, p1 = row[0], row[1], row[2]
            old_pno = p1 - 1
            if ("main", old_pno) in first_new_page:
                new_toc.append([lvl, title, first_new_page[("main", old_pno)] + 1])
            else:
                lost_bookmarks += 1
        if new_toc:
            # Ensure hierarchy starts at level 1
            if new_toc[0][0] != 1:
                shift = new_toc[0][0] - 1
                new_toc = [[max(1, r[0] - shift), r[1], r[2]] for r in new_toc]
            out.set_toc(new_toc)
        if lost_bookmarks > 0:
            warnings.append(f"{lost_bookmarks} bookmark(s) pointed to excluded pages and were dropped.")

        if has_forms:
            # Keep note if forms existed on moved pages
            warnings.append("Form fields were copied from source pages; verify tab order and values in a second viewer.")

        if is_doc_encrypted(src) and password:
            atomic_save_doc(
                out,
                output_path,
                garbage=4,
                deflate=True,
                encryption=pymupdf.PDF_ENCRYPT_AES_256,
                user_pw=password,
                owner_pw=password,
                permissions=int(src.permissions),
            )
            warnings.append("Preserved AES-256 encryption using the current open password.")
        else:
            atomic_save_doc(out, output_path, garbage=4, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "pageCount": len(out),
            "sizeBytes": os.path.getsize(output_path),
            "warnings": warnings,
        }
    finally:
        out.close()
        src.close()
        for ed in extra_docs.values():
            ed.close()


def cmd_split_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    input_path = payload["inputPath"]
    output_dir = payload["outputDir"]
    every_n = max(1, int(payload.get("everyNPages", 1)))
    password = payload.get("password")
    base_name = os.path.splitext(os.path.basename(input_path))[0]

    src = open_doc(input_path, password)
    try:
        os.makedirs(output_dir, exist_ok=True)
        outputs = []
        total = len(src)
        part = 1
        for start in range(0, total, every_n):
            end = min(total - 1, start + every_n - 1)
            chunk = pymupdf.open()
            try:
                chunk.insert_pdf(src, from_page=start, to_page=end, links=True, annots=True, widgets=True)
                out_path = os.path.join(output_dir, f"{base_name}_part{part}_p{start+1}-{end+1}.pdf")
                atomic_save_doc(chunk, out_path, garbage=3, deflate=True)
                outputs.append({"path": out_path, "pages": f"{start+1}-{end+1}", "sizeBytes": os.path.getsize(out_path)})
            finally:
                chunk.close()
            part += 1
        return {"ok": True, "files": outputs, "warnings": ["Internal links pointing outside a split chunk may become inactive."]}
    finally:
        src.close()


def cmd_combine_pdfs(payload: dict[str, Any]) -> dict[str, Any]:
    input_paths: list[str] = payload["inputPaths"]
    output_path: str = payload["outputPath"]
    out = pymupdf.open()
    warnings: list[str] = []
    toc: list[list[Any]] = []
    seen_fields: set[str] = set()
    collisions = 0

    try:
        for idx, p in enumerate(input_paths):
            s = pymupdf.open(p)
            try:
                if s.needs_pass:
                    warnings.append(f"Skipped encrypted file without password: {os.path.basename(p)}")
                    continue
                if count_signatures(s):
                    warnings.append(f"'{os.path.basename(p)}' had digital signatures; combined copy will not retain valid signatures.")
                start_page_1 = len(out) + 1
                toc.append([1, os.path.splitext(os.path.basename(p))[0], start_page_1])
                out.insert_pdf(s, links=True, annots=True, widgets=True)
                # Detect/rename form field collisions across combined files
                for pno in range(start_page_1 - 1, len(out)):
                    for w in out[pno].widgets() or []:
                        if not w.field_name:
                            continue
                        if w.field_name in seen_fields:
                            collisions += 1
                            w.field_name = f"{w.field_name}_doc{idx+1}"
                            w.update()
                        seen_fields.add(w.field_name)
            finally:
                s.close()
        if len(out) == 0:
            raise ValueError("No readable pages were combined.")
        if toc:
            out.set_toc(toc)
        if collisions:
            warnings.append(f"Renamed {collisions} colliding form field(s) across combined documents.")
        atomic_save_doc(out, output_path, garbage=4, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "pageCount": len(out),
            "sizeBytes": os.path.getsize(output_path),
            "warnings": warnings,
        }
    finally:
        out.close()


def cmd_images_to_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    image_paths: list[str] = payload["imagePaths"]
    output_path: str = payload["outputPath"]
    out = pymupdf.open()
    try:
        for img_path in image_paths:
            with Image.open(img_path) as im:
                rgb = im.convert("RGB")
                buf = io.BytesIO()
                rgb.save(buf, format="PNG")
                w_pt = rgb.width * 72.0 / 96.0
                h_pt = rgb.height * 72.0 / 96.0
                # Cap absurdly large pixel dimensions cleanly while preserving aspect ratio
                max_side = 792.0
                if max(w_pt, h_pt) > max_side:
                    scale = max_side / max(w_pt, h_pt)
                    w_pt *= scale
                    h_pt *= scale
                page = out.new_page(width=w_pt, height=h_pt)
                page.insert_image(pymupdf.Rect(0, 0, w_pt, h_pt), stream=buf.getvalue())
        if len(out) == 0:
            raise ValueError("No images selected.")
        atomic_save_doc(out, output_path, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "pageCount": len(out),
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        out.close()


def cmd_export_pngs(payload: dict[str, Any]) -> dict[str, Any]:
    input_path = payload["inputPath"]
    output_dir = payload["outputDir"]
    dpi = max(72, min(300, int(payload.get("dpi", 150))))
    pages_req = payload.get("pageIndices")  # optional 0-based list
    password = payload.get("password")
    base_name = os.path.splitext(os.path.basename(input_path))[0]

    doc = open_doc(input_path, password)
    try:
        os.makedirs(output_dir, exist_ok=True)
        indices = pages_req if pages_req else list(range(len(doc)))
        files = []
        zoom = dpi / 72.0
        for pno in indices:
            if pno < 0 or pno >= len(doc):
                continue
            pix = doc[pno].get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
            out_path = os.path.join(output_dir, f"{base_name}_page_{pno+1:03d}.png")
            pix.save(out_path)
            files.append({"path": out_path, "width": pix.width, "height": pix.height, "sizeBytes": os.path.getsize(out_path)})
        return {"ok": True, "files": files, "dpi": dpi}
    finally:
        doc.close()


def cmd_compress_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    preset = str(payload.get("preset", "balanced"))
    password = payload.get("password")
    before_bytes = os.path.getsize(input_path)

    preset_cfg = {
        "balanced": {"max_dim": 1800, "quality": 80},
        "smaller": {"max_dim": 1200, "quality": 62},
        "maximum": {"max_dim": 900, "quality": 45},
    }.get(preset, {"max_dim": 1800, "quality": 80})

    doc = open_doc(input_path, password)
    warnings: list[str] = []
    recompressed = 0
    try:
        if count_signatures(doc):
            warnings.append("Digital signatures were present and will be invalidated in the compressed copy.")

        seen_xrefs: set[int] = set()
        for pno in range(len(doc)):
            page = doc[pno]
            for img in page.get_images(full=True):
                xref = int(img[0])
                if xref in seen_xrefs:
                    continue
                seen_xrefs.add(xref)
                try:
                    info = doc.extract_image(xref)
                    if not info or not info.get("image"):
                        continue
                    im = Image.open(io.BytesIO(info["image"]))
                    if im.mode in ("RGBA", "LA", "P"):
                        # Skip images with transparency to avoid dark backgrounds
                        if im.mode == "P" and "transparency" in im.info:
                            continue
                        if im.mode in ("RGBA", "LA"):
                            continue
                    if im.mode != "RGB":
                        im = im.convert("RGB")
                    max_dim = preset_cfg["max_dim"]
                    if max(im.size) > max_dim:
                        im.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                    buf = io.BytesIO()
                    im.save(buf, format="JPEG", quality=preset_cfg["quality"], optimize=True)
                    new_bytes = buf.getvalue()
                    if len(new_bytes) < len(info["image"]):
                        page.replace_image(xref, stream=new_bytes)
                        recompressed += 1
                except Exception:
                    continue

        atomic_save_doc(doc, output_path, password=password, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True, clean=True)
        after_bytes = os.path.getsize(output_path)
        saved_pct = round(((before_bytes - after_bytes) / before_bytes) * 100.0, 1) if before_bytes > 0 else 0.0
        if after_bytes >= before_bytes:
            warnings.append("File was already tightly compressed; optimization could not shrink it further.")
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "beforeBytes": before_bytes,
            "afterBytes": after_bytes,
            "savedBytes": max(0, before_bytes - after_bytes),
            "savedPercent": saved_pct,
            "imagesRecompressed": recompressed,
            "warnings": warnings,
        }
    finally:
        doc.close()


def cmd_edit_text(payload: dict[str, Any]) -> dict[str, Any]:
    """
    True content-stream text replacement (NOT a white box overlay).
    Removes the original text operators via fill=None redaction so paper/background
    remains intact, then inserts selectable replacement text at the original baseline.
    """
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    page_index = int(payload["pageIndex"])
    bbox = payload["bbox"]  # [x0, y0, x1, y1]
    old_text = str(payload.get("oldText", ""))
    new_text = str(payload["newText"])
    font_size = float(payload.get("fontSize", 12.0))
    font_name_raw = str(payload.get("font", "helv"))
    flags = int(payload.get("flags", 0))
    color_hex = payload.get("color", "#000000")
    origin = payload.get("origin")  # [x, y]
    password = payload.get("password")

    doc = open_doc(input_path, password)
    warnings: list[str] = []
    try:
        if count_signatures(doc):
            return {
                "ok": False,
                "blocked": True,
                "error": "This PDF is digitally signed. Editing existing text would invalidate the signature.",
            }
        page = doc[page_index]
        target_rect = pymupdf.Rect(float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
        # Slightly pad vertically only enough to catch descenders/ascenders without grabbing neighboring lines
        redact_rect = pymupdf.Rect(target_rect.x0 - 0.5, target_rect.y0 - 0.5, target_rect.x1 + 0.5, target_rect.y1 + 0.5)

        if re.match(r"^[A-Z]{6}\+", font_name_raw):
            warnings.append(
                f"Original font '{font_name_raw}' is an embedded subset. Replacement uses the nearest standard PDF font ({map_pdf_font_name(font_name_raw, flags)}) for clean editing and selectability."
            )

        # True content-stream removal with fill=None (preserves cream paper / background / graphics!)
        page.add_redact_annot(redact_rect, fill=None)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_NONE,
            graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
            text=pymupdf.PDF_REDACT_TEXT_REMOVE,
        )

        chosen_font = map_pdf_font_name(font_name_raw, flags)
        matched_display, matched_path = v11.match_windows_font(font_name_raw, flags)
        rgb = hex_to_rgb01(color_hex, (0.0, 0.0, 0.0))
        if origin and len(origin) == 2:
            insert_pt = pymupdf.Point(float(origin[0]), float(origin[1]))
        else:
            insert_pt = pymupdf.Point(target_rect.x0, target_rect.y1 - font_size * 0.2)

        if matched_path:
            sys_fn = f"FolioSys_{re.sub(r'[^A-Za-z0-9]', '', matched_display or 'font')}"
            use_simple = all(ord(ch) <= 255 for ch in new_text)
            page.insert_font(fontname=sys_fn, fontfile=matched_path, set_simple=use_simple)
            page.insert_text(
                insert_pt,
                new_text,
                fontname=sys_fn,
                fontsize=font_size,
                color=rgb,
            )
            used_font_label = f"{matched_display} (system TTF)"
        else:
            page.insert_text(
                insert_pt,
                new_text,
                fontname=chosen_font,
                fontsize=font_size,
                color=rgb,
            )
            used_font_label = chosen_font

        atomic_save_doc(doc, output_path, password=password, garbage=4, deflate=True, clean=True)

        # Independently verify old text removed and replacement selectable!
        verify_doc = pymupdf.open(output_path)
        try:
            extracted = verify_doc[page_index].get_text("text")
            old_gone = (old_text.strip() == "") or (old_text.strip() not in extracted)
            new_present = new_text.strip() in extracted if new_text.strip() else True
        finally:
            verify_doc.close()

        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "usedFont": used_font_label,
            "matchedSystemFont": matched_display,
            "oldTextRemoved": old_gone,
            "newTextSelectable": new_present,
            "warnings": warnings,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_add_text(payload: dict[str, Any]) -> dict[str, Any]:
    """Explicitly separate 'Add text' action — places new selectable text without erasing existing content."""
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    page_index = int(payload["pageIndex"])
    x = float(payload["x"])
    y = float(payload["y"])
    text = str(payload["text"])
    font_size = float(payload.get("fontSize", 14.0))
    color_hex = payload.get("color", "#111827")
    font_family = str(payload.get("fontFamily", "helv"))
    password = payload.get("password")

    doc = open_doc(input_path, password)
    try:
        page = doc[page_index]
        rgb = hex_to_rgb01(color_hex, (0.07, 0.09, 0.15))
        allowed_fonts = {"helv", "hebo", "heit", "tiro", "tibo", "tiit", "cour", "cobo"}
        fname = font_family if font_family in allowed_fonts else "helv"
        page.insert_text(pymupdf.Point(x, y), text, fontname=fname, fontsize=font_size, color=rgb)
        atomic_save_doc(doc, output_path, password=password, garbage=3, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_replace_image(payload: dict[str, Any]) -> dict[str, Any]:
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    page_index = int(payload["pageIndex"])
    xref = int(payload["xref"])
    image_path = payload["imagePath"]
    password = payload.get("password")

    doc = open_doc(input_path, password)
    try:
        if count_signatures(doc):
            return {
                "ok": False,
                "blocked": True,
                "error": "This PDF is digitally signed. Replacing images would invalidate the signature.",
            }
        page = doc[page_index]
        page.replace_image(xref, filename=image_path)
        atomic_save_doc(doc, output_path, password=password, garbage=4, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "replacedXref": xref,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_ocr_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    """
    Runs offline Windows.Media.Ocr on raster pages and embeds an invisible,
    selectable, pixel-aligned PDF text layer (render_mode=3).
    Preserves pages that already contain useful searchable text.
    """
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    language = str(payload.get("language", "en-US"))
    skip_text_pages = bool(payload.get("skipTextPages", True))
    page_indices = payload.get("pageIndices")
    dpi = max(150, min(300, int(payload.get("dpi", 200))))
    password = payload.get("password")
    script_dir = os.path.dirname(os.path.abspath(__file__))
    env_ps1 = os.environ.get("FOLIO_WIN_OCR_PS1")
    win_ocr_ps1 = env_ps1 if env_ps1 and os.path.exists(env_ps1) else os.path.join(script_dir, "win_ocr.ps1")
    if not os.path.exists(win_ocr_ps1) and getattr(sys, "frozen", False):
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        win_ocr_ps1 = os.path.join(exe_dir, "win_ocr.ps1")

    doc = open_doc(input_path, password)
    tmp_dir = tempfile.mkdtemp(prefix="folio-ocr-")
    pages_ocrd = 0
    pages_preserved = 0
    total_words = 0
    warnings: list[str] = []

    try:
        indices = page_indices if page_indices else list(range(len(doc)))
        zoom = dpi / 72.0

        for pno in indices:
            if pno < 0 or pno >= len(doc):
                continue
            page = doc[pno]
            existing_text = page.get_text("text").strip()
            if skip_text_pages and len(existing_text) >= 20:
                pages_preserved += 1
                continue

            pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
            png_path = os.path.join(tmp_dir, f"p_{pno}.png")
            pix.save(png_path)

            proc = subprocess.run(
                [
                    "powershell",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    win_ocr_ps1,
                    "-ImagePath",
                    png_path,
                    "-LanguageTag",
                    language,
                ],
                capture_output=True,
                text=True,
                timeout=60,
            )
            if proc.returncode != 0:
                warnings.append(f"OCR failed on page {pno + 1}: {proc.stderr.strip() or proc.stdout.strip()}")
                continue

            res = json.loads(proc.stdout.strip())
            if not res.get("ok"):
                warnings.append(f"OCR error on page {pno + 1}: {res.get('error')}")
                continue

            img_w = float(res["width"] or pix.width)
            img_h = float(res["height"] or pix.height)
            sx = page.rect.width / img_w
            sy = page.rect.height / img_h

            words = res.get("words", [])
            helv_font = pymupdf.Font("helv")
            for w in words:
                txt = str(w.get("text", "")).strip()
                if not txt:
                    continue
                x0 = float(w["x"]) * sx
                y0 = float(w["y"]) * sy
                wh = max(4.0, float(w["h"]) * sy)
                ww = max(2.0, float(w["w"]) * sx)
                # Insert invisible searchable text horizontally morphed to match scanned word bbox width
                baseline_y = y0 + wh * 0.85
                fs = max(4.0, wh * 0.92)
                natural_w = max(0.5, float(helv_font.text_length(txt, fontsize=fs)))
                scale_x = max(0.45, min(2.4, ww / natural_w))
                morph_mat = pymupdf.Matrix(scale_x, 0, 0, 1, 0, 0)
                page.insert_text(
                    pymupdf.Point(x0, baseline_y),
                    txt,
                    fontname="helv",
                    fontsize=fs,
                    render_mode=3,  # invisible searchable text
                    morph=(pymupdf.Point(x0, baseline_y), morph_mat),
                )
                total_words += 1

            pages_ocrd += 1

        atomic_save_doc(doc, output_path, password=password, garbage=3, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "language": language,
            "pagesOcrd": pages_ocrd,
            "pagesPreserved": pages_preserved,
            "totalWordsAdded": total_words,
            "warnings": warnings,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()
        for fn in os.listdir(tmp_dir):
            try:
                os.remove(os.path.join(tmp_dir, fn))
            except OSError:
                pass
        try:
            os.rmdir(tmp_dir)
        except OSError:
            pass


def cmd_convert_docx(payload: dict[str, Any]) -> dict[str, Any]:
    from docx import Document as DocxDocument
    from docx.shared import Inches, Pt, RGBColor

    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    password = payload.get("password")

    def _font_family(raw_font: str, flags: int) -> str | None:
        matched, _ = v11.match_windows_font(raw_font, flags)
        if not matched:
            return None
        return re.sub(r"\s+(Bold Italic|Bold|Italic)$", "", matched).strip()

    def _add_styled_paragraph(container: Any, lines: list[dict[str, Any]], heading_level: int | None = None) -> None:
        p = container.add_heading(level=heading_level) if heading_level else container.add_paragraph()
        first_piece = True
        for ln in lines:
            spans = ln.get("spans", [])
            if not first_piece and any(sp.get("text", "").strip() for sp in spans):
                p.add_run(" ")
            for sp in spans:
                txt = sp.get("text", "")
                if not txt:
                    continue
                first_piece = False
                run = p.add_run(txt)
                flags = int(sp.get("flags", 0))
                raw_font = str(sp.get("font", ""))
                fam = _font_family(raw_font, flags)
                if fam:
                    run.font.name = fam
                if heading_level is None:
                    sz = float(sp.get("size", 11.0))
                    run.font.size = Pt(max(7.0, min(72.0, sz)))
                if (flags & 16) or "bold" in raw_font.lower():
                    run.bold = True
                if (flags & 2) or "italic" in raw_font.lower() or "oblique" in raw_font.lower():
                    run.italic = True
                col_int = int(sp.get("color", 0))
                r, g, b = (col_int >> 16) & 0xFF, (col_int >> 8) & 0xFF, col_int & 0xFF
                if (r, g, b) != (0, 0, 0):
                    run.font.color.rgb = RGBColor(r, g, b)

    doc = open_doc(input_path, password)
    out = DocxDocument()
    warnings: list[str] = []
    tables_count = 0

    try:
        for pno in range(len(doc)):
            page = doc[pno]
            if pno > 0:
                out.add_page_break()

            table_bboxes: list[pymupdf.Rect] = []
            try:
                finder = page.find_tables()
                for tbl in finder.tables:
                    rows = tbl.extract()
                    if rows and len(rows) > 0:
                        table_bboxes.append(pymupdf.Rect(tbl.bbox))
                        ncols = max(len(r) for r in rows)
                        dtbl = out.add_table(rows=len(rows), cols=ncols)
                        dtbl.style = "Table Grid"
                        for r_idx, row in enumerate(rows):
                            for c_idx, cell in enumerate(row):
                                if c_idx < ncols:
                                    c = dtbl.cell(r_idx, c_idx)
                                    c.text = "" if cell is None else str(cell).strip()
                                    if r_idx == 0 and c.paragraphs and c.paragraphs[0].runs:
                                        c.paragraphs[0].runs[0].bold = True
                        tables_count += 1
            except Exception:
                pass

            # Fallback: borderless X-coordinate column clustering when no grid tables were detected
            used_borderless = False
            if not table_bboxes:
                clustered = v11.cluster_borderless_rows(page)
                multi_rows = [r for r in clustered if len(r) >= 2]
                if len(multi_rows) >= 2:
                    used_borderless = True
                    # Flush single-row segments as paragraphs and contiguous multi-column rows as tables
                    idx = 0
                    while idx < len(clustered):
                        row = clustered[idx]
                        if len(row) >= 2:
                            group = []
                            while idx < len(clustered) and len(clustered[idx]) >= 2:
                                group.append(clustered[idx])
                                idx += 1
                            ncols = max(len(g) for g in group)
                            dtbl = out.add_table(rows=len(group), cols=ncols)
                            dtbl.style = "Table Grid"
                            for r_idx, g in enumerate(group):
                                for c_idx in range(ncols):
                                    c = dtbl.cell(r_idx, c_idx)
                                    c.text = g[c_idx] if c_idx < len(g) else ""
                                    if r_idx == 0 and c.paragraphs and c.paragraphs[0].runs:
                                        c.paragraphs[0].runs[0].bold = True
                            tables_count += 1
                        else:
                            txt = row[0].strip()
                            if txt:
                                out.add_paragraph(txt)
                            idx += 1
                    warnings.append(f"Page {pno + 1}: reconstructed {len(multi_rows)} borderless table row(s) via column clustering.")

            # Extract styled text blocks (or images if borderless fallback handled text)
            blocks = page.get_text("dict").get("blocks", [])
            blocks.sort(key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))

            for b in blocks:
                brect = pymupdf.Rect(b["bbox"])
                if b.get("type") == 0 and not used_borderless:
                    if any(brect.intersects(tr) and (brect & tr).get_area() > brect.get_area() * 0.5 for tr in table_bboxes):
                        continue
                    lines = b.get("lines", [])
                    full_txt = " ".join("".join(sp.get("text", "") for sp in ln.get("spans", [])).strip() for ln in lines).strip()
                    if not full_txt:
                        continue
                    max_size = max(
                        (float(sp.get("size", 11.0)) for ln in lines for sp in ln.get("spans", []) if sp.get("text", "").strip()),
                        default=11.0,
                    )
                    if max_size >= 18:
                        _add_styled_paragraph(out, lines, heading_level=1)
                    elif max_size >= 14:
                        _add_styled_paragraph(out, lines, heading_level=2)
                    else:
                        _add_styled_paragraph(out, lines)
                elif b.get("type") == 1 and b.get("image"):
                    try:
                        img_stream = io.BytesIO(b["image"])
                        width_in = min(6.2, max(1.0, brect.width / 72.0))
                        out.add_picture(img_stream, width=Inches(width_in))
                    except Exception:
                        warnings.append(f"Skipped unsupported embedded image on page {pno + 1}.")

        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        out.save(output_path)
        warnings.append("Complex multi-column or stylized layouts may differ from the original PDF.")
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "pagesConverted": len(doc),
            "tablesDetected": tables_count,
            "warnings": warnings,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_convert_pptx(payload: dict[str, Any]) -> dict[str, Any]:
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt

    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    password = payload.get("password")

    def _font_family(raw_font: str, flags: int) -> str | None:
        matched, _ = v11.match_windows_font(raw_font, flags)
        if not matched:
            return None
        return re.sub(r"\s+(Bold Italic|Bold|Italic)$", "", matched).strip()

    doc = open_doc(input_path, password)
    prs = Presentation()
    warnings: list[str] = []
    tables_count = 0

    try:
        if len(doc) > 0:
            r0 = doc[0].rect
            # Match first page aspect ratio cleanly
            prs.slide_width = Inches(10.0)
            prs.slide_height = Inches(max(5.0, min(14.0, 10.0 * (r0.height / max(1.0, r0.width)))))

        blank_layout = prs.slide_layouts[6]
        for pno in range(len(doc)):
            page = doc[pno]
            slide = prs.slides.add_slide(blank_layout)
            sx = prs.slide_width / max(1.0, page.rect.width)
            sy = prs.slide_height / max(1.0, page.rect.height)
            pt_scale = 10.0 * 72.0 / max(1.0, page.rect.width)

            table_bboxes: list[pymupdf.Rect] = []
            try:
                for tbl in page.find_tables().tables:
                    rows = tbl.extract()
                    if rows and len(rows) > 0:
                        tb = pymupdf.Rect(tbl.bbox)
                        table_bboxes.append(tb)
                        ncols = max(len(r) for r in rows)
                        shape = slide.shapes.add_table(
                            len(rows),
                            ncols,
                            int(tb.x0 * sx),
                            int(tb.y0 * sy),
                            int(max(100, tb.width * sx)),
                            int(max(100, tb.height * sy)),
                        )
                        for r_i, row in enumerate(rows):
                            for c_i, cell in enumerate(row):
                                if c_i < ncols:
                                    shape.table.cell(r_i, c_i).text = "" if cell is None else str(cell).strip()
                        tables_count += 1
            except Exception:
                pass

            for b in page.get_text("dict").get("blocks", []):
                brect = pymupdf.Rect(b["bbox"])
                if b.get("type") == 0:
                    if any(brect.intersects(tr) and (brect & tr).get_area() > brect.get_area() * 0.5 for tr in table_bboxes):
                        continue
                    valid_lines = [ln for ln in b.get("lines", []) if "".join(sp.get("text", "") for sp in ln.get("spans", [])).strip()]
                    if not valid_lines:
                        continue
                    tx = slide.shapes.add_textbox(
                        int(brect.x0 * sx),
                        int(brect.y0 * sy),
                        int(max(Inches(0.6), brect.width * sx * 1.08)),
                        int(max(Inches(0.3), brect.height * sy * 1.15)),
                    )
                    tf = tx.text_frame
                    tf.word_wrap = True
                    for l_idx, ln in enumerate(valid_lines):
                        p = tf.paragraphs[0] if l_idx == 0 else tf.add_paragraph()
                        for sp in ln.get("spans", []):
                            txt = sp.get("text", "")
                            if not txt:
                                continue
                            run = p.add_run()
                            run.text = txt
                            flags = int(sp.get("flags", 0))
                            raw_font = str(sp.get("font", ""))
                            fam = _font_family(raw_font, flags)
                            if fam:
                                run.font.name = fam
                            sz = float(sp.get("size", 11.0))
                            run.font.size = Pt(max(7.0, min(48.0, sz * pt_scale)))
                            if (flags & 16) or "bold" in raw_font.lower():
                                run.font.bold = True
                            if (flags & 2) or "italic" in raw_font.lower() or "oblique" in raw_font.lower():
                                run.font.italic = True
                            col_int = int(sp.get("color", 0))
                            r, g, b_col = (col_int >> 16) & 0xFF, (col_int >> 8) & 0xFF, col_int & 0xFF
                            run.font.color.rgb = RGBColor(r, g, b_col)
                elif b.get("type") == 1 and b.get("image"):
                    try:
                        slide.shapes.add_picture(
                            io.BytesIO(b["image"]),
                            int(brect.x0 * sx),
                            int(brect.y0 * sy),
                            int(max(Inches(0.2), brect.width * sx)),
                            int(max(Inches(0.2), brect.height * sy)),
                        )
                    except Exception:
                        pass

        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        prs.save(output_path)
        warnings.append("Fonts are mapped to matched Windows/PowerPoint fonts; verify exact slide wrapping.")
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "slidesCreated": len(doc),
            "tablesDetected": tables_count,
            "warnings": warnings,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_extract_xlsx_data(payload: dict[str, Any]) -> dict[str, Any]:
    """Extracts tables (and text fallback rows) for Node exceljs to produce real .xlsx files."""
    input_path = payload["inputPath"]
    password = payload.get("password")
    doc = open_doc(input_path, password)
    sheets: list[dict[str, Any]] = []
    warnings: list[str] = []
    tables_count = 0

    try:
        for pno in range(len(doc)):
            page = doc[pno]
            page_rows: list[list[str]] = []
            try:
                finder = page.find_tables()
                for t_idx, tbl in enumerate(finder.tables):
                    rows = tbl.extract()
                    if rows:
                        tables_count += 1
                        if t_idx > 0:
                            page_rows.append([])
                        for row in rows:
                            page_rows.append(["" if c is None else str(c).strip() for c in row])
            except Exception:
                pass
            if not page_rows:
                # Use X-coordinate column clustering for borderless tables (e.g., tide logs, invoices)
                clustered = v11.cluster_borderless_rows(page)
                if clustered:
                    page_rows.extend(clustered)
                    multi_cols = sum(1 for r in clustered if len(r) >= 2)
                    if multi_cols >= 2:
                        tables_count += 1
                        warnings.append(f"Page {pno + 1}: reconstructed {multi_cols} borderless table row(s) via column clustering.")
                    else:
                        warnings.append(f"Page {pno + 1}: no table grid detected; exported text lines.")
            sheets.append({"name": f"Page {pno + 1}"[:31], "rows": page_rows})
        return {"ok": True, "sheets": sheets, "tablesDetected": tables_count, "warnings": warnings}
    finally:
        doc.close()


def cmd_protect_pdf(payload: dict[str, Any]) -> dict[str, Any]:
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    current_password = payload.get("currentPassword")
    user_pw = str(payload.get("userPassword") or "")
    owner_pw = str(payload.get("ownerPassword") or "")
    perms_in = payload.get("permissions", {})

    if not user_pw and not owner_pw:
        raise ValueError("Provide an open password or a permissions password.")
    if not owner_pw:
        owner_pw = user_pw

    perm_flags = 0
    if perms_in.get("print", True):
        perm_flags |= pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_PRINT_HQ
    if perms_in.get("copy", True):
        perm_flags |= pymupdf.PDF_PERM_COPY | pymupdf.PDF_PERM_ACCESSIBILITY
    if perms_in.get("modify", False):
        perm_flags |= pymupdf.PDF_PERM_MODIFY
    if perms_in.get("annotate", False):
        perm_flags |= pymupdf.PDF_PERM_ANNOTATE | pymupdf.PDF_PERM_FORM

    doc = open_doc(input_path, current_password)
    try:
        atomic_save_doc(
            doc,
            output_path,
            encryption=pymupdf.PDF_ENCRYPT_AES_256,
            user_pw=user_pw,
            owner_pw=owner_pw,
            permissions=perm_flags,
            garbage=3,
            deflate=True,
        )
    finally:
        doc.close()

    # Independently verify encryption with pypdf
    reader = PdfReader(output_path)
    encrypted = bool(reader.is_encrypted)
    return {
        "ok": True,
        "outputPath": os.path.abspath(output_path),
        "encrypted": encrypted,
        "encryptionAlgorithm": "AES-256",
        "sizeBytes": os.path.getsize(output_path),
    }


def cmd_apply_redaction(payload: dict[str, Any]) -> dict[str, Any]:
    """
    True permanent redaction: removes underlying text tokens, overlapping image pixels,
    overlapping vector graphics, annotations inside redacted areas, document metadata/XMP,
    and scrubs prior revisions into a clean new export.
    Verifies independently with both PyMuPDF and pypdf that redacted terms are gone.
    """
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    regions = payload.get("regions", [])  # [{ pageIndex, rect: [x0,y0,x1,y1], label? }]
    terms: list[str] = [str(t) for t in payload.get("terms", []) if str(t).strip()]
    scrub_metadata = bool(payload.get("scrubMetadata", True))
    password = payload.get("password")

    if not regions and not terms:
        raise ValueError("Select at least one area or search term to redact.")

    doc = open_doc(input_path, password)
    warnings: list[str] = []
    redacted_boxes = 0
    terms_found: set[str] = set()

    try:
        if count_signatures(doc):
            warnings.append("Digital signatures were present and will be invalidated in the redacted export.")

        # Mark explicit rectangular regions
        for reg in regions:
            pno = int(reg["pageIndex"])
            if pno < 0 or pno >= len(doc):
                continue
            r = reg["rect"]
            rect = pymupdf.Rect(float(r[0]), float(r[1]), float(r[2]), float(r[3]))
            if rect.is_empty:
                continue
            label = str(reg.get("label") or "")
            doc[pno].add_redact_annot(rect, text=label, fill=(0, 0, 0), text_color=(1, 1, 1))
            redacted_boxes += 1

        # Mark all occurrences of specified text terms across the document
        for term in terms:
            for pno in range(len(doc)):
                hits = doc[pno].search_for(term)
                for h in hits:
                    terms_found.add(term)
                    doc[pno].add_redact_annot(h, text="", fill=(0, 0, 0))
                    redacted_boxes += 1

        if redacted_boxes == 0:
            raise ValueError("No matching areas or text occurrences were found to redact.")

        # Apply true redactions removing text, image pixels, and touching vector art!
        for pno in range(len(doc)):
            page = doc[pno]
            page.apply_redactions(
                images=pymupdf.PDF_REDACT_IMAGE_REMOVE,
                graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED,
                text=pymupdf.PDF_REDACT_TEXT_REMOVE,
            )
            # Also remove any comments/widgets fully or partially overlapping redaction boxes
            for a in list(page.annots() or []):
                for reg in regions:
                    if int(reg["pageIndex"]) == pno:
                        rr = pymupdf.Rect(*[float(v) for v in reg["rect"]])
                        if a.rect.intersects(rr):
                            page.delete_annot(a)
                            break

        if scrub_metadata:
            doc.set_metadata({})
            try:
                doc.del_xml_metadata()
            except Exception:
                pass
            try:
                # Scrub OCG/hidden layer references when empty or requested
                doc.scrub(
                    metadata=True,
                    xml_metadata=True,
                    javascript=True,
                    attached_files=True,
                    thumbnails=True,
                    reset_responses=True,
                )
            except Exception:
                pass

        # Save clean fresh revision (garbage=4 eliminates prior incremental revisions!)
        atomic_save_doc(doc, output_path, password=password, garbage=4, deflate=True, clean=True, linear=False)
    finally:
        doc.close()

    # Independent dual-parser verification (PyMuPDF + pypdf)
    leaks: list[str] = []
    if terms:
        vdoc = pymupdf.open(output_path)
        try:
            full_mupdf = "\n".join(vdoc[i].get_text("text") for i in range(len(vdoc)))
        finally:
            vdoc.close()

        reader = PdfReader(output_path)
        full_pypdf = "\n".join((p.extract_text() or "") for p in reader.pages)

        for t in terms:
            if t.lower() in full_mupdf.lower() or t.lower() in full_pypdf.lower():
                leaks.append(t)

    verified = len(leaks) == 0
    if not verified:
        warnings.append(f"VERIFICATION FAILED: term(s) still detected in extracted text: {', '.join(leaks)}")

    return {
        "ok": True,
        "outputPath": os.path.abspath(output_path),
        "redactedCount": redacted_boxes,
        "metadataScrubbed": scrub_metadata,
        "verified": verified,
        "leakedTerms": leaks,
        "warnings": warnings,
        "sizeBytes": os.path.getsize(output_path),
    }


def cmd_sign_visual(payload: dict[str, Any]) -> dict[str, Any]:
    """Places a visual signature stamp image only — NOT a cryptographic certificate signature."""
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    page_index = int(payload["pageIndex"])
    rect = payload["rect"]  # [x0, y0, x1, y1]
    image_data_url = str(payload["imageDataUrl"])
    caption = str(payload.get("caption") or "")
    password = payload.get("password")

    b64 = image_data_url.split(",", 1)[-1]
    img_bytes = base64.b64decode(b64)

    doc = open_doc(input_path, password)
    try:
        page = doc[page_index]
        r = pymupdf.Rect(float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3]))
        img_rect = pymupdf.Rect(r.x0, r.y0, r.x1, r.y1 - (12 if caption else 0))
        page.insert_image(img_rect, stream=img_bytes, keep_proportion=True)
        if caption:
            page.insert_text(
                pymupdf.Point(r.x0, r.y1 - 2),
                caption,
                fontname="helv",
                fontsize=8,
                color=(0.3, 0.35, 0.42),
            )
        atomic_save_doc(doc, output_path, password=password, garbage=3, deflate=True)
        return {
            "ok": True,
            "kind": "visual-only",
            "outputPath": os.path.abspath(output_path),
            "note": "Visual signature image placed. This is NOT a cryptographically verified digital signature.",
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_create_test_cert(payload: dict[str, Any]) -> dict[str, Any]:
    """Creates a self-signed X.509 certificate + key saved as PKCS#12 (.p12) for local development/testing."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    output_path = payload["outputPath"]
    common_name = str(payload.get("commonName") or "Folio Test Signer").strip()
    cert_password = str(payload.get("certPassword") or "")
    if not cert_password:
        raise ValueError("A password is required to protect the PKCS#12 signing identity.")

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, common_name),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Folio PDF Local Test Identity"),
    ])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=True,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(key, hashes.SHA256())
    )

    p12_bytes = pkcs12.serialize_key_and_certificates(
        name=common_name.encode("utf-8"),
        key=key,
        cert=cert,
        cas=None,
        encryption_algorithm=serialization.BestAvailableEncryption(cert_password.encode("utf-8")),
    )
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with open(output_path, "wb") as f:
        f.write(p12_bytes)

    return {
        "ok": True,
        "outputPath": os.path.abspath(output_path),
        "commonName": common_name,
        "serialHex": format(cert.serial_number, "x"),
        "validUntil": cert.not_valid_after_utc.isoformat(),
        "note": "Self-signed test identity created. Recipients will see an untrusted issuer warning until trusted.",
    }


def cmd_sign_certificate(payload: dict[str, Any]) -> dict[str, Any]:
    """
    Applies a real ISO 32000-1 detached PKCS#7 / CMS signature over exact PDF /ByteRange bytes
    using a PKCS#12 (.p12/.pfx) certificate, saved incrementally to a new file.
    """
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.serialization import pkcs12, pkcs7

    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    p12_path = payload["p12Path"]
    cert_password = str(payload.get("certPassword") or "")
    pdf_password = payload.get("pdfPassword")
    page_index = int(payload.get("pageIndex", 0))
    rect = payload.get("rect", [46, 620, 260, 678])
    reason = str(payload.get("reason") or "Document signed with Folio PDF")
    location = str(payload.get("location") or "")

    with open(p12_path, "rb") as f:
        p12_bytes = f.read()
    private_key, cert, additional_certs = pkcs12.load_key_and_certificates(
        p12_bytes, cert_password.encode("utf-8") if cert_password else None
    )
    if private_key is None or cert is None:
        raise ValueError("PKCS#12 file does not contain both a private key and certificate.")

    cn_attr = cert.subject.get_attributes_for_oid(
        __import__("cryptography.x509.oid", fromlist=["NameOID"]).NameOID.COMMON_NAME
    )
    signer_cn = cn_attr[0].value if cn_attr else "Certificate Signer"
    now_utc = datetime.datetime.now(datetime.timezone.utc)
    pdf_date = now_utc.strftime("D:%Y%m%d%H%M%S+00'00'")

    # Step 1: Prepare unsigned PDF containing visible signature appearance + AcroForm /Sig widget
    doc = open_doc(input_path, pdf_password)
    try:
        page = doc[page_index]
        r = pymupdf.Rect(float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3]))
        # Draw subtle visible signature box right on appearance
        shape = page.new_shape()
        shape.draw_rect(r)
        shape.finish(color=(0.12, 0.25, 0.42), fill=(0.95, 0.97, 1.0), width=0.8)
        shape.commit()
        page.insert_text(pymupdf.Point(r.x0 + 8, r.y0 + 16), f"Digitally signed by {signer_cn}", fontname="hebo", fontsize=8.5, color=(0.08, 0.16, 0.28))
        page.insert_text(pymupdf.Point(r.x0 + 8, r.y0 + 29), f"Date: {now_utc.strftime('%Y-%m-%d %H:%M UTC')}", fontname="helv", fontsize=7.5, color=(0.25, 0.3, 0.38))
        if reason:
            page.insert_text(pymupdf.Point(r.x0 + 8, r.y0 + 41), f"Reason: {reason[:42]}", fontname="helv", fontsize=7.0, color=(0.3, 0.35, 0.42))

        sig_contents_len = 16384  # hex chars (8192 raw CMS bytes)
        placeholder_hex = "0" * sig_contents_len
        sig_xref = doc.get_new_xref()
        reason_esc = reason.replace("(", "\\(").replace(")", "\\)")
        loc_esc = location.replace("(", "\\(").replace(")", "\\)")
        name_esc = signer_cn.replace("(", "\\(").replace(")", "\\)")
        br_sentinel = "/ByteRange [1111111111 2222222222 3333333333 4444444444]"
        doc.update_object(
            sig_xref,
            f"<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached "
            f"/Name ({name_esc}) /M ({pdf_date}) /Reason ({reason_esc}) /Location ({loc_esc}) "
            f"{br_sentinel} "
            f"/Contents <{placeholder_hex}> >>",
        )

        # Create signature widget field pointing to /V sig_xref
        field_name = f"FolioSig_{int(now_utc.timestamp())}"
        w = pymupdf.Widget()
        w.field_type = pymupdf.PDF_WIDGET_TYPE_SIGNATURE
        w.field_name = field_name
        w.rect = r
        annot = page.add_widget(w)
        doc.xref_set_key(annot.xref, "V", f"{sig_xref} 0 R")
        doc.xref_set_key(annot.xref, "P", f"{page.xref} 0 R")
        doc.xref_set_key(annot.xref, "F", "132")  # Print | Locked

        # Ensure /AcroForm /SigFlags 3 (SignaturesExist | AppendOnly)
        catalog = doc.pdf_catalog()
        acro_ref = doc.xref_get_key(catalog, "AcroForm")
        if acro_ref and acro_ref[0] == "xref":
            acro_xref = int(acro_ref[1].split()[0])
            doc.xref_set_key(acro_xref, "SigFlags", "3")

        raw_buf = doc.tobytes(garbage=0, deflate=True, clean=False)
    finally:
        doc.close()

    # Step 2: Locate exact /ByteRange and /Contents <placeholder> offsets in serialized bytes
    ph_bytes = f"<{placeholder_hex}>".encode("ascii")
    contents_pos = raw_buf.find(ph_bytes)
    if contents_pos == -1:
        raise RuntimeError("Could not locate signature placeholder in PDF stream.")
    contents_end = contents_pos + len(ph_bytes)

    br_match = re.search(rb"/ByteRange\s*\[\s*1111111111\s+2222222222\s+3333333333\s+4444444444\s*\]", raw_buf)
    if not br_match:
        raise RuntimeError("Could not locate ByteRange sentinel in PDF stream.")
    br_pos = br_match.start()
    br_token = br_match.group(0)

    r1_start = 0
    r1_len = contents_pos
    r2_start = contents_end
    r2_len = len(raw_buf) - contents_end

    # Pad with trailing spaces so exact byte length matches the matched sentinel token
    br_formatted = f"/ByteRange[{r1_start:010d} {r1_len:010d} {r2_start:010d} {r2_len:010d}]".encode("ascii")
    if len(br_formatted) < len(br_token):
        br_formatted = f"/ByteRange [{r1_start:010d} {r1_len:010d} {r2_start:010d} {r2_len:010d}]".encode("ascii").ljust(len(br_token), b" ")
    if len(br_formatted) != len(br_token):
        raise RuntimeError("ByteRange replacement length mismatch.")

    patched = bytearray(raw_buf)
    patched[br_pos : br_pos + len(br_token)] = br_formatted

    # Step 3: Sign exact concatenated ByteRange bytes with PKCS#7/CMS detached signature
    signed_data = bytes(patched[r1_start : r1_start + r1_len]) + bytes(patched[r2_start : r2_start + r2_len])
    cms_builder = (
        pkcs7.PKCS7SignatureBuilder()
        .set_data(signed_data)
        .add_signer(cert, private_key, hashes.SHA256())
    )
    if additional_certs:
        for ac in additional_certs:
            cms_builder = cms_builder.add_certificate(ac)

    cms_der = cms_builder.sign(
        serialization.Encoding.DER,
        [pkcs7.PKCS7Options.DetachedSignature, pkcs7.PKCS7Options.Binary],
    )
    cms_hex = cms_der.hex().upper()
    if len(cms_hex) > sig_contents_len:
        raise RuntimeError("Generated CMS signature exceeded reserved placeholder size.")
    padded_hex = cms_hex.ljust(sig_contents_len, "0")
    patched[contents_pos : contents_end] = f"<{padded_hex}>".encode("ascii")

    atomic_save_bytes(output_path, bytes(patched))

    return {
        "ok": True,
        "kind": "certificate-pkcs7",
        "outputPath": os.path.abspath(output_path),
        "fieldName": field_name,
        "signerCommonName": signer_cn,
        "cmsBytes": len(cms_der),
        "byteRange": [r1_start, r1_len, r2_start, r2_len],
        "sizeBytes": len(patched),
        "note": "Signed cryptographically with PKCS#7/CMS. Any subsequent modification to the PDF bytes will invalidate this signature.",
    }


def _der_read_tlv(data: bytes, offset: int) -> tuple[int, int, int, int]:
    """Reads one ASN.1 DER TLV header returning (tag, header_start, content_start, end)."""
    tag = data[offset]
    idx = offset + 1
    length = data[idx]
    idx += 1
    if length & 0x80:
        nbytes = length & 0x7F
        length = int.from_bytes(data[idx : idx + nbytes], "big")
        idx += nbytes
    return tag, offset, idx, idx + length


def _der_children(data: bytes, start: int, end: int) -> list[tuple[int, int, int, int]]:
    out = []
    pos = start
    while pos < end:
        item = _der_read_tlv(data, pos)
        out.append(item)
        pos = item[3]
    return out


def _verify_cms_rsa_or_ec(cms_der: bytes, signed_data: bytes, cert: Any) -> tuple[bool, bool, str]:
    """
    Pure-Python DER verification of CMS SignedData SignerInfo:
      - confirms SHA-256(signed_data) matches SignerInfo's messageDigest attribute
      - confirms the embedded certificate's public key cryptographically verifies the signature bytes
    Returns (digest_ok, crypto_sig_ok, detail).
    """
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa

    OID_MSG_DIGEST = bytes.fromhex("2a864886f70d010904")
    digest_h = hashes.Hash(hashes.SHA256())
    digest_h.update(signed_data)
    expected_digest = digest_h.finalize()

    # ContentInfo SEQUENCE -> [version? / oid, [0] EXPLICIT SignedData]
    ci = _der_read_tlv(cms_der, 0)
    ci_kids = _der_children(cms_der, ci[2], ci[3])
    sd_wrap = ci_kids[1]
    sd_seq = _der_read_tlv(cms_der, sd_wrap[2])
    sd_kids = _der_children(cms_der, sd_seq[2], sd_seq[3])
    # signerInfos is the last SET in SignedData
    signer_infos_set = sd_kids[-1]
    si_kids = _der_children(cms_der, signer_infos_set[2], signer_infos_set[3])
    if not si_kids:
        return False, False, "No SignerInfo found in CMS structure."
    si = si_kids[0]
    si_fields = _der_children(cms_der, si[2], si[3])

    signed_attrs_tlv = None
    sig_octets_tlv = None
    for f in si_fields:
        if f[0] == 0xA0:  # [0] IMPLICIT signedAttrs
            signed_attrs_tlv = f
        elif f[0] == 0x04:  # signature OCTET STRING
            sig_octets_tlv = f

    if not sig_octets_tlv:
        return False, False, "Missing signature bytes in CMS SignerInfo."

    sig_bytes = cms_der[sig_octets_tlv[2] : sig_octets_tlv[3]]
    pub = cert.public_key()

    if signed_attrs_tlv is not None:
        # Locate messageDigest attribute (1.2.840.113549.1.9.4) inside signedAttrs
        found_digest = None
        for attr in _der_children(cms_der, signed_attrs_tlv[2], signed_attrs_tlv[3]):
            akids = _der_children(cms_der, attr[2], attr[3])
            if len(akids) >= 2 and akids[0][0] == 0x06 and cms_der[akids[0][2] : akids[0][3]] == OID_MSG_DIGEST:
                val_set = akids[1]
                octs = _der_children(cms_der, val_set[2], val_set[3])
                if octs and octs[0][0] == 0x04:
                    found_digest = cms_der[octs[0][2] : octs[0][3]]
        digest_ok = found_digest == expected_digest
        # Per RFC 5652 §5.4: replace IMPLICIT [0] tag (0xA0) with SET tag (0x31) before verifying
        verify_payload = b"\x31" + cms_der[signed_attrs_tlv[1] + 1 : signed_attrs_tlv[3]]
    else:
        digest_ok = True
        verify_payload = signed_data

    crypto_ok = False
    try:
        if isinstance(pub, rsa.RSAPublicKey):
            pub.verify(sig_bytes, verify_payload, padding.PKCS1v15(), hashes.SHA256())
            crypto_ok = True
        elif isinstance(pub, ec.EllipticCurvePublicKey):
            pub.verify(sig_bytes, verify_payload, ec.ECDSA(hashes.SHA256()))
            crypto_ok = True
        else:
            return digest_ok, False, "Unsupported public key type in signer certificate."
    except Exception:
        crypto_ok = False

    if not digest_ok:
        return False, crypto_ok, "Document bytes do not match the signed SHA-256 digest (modified after signing)."
    if not crypto_ok:
        return True, False, "Cryptographic signature bytes failed public-key verification (signature corrupted or forged)."
    return True, True, "ByteRange SHA-256 digest and RSA/ECDSA signature verified against embedded certificate (public CA chain trust checked separately)."


def cmd_verify_signatures(payload: dict[str, Any]) -> dict[str, Any]:
    """Independently parses /ByteRange and PKCS#7/CMS signatures and checks cryptographic integrity."""
    from cryptography.hazmat.primitives.serialization import pkcs7 as crypto_pkcs7
    from cryptography.x509.oid import NameOID

    input_path = payload["inputPath"]
    password = payload.get("password")
    with open(input_path, "rb") as f:
        pdf_bytes = f.read()

    reader = PdfReader(input_path)
    if reader.is_encrypted and password:
        reader.decrypt(password)
    fields = reader.get_fields() or {}
    results = []

    for fname, field in fields.items():
        if field.get("/FT") != "/Sig":
            continue
        v = field.get("/V")
        if not v:
            results.append({"fieldName": fname, "signed": False, "valid": False, "reason": "Empty signature field."})
            continue
        v_obj = v.get_object() if hasattr(v, "get_object") else v
        br = v_obj.get("/ByteRange")
        contents = v_obj.get("/Contents")
        if not br or len(br) != 4 or not contents:
            results.append({"fieldName": fname, "signed": False, "valid": False, "reason": "Missing ByteRange or Contents."})
            continue

        r0, l0, r1, l1 = [int(x) for x in br]
        covers_whole = (r0 == 0 and r1 + l1 == len(pdf_bytes))
        signed_data = pdf_bytes[r0 : r0 + l0] + pdf_bytes[r1 : r1 + l1]
        cms_der = bytes(contents).rstrip(b"\x00") if isinstance(contents, (bytes, bytearray)) else bytes.fromhex(str(contents)).rstrip(b"\x00")

        info: dict[str, Any] = {
            "fieldName": fname,
            "signed": True,
            "signerName": str(v_obj.get("/Name", "")),
            "signingTime": str(v_obj.get("/M", "")),
            "reason": str(v_obj.get("/Reason", "")),
            "coversWholeFile": covers_whole,
            "byteRange": [r0, l0, r1, l1],
        }

        try:
            certs = crypto_pkcs7.load_der_pkcs7_certificates(cms_der)
            cert = certs[0] if certs else None
            if cert is None:
                info.update({"valid": False, "integrityIntact": False, "error": "No signer certificate embedded in signature."})
            else:
                cn = cert.subject.get_attributes_for_oid(NameOID.COMMON_NAME)
                icn = cert.issuer.get_attributes_for_oid(NameOID.COMMON_NAME)
                info["subjectCN"] = cn[0].value if cn else ""
                info["issuerCN"] = icn[0].value if icn else ""
                info["selfSigned"] = cert.subject == cert.issuer
                info["validFrom"] = cert.not_valid_before_utc.isoformat()
                info["validTo"] = cert.not_valid_after_utc.isoformat()

                digest_ok, crypto_ok, detail = _verify_cms_rsa_or_ec(cms_der, signed_data, cert)
                info["digestMatches"] = digest_ok
                info["cryptoVerified"] = crypto_ok
                trusted_root, trust_detail = v11.check_windows_root_trust(cert)
                info["trustedByWindowsRoot"] = trusted_root
                info["integrityIntact"] = bool(digest_ok and crypto_ok and covers_whole)
                info["valid"] = bool(digest_ok and crypto_ok and covers_whole)
                info["trustStatus"] = trust_detail
                if not covers_whole and digest_ok and crypto_ok:
                    info["reasonDetail"] = "ByteRange does not cover the entire file (incremental updates exist after signing)."
                else:
                    info["reasonDetail"] = detail
        except Exception as exc:
            info.update({"valid": False, "integrityIntact": False, "error": str(exc)})

        results.append(info)

    return {"ok": True, "signatureCount": len(results), "signatures": results}


def cmd_ping(_payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "ok": True,
        "engine": "PyMuPDF",
        "pymupdfVersion": pymupdf.__version__,
        "frozen": bool(getattr(sys, "frozen", False)),
    }


def cmd_edit_block(payload: dict[str, Any]) -> dict[str, Any]:
    """Multi-line paragraph reflow editing using matched Windows system TTF font and fill=None removal."""
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    page_index = int(payload["pageIndex"])
    bbox = payload["bbox"]
    old_text = str(payload.get("oldText", ""))
    new_text = str(payload["newText"])
    font_size = float(payload.get("fontSize", 11.0))
    font_name_raw = str(payload.get("font", "helv"))
    flags = int(payload.get("flags", 0))
    color_hex = payload.get("color", "#000000")
    align = int(payload.get("align", 0))  # 0=left, 1=center, 2=right, 3=justify
    password = payload.get("password")

    doc = open_doc(input_path, password)
    warnings: list[str] = []
    try:
        if count_signatures(doc):
            return {"ok": False, "blocked": True, "error": "This PDF is digitally signed. Editing would invalidate the signature."}
        page = doc[page_index]
        target_rect = pymupdf.Rect(float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
        redact_rect = pymupdf.Rect(target_rect.x0 - 0.5, target_rect.y0 - 0.5, target_rect.x1 + 0.5, target_rect.y1 + 0.5)
        page.add_redact_annot(redact_rect, fill=None)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_NONE,
            graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
            text=pymupdf.PDF_REDACT_TEXT_REMOVE,
        )

        # Give textbox modest extra vertical room to accommodate reflow without clipping descenders
        box_rect = pymupdf.Rect(target_rect.x0, target_rect.y0, min(page.rect.width - 12, target_rect.x1 + 2), min(page.rect.height - 12, target_rect.y1 + max(24.0, font_size * 1.8)))
        matched_display, matched_path = v11.match_windows_font(font_name_raw, flags)
        chosen_font = map_pdf_font_name(font_name_raw, flags)
        rgb = hex_to_rgb01(color_hex, (0.0, 0.0, 0.0))

        rc = -1.0
        final_size = font_size
        font_label = f"{matched_display} (system TTF)" if matched_path else chosen_font
        sys_fn = f"FolioBlk_{re.sub(r'[^A-Za-z0-9]', '', matched_display or 'font')}"
        if matched_path:
            use_simple = all(ord(ch) <= 255 for ch in new_text)
            page.insert_font(fontname=sys_fn, fontfile=matched_path, set_simple=use_simple)
        for attempt_scale in (1.0, 0.92, 0.85):
            final_size = round(font_size * attempt_scale, 2)
            kwargs: dict[str, Any] = {"fontsize": final_size, "color": rgb, "align": align}
            kwargs["fontname"] = sys_fn if matched_path else chosen_font
            rc = float(page.insert_textbox(box_rect, new_text, **kwargs))
            if rc >= 0:
                if attempt_scale < 1.0:
                    warnings.append(f"Auto-scaled replacement text slightly to {final_size} pt to fit paragraph box cleanly.")
                break
        if rc < 0:
            warnings.append("Replacement text overflowed the paragraph box; expand or shorten the text.")

        atomic_save_doc(doc, output_path, password=password, garbage=4, deflate=True, clean=True)

        verify_doc = pymupdf.open(output_path)
        try:
            extracted = verify_doc[page_index].get_text("text")
            first_line = old_text.splitlines()[0].strip() if old_text.strip() else ""
            old_gone = (not first_line) or (first_line not in extracted)
            check_snippet = new_text.strip().split()[0] if new_text.strip() else ""
            new_present = (not check_snippet) or (check_snippet in extracted)
        finally:
            verify_doc.close()

        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "usedFont": font_label,
            "matchedSystemFont": matched_display,
            "oldTextRemoved": old_gone,
            "newTextSelectable": new_present,
            "warnings": warnings,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_apply_form_changes(payload: dict[str, Any]) -> dict[str, Any]:
    """Visual Form Builder ('Prepare a Form'): adds/deletes real AcroForm widgets and saves cleanly."""
    input_path = payload["inputPath"]
    output_path = payload["outputPath"]
    password = payload.get("password")
    added_fields = payload.get("addedFields", [])
    deleted_names = set(payload.get("deletedFieldNames", []))

    doc = open_doc(input_path, password)
    try:
        if count_signatures(doc):
            return {"ok": False, "blocked": True, "error": "This PDF is digitally signed. Modifying form fields would invalidate signatures."}

        removed = 0
        if deleted_names:
            for pno in range(len(doc)):
                page = doc[pno]
                for w in list(page.widgets() or []):
                    if (w.field_name or "") in deleted_names:
                        page.delete_widget(w)
                        removed += 1

        created = 0
        for fld in added_fields:
            pno = int(fld["pageIndex"])
            if pno < 0 or pno >= len(doc):
                continue
            page = doc[pno]
            r = fld["rect"]
            ftype = str(fld.get("fieldType", "text"))
            fname = str(fld.get("fieldName") or f"field_{created + 1}").strip()
            default_val = str(fld.get("defaultValue") or "")

            w = pymupdf.Widget()
            w.rect = pymupdf.Rect(float(r[0]), float(r[1]), float(r[2]), float(r[3]))
            w.field_name = fname
            w.border_color = (0.22, 0.34, 0.54)
            w.border_width = 0.9
            w.fill_color = (0.93, 0.95, 1.0)
            w.text_fontsize = float(fld.get("fontSize", 11.0))

            if ftype == "checkbox":
                w.field_type = pymupdf.PDF_WIDGET_TYPE_CHECKBOX
                w.field_value = "Yes" if default_val.lower() in ("true", "yes", "on", "1") else "Off"
            elif ftype == "dropdown":
                w.field_type = pymupdf.PDF_WIDGET_TYPE_COMBOBOX
                opts = [str(o) for o in (fld.get("options") or []) if str(o).strip()]
                w.choice_values = opts or ["Option 1", "Option 2"]
                w.field_value = default_val if default_val else w.choice_values[0]
            else:
                w.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
                if ftype == "multiline":
                    w.field_flags |= pymupdf.PDF_TX_FIELD_IS_MULTILINE
                w.field_value = default_val

            if fld.get("readOnly"):
                w.field_flags |= pymupdf.PDF_FIELD_IS_READ_ONLY
            if fld.get("required"):
                w.field_flags |= pymupdf.PDF_FIELD_IS_REQUIRED

            page.add_widget(w)
            created += 1

        atomic_save_doc(doc, output_path, password=password, garbage=3, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(output_path),
            "createdCount": created,
            "removedCount": removed,
            "sizeBytes": os.path.getsize(output_path),
        }
    finally:
        doc.close()


def cmd_apply_stamp(payload: dict[str, Any]) -> dict[str, Any]:
    doc = open_doc(payload["inputPath"], payload.get("password"))
    try:
        if count_signatures(doc):
            return {"ok": False, "blocked": True, "error": "This PDF is digitally signed. Adding watermarks/headers would invalidate signatures."}
        meta = v11.apply_stamp_to_doc(doc, payload, hex_to_rgb01)
        atomic_save_doc(doc, payload["outputPath"], password=payload.get("password"), garbage=3, deflate=True)
        return {
            "ok": True,
            "outputPath": os.path.abspath(payload["outputPath"]),
            **meta,
            "sizeBytes": os.path.getsize(payload["outputPath"]),
        }
    finally:
        doc.close()


def cmd_scan_patterns(payload: dict[str, Any]) -> dict[str, Any]:
    doc = open_doc(payload["inputPath"], payload.get("password"))
    try:
        kinds = payload.get("kinds") or ["email", "phone", "ssn", "card"]
        hits = v11.scan_sensitive_patterns(doc, [str(k) for k in kinds])
        return {"ok": True, "count": len(hits), "hits": hits}
    finally:
        doc.close()


def cmd_preflight_audit(payload: dict[str, Any]) -> dict[str, Any]:
    doc = open_doc(payload["inputPath"], payload.get("password"))
    try:
        sigs = count_signatures(doc)
        report = v11.run_preflight_audit(doc, sigs)
        return {"ok": True, **report}
    finally:
        doc.close()


def cmd_fix_metadata(payload: dict[str, Any]) -> dict[str, Any]:
    doc = open_doc(payload["inputPath"], payload.get("password"))
    try:
        meta = dict(doc.metadata or {})
        for k in ("title", "author", "subject", "keywords"):
            if k in payload and payload[k] is not None:
                meta[k] = str(payload[k])
        doc.set_metadata(meta)
        lang = str(payload.get("language") or "").strip()
        if lang:
            safe_lang = lang.replace("(", "").replace(")", "")
            doc.xref_set_key(doc.pdf_catalog(), "Lang", f"({safe_lang})")
        atomic_save_doc(doc, payload["outputPath"], password=payload.get("password"), garbage=3, deflate=True)
        return {"ok": True, "outputPath": os.path.abspath(payload["outputPath"]), "sizeBytes": os.path.getsize(payload["outputPath"])}
    finally:
        doc.close()


HANDLERS = {
    "ping": cmd_ping,
    "inspect": cmd_inspect,
    "save_edits": cmd_save_edits,
    "organize_pages": cmd_organize_pages,
    "split_pdf": cmd_split_pdf,
    "combine_pdfs": cmd_combine_pdfs,
    "images_to_pdf": cmd_images_to_pdf,
    "export_pngs": cmd_export_pngs,
    "compress_pdf": cmd_compress_pdf,
    "edit_text": cmd_edit_text,
    "edit_block": cmd_edit_block,
    "add_text": cmd_add_text,
    "replace_image": cmd_replace_image,
    "apply_form_changes": cmd_apply_form_changes,
    "apply_stamp": cmd_apply_stamp,
    "scan_patterns": cmd_scan_patterns,
    "preflight_audit": cmd_preflight_audit,
    "fix_metadata": cmd_fix_metadata,
    "ocr_pdf": cmd_ocr_pdf,
    "convert_docx": cmd_convert_docx,
    "convert_pptx": cmd_convert_pptx,
    "extract_xlsx_data": cmd_extract_xlsx_data,
    "protect_pdf": cmd_protect_pdf,
    "apply_redaction": cmd_apply_redaction,
    "sign_visual": cmd_sign_visual,
    "create_test_cert": cmd_create_test_cert,
    "sign_certificate": cmd_sign_certificate,
    "verify_signatures": cmd_verify_signatures,
}


def main() -> None:
    real_stdout = sys.stdout
    if len(sys.argv) < 2 or sys.argv[1] not in HANDLERS:
        real_stdout.write(json.dumps({"ok": False, "error": f"Unknown command: {sys.argv[1] if len(sys.argv) > 1 else ''}"}) + "\n")
        sys.exit(2)

    cmd = sys.argv[1]
    raw_in = sys.stdin.read()
    payload = json.loads(raw_in) if raw_in.strip() else {}
    # Guard JSON IPC channel against third-party library prints (e.g., pymupdf table advice)
    sys.stdout = sys.stderr
    try:
        result = HANDLERS[cmd](payload)
        real_stdout.write(json.dumps(result) + "\n")
        real_stdout.flush()
    except Exception as exc:
        real_stdout.write(json.dumps({"ok": False, "error": str(exc), "trace": traceback.format_exc()}) + "\n")
        real_stdout.flush()
        sys.exit(1)


if __name__ == "__main__":
    main()
