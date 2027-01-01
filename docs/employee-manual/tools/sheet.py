# Puts several pictures on one sheet for reading by eye: python sheet.py out.png width file...
import sys
from PIL import Image, ImageDraw
out, width, files = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
cols = [[], []]; heights = [0, 0]
for f in files:
    im = Image.open(f).convert("RGB"); im = im.resize((width, max(1, round(im.height * width / im.width)))) if im.width > width else im
    c = heights.index(min(heights)); cols[c].append((f, im, heights[c])); heights[c] += im.height + 24
sheet = Image.new("RGB", (width * 2 + 10, max(heights)), "#888"); d = ImageDraw.Draw(sheet)
for c, items in enumerate(cols):
    for f, im, y in items: d.text((c * (width + 10) + 4, y + 5), f.replace("\\", "/").split("/")[-1], fill="white"); sheet.paste(im, (c * (width + 10), y + 20))
sheet.save(out)
