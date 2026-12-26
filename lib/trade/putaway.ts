/** One bundle that waits for a rack, and the places of its site as the database lists them. */
export type WaitingLot = { id: string; site_id: string; sku: string; finish?: string | null; length_mm?: number | string | null; kg?: number | string | null; location_id?: string | null };
export type Place = { id: string; site_id: string; code: string; kind: string; purpose: string; status: string; stores_stock: boolean; frozen?: boolean; capacity_bundles?: number | string | null; capacity_kg?: number | string | null; max_length_mm?: number | string | null; only_finish?: string | null; only_product?: string | null; bundles: number | string; kg: number | string; products?: string | null };
type Load = { bundles: number; kg: number; skus: Set<string> };

const low = (x?: string | null) => (x ?? "").trim().toLowerCase();
/** The same rules as the database, so a plan is seldom refused. The database still decides. */
export const placeFits = (l: WaitingLot, p: Place, load: Pick<Load, "bundles" | "kg">) => p.site_id === l.site_id && p.id !== l.location_id && ["bin", "shelf", "rack"].includes(p.kind) && p.purpose === "storage" && p.stores_stock && p.status === "active" && !p.frozen
  && (!p.only_product || p.only_product === l.sku) && (!p.only_finish || low(p.only_finish) === low(l.finish)) && (!p.max_length_mm || Number(l.length_mm ?? 0) <= Number(p.max_length_mm))
  && (!p.capacity_bundles || load.bundles + 1 <= Number(p.capacity_bundles)) && (!p.capacity_kg || load.kg + Number(l.kg ?? 0) <= Number(p.capacity_kg));
const loadOf = (p: Place): Load => ({ bundles: Number(p.bundles), kg: Number(p.kg), skus: new Set((p.products ?? "").split(", ").filter(Boolean)) });

/**
 * One rack for each bundle. Every bundle placed counts for the next one, so no rack is planned beyond its limit. A bundle goes to its own
 * section first, then to an empty place, then where there is room. Empty means that nothing fits.
 */
export function planPutaway(lots: WaitingLot[], places: Place[]): Record<string, string> {
  const load = new Map(places.map(p => [p.id, loadOf(p)])), plan: Record<string, string> = {}, sorted = [...places].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  for (const l of lots) {
    const free = sorted.filter(p => placeFits(l, p, load.get(p.id)!)), at = (p: Place) => load.get(p.id)!, own = free.find(p => p.only_product === l.sku) ?? free.find(p => at(p).skus.has(l.sku)) ?? free.find(p => at(p).bundles === 0) ?? [...free].sort((a, b) => at(a).bundles - at(b).bundles)[0];
    plan[l.id] = own?.id ?? ""; if (own) { const x = at(own); x.bundles++; x.kg += Number(l.kg ?? 0); x.skus.add(l.sku); }
  }
  return plan;
}
/** Where one bundle may go when the others keep the places chosen for them. */
export function placesFor(l: WaitingLot, lots: WaitingLot[], places: Place[], chosen: Record<string, string>): Place[] {
  return places.filter(p => { const others = lots.filter(x => x.id !== l.id && chosen[x.id] === p.id); return placeFits(l, p, { bundles: Number(p.bundles) + others.length, kg: Number(p.kg) + others.reduce((n, x) => n + Number(x.kg ?? 0), 0) }); });
}
