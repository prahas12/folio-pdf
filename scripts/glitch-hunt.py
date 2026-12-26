"""
Deep glitch-hunt proof suite verifying real-world edge cases & security invariants:
1. Ink strokes & multi-line highlight quads survive save -> inspect -> reopen identically.
2. Saving edits / organizing / editing text on an ENCRYPTED PDF preserves encryption (no silent password drop!).
3. Real RSA-2048 CMS signature verification catches BOTH PDF byte tampering AND forged signature bytes.
4. Replace embedded raster image swaps image XObject while preserving nearby text.
5. OCR horizontal width morph keeps word rects closely aligned to scanned words.
6. Verifying signatures on an encrypted PDF succeeds with password instead of crashing.
"""
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile

import pymupdf
from pypdf import PdfReader
from PIL import Image

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENGINE = os.path.join(APP_DIR, "scripts", "pdf_engine.py")
NORTH_PIER = os.path.abspath(os.path.join(APP_DIR, "..", "brief", "fixtures", "North-Pier.pdf"))

def call(cmd, payload):
    proc = subprocess.run([sys.executable, ENGINE, cmd], input=json.dumps(payload), text=True, capture_output=True, timeout=90)
    if proc.returncode != 0:
        raise RuntimeError(f"{cmd} failed ({proc.returncode}): {proc.stdout}\n{proc.stderr}")
    return json.loads(proc.stdout)

tmp = tempfile.mkdtemp(prefix="folio-glitch-")
results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(f"{'PASS' if cond else 'FAIL'} | {name}" + (f" - {detail}" if detail else ""))

try:
    # 1. Ink strokes & multi-line highlight quad round-trip
    out_ink = os.path.join(tmp, "ink-hl.pdf")
    call("save_edits", {
        "inputPath": NORTH_PIER,
        "outputPath": out_ink,
        "annotations": [
            {"id": "hl-multi", "pageIndex": 0, "type": "highlight", "rects": [[46, 120, 220, 140], [46, 145, 190, 165]], "color": "#facc15", "opacity": 0.35},
            {"id": "ink-1", "pageIndex": 0, "type": "ink", "strokes": [[[80, 300], [120, 320], [160, 290]]], "color": "#dc2626", "strokeWidth": 3.0},
        ]
    })
    insp = call("inspect", {"inputPath": out_ink})
    hl = next((a for a in insp["annotations"] if a["type"] == "Highlight"), None)
    ik = next((a for a in insp["annotations"] if a["type"] == "Ink"), None)
    check("Ink strokes + multi-line highlight quads round-trip",
          hl is not None and len(hl.get("rects", [])) == 2 and ik is not None and len(ik.get("strokes", [[]])[0]) == 3,
          f"hlRects={len(hl.get('rects',[])) if hl else 0}, inkPts={len(ik.get('strokes',[[]])[0]) if ik else 0}")

    # 2. Delete persisted annotation by id
    out_del = os.path.join(tmp, "ink-deleted.pdf")
    call("save_edits", {"inputPath": out_ink, "outputPath": out_del, "deletedAnnotationIds": ["ink-1"]})
    insp_del = call("inspect", {"inputPath": out_del})
    check("Delete persisted PDF annotation by /NM id",
          not any(a["type"] == "Ink" for a in insp_del["annotations"]) and any(a["type"] == "Highlight" for a in insp_del["annotations"]),
          f"remaining={[a['type'] for a in insp_del['annotations']]}")

    # 3. Encrypted PDF preserves encryption across save_edits & organize_pages!
    enc_src = os.path.join(tmp, "enc-src.pdf")
    call("protect_pdf", {
        "inputPath": NORTH_PIER, "outputPath": enc_src,
        "userPassword": "pw123", "ownerPassword": "own456",
        "permissions": {"print": True, "copy": False, "modify": False, "annotate": True}
    })
    enc_edited = os.path.join(tmp, "enc-edited.pdf")
    call("save_edits", {
        "inputPath": enc_src, "outputPath": enc_edited, "password": "pw123",
        "formValues": {"observer": "EncryptedUser"}
    })
    r_enc = PdfReader(enc_edited)
    still_encrypted = bool(r_enc.is_encrypted)
    can_decrypt = r_enc.decrypt("pw123") > 0 if still_encrypted else False
    obs_enc = (r_enc.get_fields() or {}).get("observer", {}).get("/V") if can_decrypt else None
    check("Encrypted PDF keeps password on save_edits (no silent drop!)",
          still_encrypted and can_decrypt and obs_enc == "EncryptedUser",
          f"encrypted={still_encrypted}, decrypt={can_decrypt}, obs={obs_enc!r}")

    # Verify encrypted PDF organize keeps encryption too
    enc_org = os.path.join(tmp, "enc-org.pdf")
    call("organize_pages", {
        "inputPath": enc_src, "outputPath": enc_org, "password": "pw123",
        "entries": [{"source": "main", "pageIndex": 1, "rotationDelta": 90}, {"source": "main", "pageIndex": 0, "rotationDelta": 0}]
    })
    check("Encrypted PDF keeps password on organize_pages", bool(PdfReader(enc_org).is_encrypted))

    # 4. Real RSA public-key CMS verification catches forged signature bytes EVEN WHEN messageDigest matches!
    p12 = os.path.join(tmp, "id.p12")
    signed = os.path.join(tmp, "signed.pdf")
    call("create_test_cert", {"outputPath": p12, "commonName": "Alice Auditor", "certPassword": "pw"})
    sig_meta = call("sign_certificate", {"inputPath": NORTH_PIER, "outputPath": signed, "p12Path": p12, "certPassword": "pw", "pageIndex": 2})
    v_ok = call("verify_signatures", {"inputPath": signed})["signatures"][0]

    # Tamper 1 byte inside PDF content (outside CMS)
    with open(signed, "rb") as f:
        b1 = bytearray(f.read())
    b1[250] ^= 0x01
    t_pdf = os.path.join(tmp, "tamper-pdf.pdf")
    with open(t_pdf, "wb") as f:
        f.write(b1)
    v_tpdf = call("verify_signatures", {"inputPath": t_pdf})["signatures"][0]

    # Tamper 1 byte INSIDE the RSA signature value (last bytes of CMS DER inside /Contents <hex>)!
    with open(signed, "rb") as f:
        b2 = bytearray(f.read())
    r1_len = sig_meta["byteRange"][1]
    cms_hex_end = r1_len + 1 + sig_meta["cmsBytes"] * 2
    # Flip a hex nibble near the very end of the 256-byte RSA signature (digest stays 100% intact!)
    flip_idx = cms_hex_end - 6
    b2[flip_idx] = ord("A") if b2[flip_idx] != ord("A") else ord("B")
    t_sig = os.path.join(tmp, "tamper-sig.pdf")
    with open(t_sig, "wb") as f:
        f.write(b2)
    v_tsig = call("verify_signatures", {"inputPath": t_sig})["signatures"][0]
    check("RSA CMS signature verification catches BOTH PDF tampering AND forged signature bytes",
          v_ok["valid"] is True and v_ok.get("cryptoVerified") is True
          and v_tpdf["valid"] is False and v_tpdf.get("digestMatches") is False
          and v_tsig["valid"] is False and v_tsig.get("digestMatches") is True and v_tsig.get("cryptoVerified") is False,
          f"ok=({v_ok.get('digestMatches')},{v_ok.get('cryptoVerified')}) tpdf=({v_tpdf.get('digestMatches')},{v_tpdf.get('cryptoVerified')}) tsig=({v_tsig.get('digestMatches')},{v_tsig.get('cryptoVerified')})")

    # 5. Verify signatures on encrypted PDF with password doesn't crash
    enc_signed_v = call("verify_signatures", {"inputPath": enc_src, "password": "pw123"})
    check("verify_signatures handles encrypted PDF cleanly", enc_signed_v["ok"] and enc_signed_v["signatureCount"] == 0)

    # 6. Replace raster image end-to-end while keeping text intact
    img_pdf = os.path.join(tmp, "with-img.pdf")
    red_png = os.path.join(tmp, "red.png")
    blue_png = os.path.join(tmp, "blue.png")
    Image.new("RGB", (200, 120), (220, 40, 40)).save(red_png)
    Image.new("RGB", (180, 100), (30, 80, 220)).save(blue_png)
    d = pymupdf.open()
    pg = d.new_page(width=612, height=792)
    pg.insert_text((72, 72), "Header survives image replace", fontsize=16)
    pg.insert_image(pymupdf.Rect(72, 100, 272, 220), filename=red_png)
    d.save(img_pdf)
    d.close()
    insp_img = call("inspect", {"inputPath": img_pdf, "includeImages": True})
    xref = insp_img["images"][0]["xref"]
    replaced_pdf = os.path.join(tmp, "img-replaced.pdf")
    call("replace_image", {"inputPath": img_pdf, "outputPath": replaced_pdf, "pageIndex": 0, "xref": xref, "imagePath": blue_png})
    vd = pymupdf.open(replaced_pdf)
    txt_ok = "Header survives image replace" in vd[0].get_text("text")
    new_xref = vd[0].get_images(full=True)[0][0]
    new_img = vd.extract_image(new_xref)
    im_check = Image.open(io.BytesIO(new_img["image"])).getpixel((10, 10))
    vd.close()
    check("Replace raster image swaps pixel data & keeps text intact",
          txt_ok and im_check[2] > im_check[0],
          f"txtOk={txt_ok}, samplePixelRGB={im_check}")

    # 7. OCR horizontal width alignment check
    nd = pymupdf.open(NORTH_PIER)
    pix = nd[0].get_pixmap(dpi=150, alpha=False)
    nd.close()
    rpdf = os.path.join(tmp, "raster.pdf")
    rd = pymupdf.open()
    rp = rd.new_page(width=612, height=792)
    rp.insert_image(pymupdf.Rect(0, 0, 612, 792), stream=pix.tobytes("png"))
    rd.save(rpdf)
    rd.close()
    ocr_out = os.path.join(tmp, "raster-ocr.pdf")
    call("ocr_pdf", {"inputPath": rpdf, "outputPath": ocr_out, "language": "en-US", "skipTextPages": True})
    od = pymupdf.open(ocr_out)
    hits_north = od[0].search_for("North")
    hits_pier = od[0].search_for("Pier")
    od.close()
    big_north = max(hits_north, key=lambda r: r.width) if hits_north else None
    big_pier = max(hits_pier, key=lambda r: r.width) if hits_pier else None
    check("OCR word alignment locates 'North' and 'Pier' accurately",
          big_north is not None and big_pier is not None and big_north.y0 < 200 and big_north.width > 80 and big_pier.width > 50,
          f"north={big_north}, pier={big_pier}")

finally:
    shutil.rmtree(tmp, ignore_errors=True)

passed = sum(1 for _, ok, _ in results if ok)
print(f"\nGLITCH HUNT SUMMARY: {passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
