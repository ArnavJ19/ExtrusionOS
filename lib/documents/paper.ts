// Paper sizes in points. Labels are L<width>x<height> in millimetres, so a new thermal label size needs no new code.
const MM = 72 / 25.4;
const SHEETS: Record<string, [number, number]> = { A3: [297, 420], A4: [210, 297], A5: [148, 210] };
export type Paper = { width: number; height: number; margin: number; label: boolean; duplex: boolean };
export const PAPER_LABEL: Record<string, string> = { A4: "A4", A4L: "A4 landscape", A4D: "A4 double-sided", A5: "A5", A5L: "A5 landscape", A3: "A3", A3L: "A3 landscape", L100x150: "Label 100 × 150 mm", L100x75: "Label 100 × 75 mm", L85x54: "Label 85 × 54 mm" };

export function paperOf(size: string): Paper {
  const label = /^L(\d{2,3})x(\d{2,3})$/.exec(size);
  if (label) return { width: Number(label[1]) * MM, height: Number(label[2]) * MM, margin: 3 * MM, label: true, duplex: false };
  const sheet = /^(A3|A4|A5)([LD]?)$/.exec(size);
  if (!sheet) throw new Error(`Unknown paper size ${size}`);
  const [w, h] = SHEETS[sheet[1]], landscape = sheet[2] === "L";
  return { width: (landscape ? h : w) * MM, height: (landscape ? w : h) * MM, margin: (sheet[1] === "A5" ? 8 : 11) * MM, label: false, duplex: sheet[2] === "D" };
}
