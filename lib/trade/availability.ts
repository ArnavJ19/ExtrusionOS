// "Do we have it, where, and by when": the answer for the quantity a customer asks, from the totals the database gives.
export type Coming = { source: "transfer" | "purchase" | "omalco"; qty: number; kg: number | null; on: string | null };
export type StockRow = { site_id: string | null; site: string | null; can_sell: boolean; mine: boolean; length_mm: number | null; free: number; free_kg: number; reserved: number; reserved_kg: number; held: number; held_kg: number; incoming: Coming[] };
export type Delivery = { kind: "now"; site: string; free: number } | { kind: "transfer"; from: string; to: string; free: number; by: string } | { kind: "incoming"; site: string | null; qty: number; by: string | null } | { kind: "short"; total: number };

const same = (rows: StockRow[], mm: number | null) => rows.filter(r => Number(r.length_mm ?? 0) === Number(mm ?? 0));
export const comingQty = (r: Pick<StockRow, "incoming">) => r.incoming.reduce((n, x) => n + Number(x.qty), 0);
/** Lengths with stock or material on its way, the largest amount first. */
export function lengthsOf(rows: StockRow[]): (number | null)[] {
  const total = new Map<number, number>(); for (const r of rows) { const k = Number(r.length_mm ?? 0); total.set(k, (total.get(k) ?? 0) + Number(r.free) + comingQty(r)); }
  return [...total].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => k || null);
}
/** A transfer inside the city: the same evening, or noon the next day when it is 19:00 or later in India. */
export function usualArrival(now: Date): string {
  const ist = new Date(now.getTime() + 5.5 * 3600e3), late = ist.getUTCHours() >= 19;
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + (late ? 1 : 0), late ? 12 : 20) - 5.5 * 3600e3).toISOString();
}
/** Ready at a sale point, then a transfer from another site, then what is already on its way, then not enough. */
export function deliveryFor(rows: StockRow[], mm: number | null, need: number, now: Date, prefer?: string): Delivery {
  const here = same(rows, mm), sale = here.filter(r => r.can_sell).sort((a, b) => Number(b.site_id === prefer) - Number(a.site_id === prefer) || Number(b.free) - Number(a.free)), ready = sale.find(r => Number(r.free) >= need);
  if (ready) return { kind: "now", site: ready.site!, free: Number(ready.free) };
  const all = rows.filter(r => r.can_sell && r.site), to = sale[0]?.site ?? all.find(r => r.site_id === prefer)?.site ?? all[0]?.site, donor = here.filter(r => r.site && r.site !== to).sort((a, b) => Number(b.free) - Number(a.free))[0];
  if (to && donor && Number(donor.free) >= need) return { kind: "transfer", from: donor.site!, to, free: Number(donor.free), by: usualArrival(now) };
  // Several arrivals together can fill the need: the day is that of the last one needed.
  const coming = here.flatMap(r => { let sum = Number(r.free), last: string | null = null; for (const x of [...r.incoming].sort((a, b) => (a.on ?? "9").localeCompare(b.on ?? "9"))) { sum += Number(x.qty); last = x.on; if (sum >= need) return [{ site: r.site, qty: sum, by: last }]; } return []; }).sort((a, b) => (a.by ?? "9").localeCompare(b.by ?? "9"))[0];
  if (coming) return { kind: "incoming", ...coming };
  return { kind: "short", total: here.reduce((n, r) => n + Number(r.free), 0) };
}
/** Weight of one piece: from the stock itself when there is some, otherwise from the section and the length. */
export function kgPerPiece(rows: StockRow[], mm: number | null, kgPerM: number | null | undefined): number {
  const here = same(rows, mm), kg = here.reduce((n, r) => n + Number(r.free_kg), 0), pieces = here.reduce((n, r) => n + Number(r.free), 0);
  return kg > 0 && pieces > 0 ? kg / pieces : Number(kgPerM ?? 0) * Number(mm ?? 0) / 1000;
}
export const piecesFor = (kg: number, each: number) => kg > 0 && each > 0 ? Math.max(1, Math.round(kg / each)) : 0;
