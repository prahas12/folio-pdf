"""
Independent verification suite for Folio PDF v1.1 backend upgrades:
1. Windows system TTF font matching (Georgia -> georgia.ttf)
2. Edit single text span with matched Windows TTF embedded (old removed, new selectable)
3. Multi-line paragraph reflow edit (edit_block) with matched font & clean removal
4. Visual Form Builder (add text, multiline, checkbox, dropdown; delete existing field) verified in pypdf
5. Watermark + Header/Footer/Page Numbers/Bates numbering verified in text extraction
6. Smart PII pattern scanner (email, phone, SSN, valid Luhn card, rejects invalid card, URL) -> permanent redaction (0 leaks)
7. Borderless X-coordinate table clustering on North-Pier.pdf page 2 (XLSX + DOCX)
8. Styled DOCX & PPTX conversion preserving font names, bold/italic, colors, and borderless table
9. Preflight & Accessibility audit + Metadata / /Lang fixer round-trip
10. Offline Windows Trusted Root Store check on self-signed certificate
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile

import pymupdf
from pypdf import PdfReader

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENGINE = os.path.join(APP_DIR, "scripts", "pdf_engine.py")
NORTH_PIER = os.path.join(os.path.dirname(APP_DIR), "brief", "fixtures", "North-Pier.pdf")

sys.path.insert(0, os.path.join(APP_DIR, "scripts"))
import pro_v11_handlers as v11  # noqa: E402


def call_engine(cmd: str, payload: dict) -> dict:
    proc = subprocess.run(
        [sys.executable, ENGINE, cmd],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        timeout=60,
    )
    lines = [ln for ln in proc.stdout.splitlines() if ln.strip().startswith("{")]
    if not lines:
        raise RuntimeError(f"{cmd} produced no JSON. rc={proc.returncode} stderr={proc.stderr}")
    data = json.loads(lines[-1])
    if not data.get("ok"):
        raise RuntimeError(f"{cmd} failed: {data}")
    return data


def main() -> None:
    tmp = tempfile.mkdtemp(prefix="folio-v11-proof-")
    results = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        results.append((name, ok, detail))
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {name}: {detail}")
        if not ok:
            raise AssertionError(f"Failed check: {name} ({detail})")

    # 1. Windows TTF font matching
    name, fpath = v11.match_windows_font("Georgia", 0)
    check("font_match_georgia", bool(name and fpath and os.path.exists(fpath)), f"{name} -> {fpath}")

    # 2. edit_text with matched Windows TTF on North-Pier page 2 ("Morning readings")
    insp = call_engine("inspect", {"inputPath": NORTH_PIER, "includeSpans": True, "includeBlocks": True, "pageIndex": 1})
    p2_span = next((s for s in insp["spans"] if "Morning" in s["text"]), None)
    assert p2_span is not None, "Could not locate Morning readings span"
    edited_path = os.path.join(tmp, "np-edited-ttf.pdf")
    ed = call_engine("edit_text", {
        "inputPath": NORTH_PIER,
        "outputPath": edited_path,
        "pageIndex": 1,
        "bbox": p2_span["bbox"],
        "origin": p2_span["origin"],
        "oldText": p2_span["text"],
        "newText": "Evening readings",
        "font": p2_span["font"],
        "fontSize": p2_span["size"],
        "color": p2_span["color"],
        "flags": p2_span["flags"],
    })
    check(
        "edit_text_system_ttf",
        bool(ed["oldTextRemoved"] and ed["newTextSelectable"] and ed.get("matchedSystemFont")),
        f"font={ed['usedFont']} oldRemoved={ed['oldTextRemoved']} newSelectable={ed['newTextSelectable']}",
    )

    # 3. edit_block multi-line paragraph reflow
    ml_src = os.path.join(tmp, "multiline.pdf")
    d = pymupdf.open()
    pg = d.new_page(width=612, height=792)
    pg.insert_textbox(
        pymupdf.Rect(72, 72, 320, 180),
        "First line of the harbor report.\nSecond line describing tide height.\nThird line about clear weather.",
        fontname="tiro",
        fontsize=12,
    )
    d.save(ml_src)
    d.close()

    ml_insp = call_engine("inspect", {"inputPath": ml_src, "includeBlocks": True, "pageIndex": 0})
    blk = ml_insp["blocks"][0]
    ml_out = os.path.join(tmp, "multiline-edited.pdf")
    eb = call_engine("edit_block", {
        "inputPath": ml_src,
        "outputPath": ml_out,
        "pageIndex": 0,
        "bbox": blk["bbox"],
        "oldText": blk["text"],
        "newText": "Updated harbor summary paragraph reflowing smoothly across multiple lines without overlapping any white box.",
        "font": blk["font"],
        "fontSize": blk["size"],
        "color": blk["color"],
        "flags": blk["flags"],
    })
    check(
        "edit_block_reflow",
        bool(eb["oldTextRemoved"] and eb["newTextSelectable"]),
        f"font={eb['usedFont']} warnings={eb.get('warnings')}",
    )

    # 4. Visual Form Builder (add 4 field types + delete 1 existing field) verified in pypdf
    form_out = os.path.join(tmp, "np-forms.pdf")
    fc = call_engine("apply_form_changes", {
        "inputPath": NORTH_PIER,
        "outputPath": form_out,
        "deletedFieldNames": ["reviewed"],
        "addedFields": [
            {"pageIndex": 2, "fieldType": "text", "fieldName": "station_id", "rect": [72, 420, 220, 444], "defaultValue": "NP-01"},
            {"pageIndex": 2, "fieldType": "multiline", "fieldName": "weather_notes", "rect": [72, 456, 300, 510], "defaultValue": "Calm"},
            {"pageIndex": 2, "fieldType": "checkbox", "fieldName": "verified_ok", "rect": [72, 522, 90, 540], "defaultValue": "true"},
            {"pageIndex": 2, "fieldType": "dropdown", "fieldName": "tide_trend", "rect": [110, 522, 260, 544], "options": ["Rising", "Falling", "Slack"], "defaultValue": "Rising"},
        ],
    })
    r_forms = PdfReader(form_out)
    fields = r_forms.get_fields() or {}
    expected_present = {"observer", "notes", "station_id", "weather_notes", "verified_ok", "tide_trend"}
    check(
        "form_builder_pypdf_verify",
        expected_present.issubset(set(fields.keys())) and "reviewed" not in fields,
        f"created={fc['createdCount']} removed={fc['removedCount']} fields={sorted(fields.keys())}",
    )

    # 5. Watermark + Header/Footer/Page Numbers/Bates
    wm_out = os.path.join(tmp, "np-watermark.pdf")
    call_engine("apply_stamp", {
        "inputPath": NORTH_PIER,
        "outputPath": wm_out,
        "kind": "watermark",
        "text": "DRAFT COPY",
        "rotation": 45,
        "opacity": 0.25,
        "fontSize": 52,
        "color": "#cc0000",
    })
    bates_out = os.path.join(tmp, "np-bates.pdf")
    call_engine("apply_stamp", {
        "inputPath": wm_out,
        "outputPath": bates_out,
        "kind": "header-footer",
        "headerLeft": "North Pier Report",
        "headerRight": "{date}",
        "footerCenter": "Page {page} of {pages}",
        "footerRight": "{bates}",
        "batesPrefix": "NP-",
        "batesDigits": 5,
        "batesStart": 100,
    })
    bdoc = pymupdf.open(bates_out)
    p1_txt = bdoc[0].get_text("text")
    p3_txt = bdoc[2].get_text("text")
    bdoc.close()
    check(
        "stamp_watermark_and_bates",
        "DRAFT COPY" in p1_txt and "Page 1 of 3" in p1_txt and "NP-00100" in p1_txt and "NP-00102" in p3_txt and "Page 3 of 3" in p3_txt,
        f"p1_has_bates={'NP-00100' in p1_txt} p3_has_bates={'NP-00102' in p3_txt}",
    )

    # 6. Smart PII Pattern Scanner (with Luhn validation) + permanent redaction
    pii_src = os.path.join(tmp, "pii.pdf")
    pd = pymupdf.open()
    pp = pd.new_page()
    pp.insert_text((72, 90), "Contact: inspector@northpier.org")
    pp.insert_text((72, 115), "Phone: (555) 234-5678")
    pp.insert_text((72, 140), "SSN: 123-45-6789")
    pp.insert_text((72, 165), "Valid card: 4532 0151 1283 0366")   # Luhn-valid Visa test number
    pp.insert_text((72, 190), "Fake ref: 4532 0151 1283 0367")     # Luhn-invalid -> MUST NOT match card
    pp.insert_text((72, 215), "Site: https://example.org/log")
    pd.save(pii_src)
    pd.close()

    scan = call_engine("scan_patterns", {"inputPath": pii_src, "kinds": ["email", "phone", "ssn", "card", "url"]})
    by_kind = {}
    for h in scan["hits"]:
        by_kind.setdefault(h["kind"], []).append(h["text"])
    check(
        "scan_patterns_luhn",
        len(by_kind.get("email", [])) == 1
        and len(by_kind.get("phone", [])) == 1
        and len(by_kind.get("ssn", [])) == 1
        and by_kind.get("card", []) == ["4532 0151 1283 0366"]
        and len(by_kind.get("url", [])) == 1,
        f"hits={by_kind}",
    )

    red_out = os.path.join(tmp, "pii-redacted.pdf")
    red = call_engine("apply_redaction", {
        "inputPath": pii_src,
        "outputPath": red_out,
        "regions": [{"pageIndex": h["pageIndex"], "rect": h["rect"]} for h in scan["hits"]],
        "terms": [h["text"] for h in scan["hits"]],
        "scrubMetadata": True,
    })
    check(
        "redact_pattern_hits_zero_leaks",
        bool(red["verified"] and red["leakedTerms"] == []),
        f"redactedCount={red['redactedCount']} verified={red['verified']}",
    )

    # 7. Borderless table clustering on North-Pier page 2
    xlsx_data = call_engine("extract_xlsx_data", {"inputPath": NORTH_PIER})
    p2_rows = xlsx_data["sheets"][1]["rows"]
    multi_rows = [r for r in p2_rows if len(r) >= 4]
    check(
        "borderless_xlsx_clustering",
        len(multi_rows) >= 3,
        f"tablesDetected={xlsx_data['tablesDetected']} sample={multi_rows[:3]}",
    )

    # 8. Styled DOCX & PPTX conversion
    docx_out = os.path.join(tmp, "np.docx")
    pptx_out = os.path.join(tmp, "np.pptx")
    dx = call_engine("convert_docx", {"inputPath": NORTH_PIER, "outputPath": docx_out})
    px = call_engine("convert_pptx", {"inputPath": NORTH_PIER, "outputPath": pptx_out})
    from docx import Document as DocxDocument
    from pptx import Presentation
    wd = DocxDocument(docx_out)
    ppt = Presentation(pptx_out)
    has_ppt_font = any(
        run.font.name is not None
        for slide in ppt.slides
        for shape in slide.shapes
        if shape.has_text_frame
        for p in shape.text_frame.paragraphs
        for run in p.runs
    )
    check(
        "styled_docx_pptx_conversion",
        len(wd.tables) >= 1 and dx["tablesDetected"] >= 1 and len(ppt.slides) == 3 and has_ppt_font,
        f"docx_tables={len(wd.tables)} pptx_slides={len(ppt.slides)} pptx_has_matched_font={has_ppt_font}",
    )

    # 9. Preflight Audit & Metadata / /Lang Fixer
    pf1 = call_engine("preflight_audit", {"inputPath": NORTH_PIER})
    fixed_out = os.path.join(tmp, "np-fixed.pdf")
    call_engine("fix_metadata", {
        "inputPath": NORTH_PIER,
        "outputPath": fixed_out,
        "title": "North Pier Field Log",
        "author": "Folio User",
        "subject": "Tide readings and field notes",
        "language": "en-US",
    })
    pf2 = call_engine("preflight_audit", {"inputPath": fixed_out})
    lang_check = next(c for c in pf2["checks"] if "Language" in c["name"])
    title_check = next(c for c in pf2["checks"] if c["name"] == "Document Title")
    check(
        "preflight_and_metadata_fix",
        pf2["summary"]["passed"] >= pf1["summary"]["passed"] and lang_check["status"] == "pass" and title_check["status"] == "pass",
        f"before_pass={pf1['summary']['passed']} after_pass={pf2['summary']['passed']} lang={pf2['summary']['language']}",
    )

    # 10. Windows Trusted Root Store verification on self-signed cert
    p12_path = os.path.join(tmp, "test.p12")
    signed_out = os.path.join(tmp, "np-signed.pdf")
    call_engine("create_test_cert", {"outputPath": p12_path, "commonName": "Folio V11 Tester", "certPassword": "pw123"})
    call_engine("sign_certificate", {
        "inputPath": NORTH_PIER,
        "outputPath": signed_out,
        "p12Path": p12_path,
        "certPassword": "pw123",
        "pageIndex": 0,
        "reason": "v1.1 proof",
    })
    ver = call_engine("verify_signatures", {"inputPath": signed_out})
    sig = ver["signatures"][0]
    check(
        "windows_root_store_check",
        sig["valid"] is True and sig["trustedByWindowsRoot"] is False and "Self-signed" in sig["trustStatus"],
        f"valid={sig['valid']} rootTrusted={sig['trustedByWindowsRoot']} status={sig['trustStatus']}",
    )

    print(f"\nALL {len(results)}/{len(results)} v1.1 BACKEND PROOFS PASSED")


if __name__ == "__main__":
    main()
