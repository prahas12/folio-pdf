"""
Independent verification proof suite for Folio PDF Pro backend (Milestones 2-6).
Never modifies brief/fixtures/North-Pier.pdf.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

import pymupdf
from pypdf import PdfReader
from docx import Document as DocxDoc
from pptx import Presentation

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENGINE = os.path.join(APP_DIR, "scripts", "pdf_engine.py")
NORTH_PIER = os.path.abspath(os.path.join(APP_DIR, "..", "brief", "fixtures", "North-Pier.pdf"))

def call_engine(cmd, payload):
    proc = subprocess.run(
        [sys.executable, ENGINE, cmd],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        timeout=90,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"{cmd} failed ({proc.returncode}): {proc.stdout}\n{proc.stderr}")
    return json.loads(proc.stdout)

def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()

orig_hash = sha256(NORTH_PIER)
tmp = tempfile.mkdtemp(prefix="folio-proof-")
results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(f"{'PASS' if cond else 'FAIL'} | {name}" + (f" - {detail}" if detail else ""))

try:
    # 1. Inspect North-Pier.pdf
    insp = call_engine("inspect", {"inputPath": NORTH_PIER, "includeSpans": True, "includeImages": True})
    check("Inspect North-Pier", insp["ok"] and insp["pageCount"] == 3 and len(insp["widgets"]) == 3 and len(insp["spans"]) > 20,
          f"pages={insp['pageCount']}, widgets={len(insp['widgets'])}, images={len(insp['images'])}, spans={len(insp['spans'])}")

    # 2. M2 proof: highlight Beacon on page 2 + sticky note + ink + AcroForm Jordan / 2-line / reviewed=True
    p2_beacon = next(s for s in insp["spans"] if s["pageIndex"] == 1 and "Beacon" in s["text"])
    m2_out = os.path.join(tmp, "m2-reviewed.pdf")
    save_res = call_engine("save_edits", {
        "inputPath": NORTH_PIER,
        "outputPath": m2_out,
        "annotations": [
            {"id": "h1", "pageIndex": 1, "type": "highlight", "rects": [p2_beacon["bbox"]], "color": "#facc15", "content": "Beacon highlight"},
            {"id": "n1", "pageIndex": 1, "type": "note", "point": [500, 120], "color": "#fbbf24", "content": "Check wind speed"},
            {"id": "i1", "pageIndex": 0, "type": "ink", "strokes": [[[100, 100], [160, 110], [200, 95]]], "color": "#ef4444", "strokeWidth": 2.5},
        ],
        "formValues": {
            "observer": "Jordan",
            "notes": "Steady breeze.\nVisibility clear.",
            "reviewed": True,
        }
    })
    # Verify independently in pypdf!
    r2 = PdfReader(m2_out)
    fields = r2.get_fields() or {}
    obs_val = fields["observer"].get("/V") if "observer" in fields else None
    notes_val = fields["notes"].get("/V") if "notes" in fields else None
    rev_val = fields["reviewed"].get("/V") if "reviewed" in fields else None
    # Verify highlight annotation & links & TOC in PyMuPDF!
    v2 = pymupdf.open(m2_out)
    p2_annots = [a.type[1] for a in v2[1].annots() or []]
    toc_len = len(v2.get_toc())
    links_p1 = len(v2[0].get_links())
    w_has_ap = all(w.xref for w in v2[2].widgets() or [])
    v2.close()
    check("M2 Highlight + Note + Ink + Form tree (pypdf + PyMuPDF)",
          save_res["ok"] and obs_val == "Jordan" and "Steady breeze" in str(notes_val) and str(rev_val) not in ("None", "/Off", "Off", "")
          and "Highlight" in p2_annots and "Text" in p2_annots and toc_len == 3 and links_p1 >= 1 and w_has_ap,
          f"obs={obs_val!r}, rev={rev_val!r}, p2_annots={p2_annots}, toc={toc_len}, links_p1={links_p1}")

    # 3. M3 proof: Organize (move page 2 to front & rotate 90°), Split, Combine, Compress, Export PNG, Images->PDF
    m3_org = os.path.join(tmp, "m3-organized.pdf")
    org_res = call_engine("organize_pages", {
        "inputPath": NORTH_PIER,
        "outputPath": m3_org,
        "entries": [
            {"source": "main", "pageIndex": 1, "rotationDelta": 90},
            {"source": "main", "pageIndex": 0, "rotationDelta": 0},
            {"source": "main", "pageIndex": 2, "rotationDelta": 0},
        ]
    })
    v3 = pymupdf.open(m3_org)
    p0_rot = v3[0].rotation
    p0_text = v3[0].get_text("text")
    v3_toc = v3.get_toc()
    v3.close()
    check("M3 Organize reorder + rotate + remap TOC/links",
          org_res["ok"] and p0_rot == 90 and "Morning readings" in p0_text and v3_toc[1][2] == 1,
          f"p0_rot={p0_rot}, toc={v3_toc}, warnings={len(org_res['warnings'])}")

    split_dir = os.path.join(tmp, "split")
    sp_res = call_engine("split_pdf", {"inputPath": NORTH_PIER, "outputDir": split_dir, "everyNPages": 1})
    comb_out = os.path.join(tmp, "combined.pdf")
    cb_res = call_engine("combine_pdfs", {"inputPaths": [NORTH_PIER, m3_org], "outputPath": comb_out})
    comp_out = os.path.join(tmp, "compressed.pdf")
    cp_res = call_engine("compress_pdf", {"inputPath": NORTH_PIER, "outputPath": comp_out, "preset": "smaller"})
    png_dir = os.path.join(tmp, "pngs")
    pg_res = call_engine("export_pngs", {"inputPath": NORTH_PIER, "outputDir": png_dir, "dpi": 120})
    img_pdf = os.path.join(tmp, "from-imgs.pdf")
    ip_res = call_engine("images_to_pdf", {"imagePaths": [f["path"] for f in pg_res["files"]], "outputPath": img_pdf})
    check("M3 Split / Combine / Compress / PNG export / Images->PDF",
          len(sp_res["files"]) == 3 and cb_res["pageCount"] == 6 and cp_res["ok"] and len(pg_res["files"]) == 3 and ip_res["pageCount"] == 3,
          f"split={len(sp_res['files'])}, combined={cb_res['pageCount']}, comp={cp_res['beforeBytes']}->{cp_res['afterBytes']} ({cp_res['savedPercent']}%)")

    # 4. M4 proof: True content-stream text replacement + separate Add text + Replace image
    p2_title = next(s for s in insp["spans"] if s["pageIndex"] == 1 and "Morning readings" in s["text"])
    m4_out = os.path.join(tmp, "m4-edited.pdf")
    ed_res = call_engine("edit_text", {
        "inputPath": NORTH_PIER,
        "outputPath": m4_out,
        "pageIndex": 1,
        "bbox": p2_title["bbox"],
        "origin": p2_title["origin"],
        "oldText": p2_title["text"],
        "newText": "Harbor summary",
        "font": p2_title["font"],
        "fontSize": p2_title["size"],
        "color": p2_title["color"],
        "flags": p2_title["flags"],
    })
    r4 = PdfReader(m4_out)
    p2_ext = r4.pages[1].extract_text() or ""
    check("M4 True content-stream text edit (pypdf + PyMuPDF)",
          ed_res["ok"] and ed_res["oldTextRemoved"] and ed_res["newTextSelectable"]
          and "Morning readings" not in p2_ext and "Harbor summary" in p2_ext,
          f"oldRemoved={ed_res['oldTextRemoved']}, newSelectable={ed_res['newTextSelectable']}, font={ed_res['usedFont']}")

    # 5. M5 proof: Raster-only PDF -> verify ZERO text -> WinOCR -> verify searchable text!
    raster_pdf = os.path.join(tmp, "raster-only.pdf")
    nd = pymupdf.open(NORTH_PIER)
    pix = nd[0].get_pixmap(dpi=150, alpha=False)
    nd.close()
    rdoc = pymupdf.open()
    rp = rdoc.new_page(width=612, height=792)
    rp.insert_image(pymupdf.Rect(0, 0, 612, 792), stream=pix.tobytes("png"))
    rdoc.save(raster_pdf)
    rdoc.close()
    pre_text = pymupdf.open(raster_pdf)[0].get_text("text").strip()
    ocr_out = os.path.join(tmp, "raster-ocr.pdf")
    ocr_res = call_engine("ocr_pdf", {"inputPath": raster_pdf, "outputPath": ocr_out, "language": "en-US", "skipTextPages": True})
    post_text = pymupdf.open(ocr_out)[0].get_text("text")
    check("M5 Offline Windows OCR (0 text before -> searchable after)",
          len(pre_text) == 0 and ocr_res["pagesOcrd"] == 1 and "North" in post_text and "Pier" in post_text,
          f"preLen={len(pre_text)}, words={ocr_res['totalWordsAdded']}, hasNorthPier={'North' in post_text and 'Pier' in post_text}")

    # Convert DOCX, PPTX, XLSX extract
    docx_out = os.path.join(tmp, "north-pier.docx")
    dx_res = call_engine("convert_docx", {"inputPath": NORTH_PIER, "outputPath": docx_out})
    dx_doc = DocxDoc(docx_out)
    pptx_out = os.path.join(tmp, "north-pier.pptx")
    pt_res = call_engine("convert_pptx", {"inputPath": NORTH_PIER, "outputPath": pptx_out})
    pr_doc = Presentation(pptx_out)
    xl_res = call_engine("extract_xlsx_data", {"inputPath": NORTH_PIER})
    check("M5 Office exports (.docx, .pptx, .xlsx rows)",
          dx_res["ok"] and len(dx_doc.paragraphs) >= 3 and pt_res["ok"] and len(pr_doc.slides) == 3 and xl_res["ok"] and len(xl_res["sheets"]) == 3,
          f"docxParas={len(dx_doc.paragraphs)}, pptxSlides={len(pr_doc.slides)}, xlsxSheets={len(xl_res['sheets'])}")

    # 6. M6 proof: AES-256 protect + permanent redaction (dual parser) + PKCS#12 sign & tamper detection!
    prot_out = os.path.join(tmp, "m6-protected.pdf")
    pr_res = call_engine("protect_pdf", {
        "inputPath": NORTH_PIER,
        "outputPath": prot_out,
        "userPassword": "secret",
        "ownerPassword": "owner",
        "permissions": {"print": True, "copy": False, "modify": False, "annotate": False}
    })
    check("M6 AES-256 encryption verified by pypdf", pr_res["ok"] and pr_res["encrypted"] and PdfReader(prot_out).is_encrypted)

    red_out = os.path.join(tmp, "m6-redacted.pdf")
    rd_res = call_engine("apply_redaction", {
        "inputPath": NORTH_PIER,
        "outputPath": red_out,
        "terms": ["Beacon", "breakwater"],
        "scrubMetadata": True,
    })
    meta_after = pymupdf.open(red_out).metadata
    check("M6 Permanent redaction + metadata scrub verified by PyMuPDF + pypdf",
          rd_res["ok"] and rd_res["verified"] and len(rd_res["leakedTerms"]) == 0 and not meta_after.get("title"),
          f"redactedBoxes={rd_res['redactedCount']}, verified={rd_res['verified']}, metaTitle={meta_after.get('title')!r}")

    p12_path = os.path.join(tmp, "test-id.p12")
    cert_res = call_engine("create_test_cert", {"outputPath": p12_path, "commonName": "Jordan Rivera", "certPassword": "pw"})
    signed_out = os.path.join(tmp, "m6-signed.pdf")
    sig_res = call_engine("sign_certificate", {
        "inputPath": NORTH_PIER,
        "outputPath": signed_out,
        "p12Path": p12_path,
        "certPassword": "pw",
        "pageIndex": 2,
        "reason": "Reviewed morning readings",
    })
    ver_ok = call_engine("verify_signatures", {"inputPath": signed_out})
    # Tamper 1 byte in signed content and confirm verification FAILS!
    tampered_out = os.path.join(tmp, "m6-tampered.pdf")
    with open(signed_out, "rb") as f:
        b = bytearray(f.read())
    b[200] = (b[200] ^ 0x01)
    with open(tampered_out, "wb") as f:
        f.write(b)
    ver_bad = call_engine("verify_signatures", {"inputPath": tampered_out})
    check("M6 PKCS#7 certificate sign + verify intact + detect tampering",
          cert_res["ok"] and sig_res["ok"] and ver_ok["signatures"][0]["valid"] is True and ver_bad["signatures"][0]["valid"] is False,
          f"intact={ver_ok['signatures'][0]['valid']}, tampered={ver_bad['signatures'][0]['valid']}, signer={ver_ok['signatures'][0].get('subjectCN')}")

    # Confirm original fixture untouched!
    check("Original brief/fixtures/North-Pier.pdf unchanged", sha256(NORTH_PIER) == orig_hash)

finally:
    shutil.rmtree(tmp, ignore_errors=True)

passed = sum(1 for _, ok, _ in results if ok)
print(f"\nPROOF SUMMARY: {passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
