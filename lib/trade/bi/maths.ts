export const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
/** A straight line through the points: its slope and how much of the movement it explains (0 to 1). */
export function pearson(x: number[], y: number[]): { slope: number; r2: number } | null {
  if (x.length < 3 || x.length !== y.length) return null; const mx = x.reduce((a, b) => a + b, 0) / x.length, my = y.reduce((a, b) => a + b, 0) / y.length; let xy = 0, xx = 0, yy = 0; for (let i = 0; i < x.length; i++) { xy += (x[i] - mx) * (y[i] - my); xx += (x[i] - mx) ** 2; yy += (y[i] - my) ** 2; }
  return xx < 1e-12 || yy < 1e-12 ? null : { slope: xy / xx, r2: xy * xy / (xx * yy) };
}
/** Five numbers of a box plot, with the quartiles interpolated. */
export function quartiles(v: number[]): { low: number; q1: number; median: number; q3: number; high: number } | null { if (!v.length) return null; const s = [...v].sort((a, b) => a - b), at = (p: number) => { const i = (s.length - 1) * p, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); }; return { low: s[0], q1: at(0.25), median: at(0.5), q3: at(0.75), high: s[s.length - 1] }; }
export function bins(v: number[], count = 8): { from: number; to: number; n: number }[] { if (!v.length) return []; const a = Math.min(...v), b = Math.max(...v); if (a === b) return [{ from: a, to: b, n: v.length }]; const w = (b - a) / count; return Array.from({ length: count }, (_, i) => ({ from: a + i * w, to: a + (i + 1) * w, n: v.filter(x => x >= a + i * w && (i === count - 1 ? x <= b : x < a + (i + 1) * w)).length })); }
