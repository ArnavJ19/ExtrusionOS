// FS-34: draws the ExtrusionOS app icons (an extruded profile section in Omalco orange on slate) with sharp.
// Usage: node scripts/generate-pwa-icons.mjs  →  public/icons/icon-192.png, icon-512.png, icon-maskable-512.png
import sharp from "sharp";
const svg = (size, pad) => {
  const s = size, p = pad, w = s - 2 * p;
  const u = w / 10; // grid unit inside the safe area
  const x = p, y = p;
  // An I-beam / window-section outline: top flange, web, bottom flange, with a die-face ring behind it.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">
  <rect width="${s}" height="${s}" rx="${pad > s * 0.15 ? 0 : s * 0.18}" fill="#0f172a"/>
  <circle cx="${s / 2}" cy="${s / 2}" r="${w * 0.46}" fill="none" stroke="#334155" stroke-width="${u * 0.5}"/>
  <path fill="#f97316" d="M${x + u * 2} ${y + u * 2.2} h${u * 6} v${u * 1.3} h-${u * 2.3} v${u * 3} h${u * 2.3} v${u * 1.3} h-${u * 6} v-${u * 1.3} h${u * 2.3} v-${u * 3} h-${u * 2.3} z"/>
  <rect x="${x + u * 2}" y="${y + u * 8.4}" width="${u * 6}" height="${u * 0.45}" rx="${u * 0.2}" fill="#fdba74"/>
</svg>`;
};
for (const [name, size, pad] of [["icon-192.png", 192, 12], ["icon-512.png", 512, 32], ["icon-maskable-512.png", 512, 104]]) {
  await sharp(Buffer.from(svg(size, pad))).png().toFile(`public/icons/${name}`);
  console.log("wrote", name);
}
