import os
import sys
import pymupdf

out_dir = sys.argv[1]
os.makedirs(out_dir, exist_ok=True)

# 1. Second distinct PDF (2 pages, bookmark, searchable text)
doc2 = pymupdf.open()
p1 = doc2.new_page(width=612, height=792)
p1.insert_text((72, 100), "Harbor Dispatch", fontsize=28, fontname="helv")
p1.insert_text((72, 140), "Independent second document for multi-tab verification.", fontsize=12, fontname="helv")
p1.insert_text((72, 180), "Channel status: OPEN. Signal count: 4.", fontsize=12, fontname="helv")

p2 = doc2.new_page(width=792, height=612)
p2.insert_text((72, 100), "East Wharf Notes", fontsize=24, fontname="helv")
p2.insert_text((72, 140), "Landscape appendix page inside Harbor Dispatch.", fontsize=12, fontname="helv")
doc2.set_toc([[1, "Harbor Dispatch", 1], [1, "East Wharf Notes", 2]])
doc2.set_metadata({"title": "Harbor Dispatch"})
doc2.save(os.path.join(out_dir, "Harbor-Dispatch.pdf"))
doc2.close()

# 2. 100-page mixed PDF for responsiveness & virtualization test
doc100 = pymupdf.open()
for i in range(1, 101):
    w, h = (792, 612) if i % 10 == 0 else (612, 792)
    pg = doc100.new_page(width=w, height=h)
    pg.insert_text((72, 96), f"Synthetic Stress Test - Page {i}", fontsize=20, fontname="helv")
    pg.insert_text((72, 136), f"Orientation: {'landscape' if w > h else 'portrait'}. Marker: ITEM-{i:03d}.", fontsize=12, fontname="helv")
doc100.set_toc([[1, "Start", 1], [1, "Middle (50)", 50], [1, "Target (75)", 75], [1, "End (100)", 100]])
doc100.save(os.path.join(out_dir, "Long-100.pdf"))
doc100.close()

# 3. Invalid PDF
with open(os.path.join(out_dir, "Invalid.pdf"), "w", encoding="utf-8") as f:
    f.write("This is definitely not a valid PDF document.\n")

# 4. Password-protected PDF (password: folio123)
doc_lock = pymupdf.open()
pl = doc_lock.new_page(width=612, height=792)
pl.insert_text((72, 100), "Protected Memo", fontsize=26, fontname="helv")
pl.insert_text((72, 140), "Unlocked successfully with password.", fontsize=12, fontname="helv")
perm = pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_COPY
doc_lock.save(
    os.path.join(out_dir, "Locked.pdf"),
    encryption=pymupdf.PDF_ENCRYPT_AES_256,
    user_pw="folio123",
    owner_pw="owner123",
    permissions=perm,
)
doc_lock.close()

# 5. Temporary copy for missing-file history test
import shutil
shutil.copy2(os.path.join(out_dir, "Harbor-Dispatch.pdf"), os.path.join(out_dir, "Temp-Will-Delete.pdf"))

print("Generated synthetic test PDFs in", out_dir)
