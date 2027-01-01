# Turns a PDF into sheets of pages for reading by eye: python pages.py in.pdf outprefix [pages per sheet] [dpi]
import sys, pymupdf
from PIL import Image
src, out, per, dpi = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 8, int(sys.argv[4]) if len(sys.argv) > 4 else 62
doc = pymupdf.open(src); ims = []
for p in doc:
    x = p.get_pixmap(dpi=dpi); ims.append(Image.frombytes("RGB", (x.width, x.height), x.samples))
for s in range(0, len(ims), per):
    part = ims[s:s + per]; cols = 4 if per >= 8 else 3 if per > 3 else per; rows = -(-len(part) // cols); w, h = part[0].size
    sheet = Image.new("RGB", (cols * (w + 8), rows * (h + 8)), "#777")
    for i, im in enumerate(part): sheet.paste(im, ((i % cols) * (w + 8), (i // cols) * (h + 8)))
    sheet.save(f"{out}-{s // per + 1:02d}.png")
print(len(ims), "pages")
