// Warnings while a person is still typing. They only warn: the database decides.
export type Warning = { text: string; vars?: Record<string, string | number> };
const CHECK = 10, TYPO = 50, show = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 3 });

/** From 10 % off the calculated weight the scale is asked in doubt, from 50 % the typing. A slipped decimal point is named. */
export function weightWarning(typed: number, expected: number): Warning | null {
  if (!(typed > 0) || !(expected > 0)) return null;
  const off = (typed - expected) / expected * 100, size = Math.abs(off); if (size < CHECK) return null;
  const vars = { a: show(Math.round(size * 10) / 10), b: show(expected) }, more = off > 0;
  if (size < TYPO) return { text: more ? "{a} % more than the calculated {b} kg. Check the scale reading." : "{a} % less than the calculated {b} kg. Check the scale reading.", vars };
  const slip = [10, 100, 0.1, 0.01].map(f => typed / f).find(x => Math.abs(x - expected) / expected < CHECK / 100);
  if (slip !== undefined) return { text: "The calculated weight is {b} kg. This looks like a typing mistake. Did you mean {c} kg?", vars: { b: vars.b, c: show(slip) } };
  return { text: more ? "{a} % more than the calculated {b} kg. This looks like a typing mistake." : "{a} % less than the calculated {b} kg. This looks like a typing mistake.", vars };
}
/** Pieces typed against what the bundle holds. Material sold by weight or length may be a fraction. */
export function piecesWarning(typed: number, held: number, whole = true): Warning | null {
  if (!Number.isFinite(typed) || typed <= 0) return null;
  if (whole && !Number.isInteger(typed)) return { text: "Whole pieces only." };
  if (typed > held) return { text: "Only {a} are in this bundle.", vars: { a: show(held) } };
  return typed === held && held > 0 ? { text: "This empties the bundle." } : null;
}
/** Calculated weight of some pieces of one section. */
export const expectedKg = (kgPerM: number | null | undefined, mm: number, pieces: number) => !kgPerM || !(mm > 0) || !(pieces > 0) ? 0 : Math.round(kgPerM * mm / 1000 * pieces * 1000) / 1000;
