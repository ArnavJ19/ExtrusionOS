import { roundHalfAway } from "../calculations/weight-basis.ts";

// What a counter can still do without a connection. The pack is a copy the person chose to keep on this device; it is never
// a source of truth: the server prices, checks and numbers every sale again when it arrives.
export type PackRate = { site_id: string; class: string; rate: string; basis: string };
export type PackProduct = { id: string; sku: string; name: string; kind: string; uom: string; finish: string | null; colour: string | null; series: string | null; kg_per_m: number | string | null; lengths: number[]; pieces_per_bundle: number | null; gst: number | string | null; ready: boolean; banded: boolean; rates: PackRate[] };
export type PackLot = { id: string; code: string; token: string | null; product_id: string; site_id: string; length_mm: number | string | null; free: number | string; status: string; location: string | null };
export type PackCustomer = { id: string; name: string; phone: string | null; city: string | null; price_class: string; special: boolean };
export type Pack = { at: string; day: string; single_piece_always: boolean; scan_rule?: boolean; lots: PackLot[]; products: PackProduct[]; customers: PackCustomer[]; open_docs: string[] };
export type OfflineLine = { product_id: string; qty: string | number; uom: string; length_mm?: number | string; billed_kg?: number | string; discount_pct?: number | string };
export type Estimate = { lines: { rate: number | null; rate_basis: string | null; kg: number; billed_kg: number; weight_basis: string; gst_percent: number; taxable: number; qty: number; problems: { code: string; text: string }[] }[]; totals: { subtotal: number; taxable: number; grand_total: number; kg: number; pieces: number }; problems: { code: string; text: string }[] };

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const has = (q: string, ...parts: (string | null | undefined)[]) => { const text = parts.filter(Boolean).join(" "); return !q.trim() || text.toLowerCase().includes(q.trim().toLowerCase()) || (squash(q).length > 1 && squash(text).includes(squash(q))); };
const stockOf = (pack: Pack, product: string) => { const m = new Map<string, { site_id: string; site: string; length_mm: number | null; free: number; location: string | null }>(); for (const l of pack.lots) if (l.product_id === product && l.status === "available" && Number(l.free) > 0) { const k = `${l.site_id}:${l.length_mm}`, s = m.get(k) ?? { site_id: l.site_id, site: "", length_mm: l.length_mm === null ? null : Number(l.length_mm), free: 0, location: l.location }; s.free += Number(l.free); m.set(k, s); } return [...m.values()]; };

/** Answers the few reads that work from the pack, in the shape the server uses. Anything else needs the connection. */
export function packRead(pack: Pack, view: string, params: Record<string, any>, siteName: (id: string) => string): { success: true; data: any } | null {
  const q = String(params.search ?? ""), size = Number(params.size ?? 12), page = <T,>(rows: T[]) => ({ success: true as const, data: { rows: rows.slice(0, size), total: rows.length, page: 1, size } });
  if (view === "products") return page(pack.products.filter(p => (!params.kind || p.kind === params.kind) && has(q, p.sku, p.name, p.finish, p.colour, p.series)).map(p => ({ ...p, stock: stockOf(pack, p.id).map(s => ({ ...s, site: siteName(s.site_id) })) })));
  if (view === "customers") return page(pack.customers.filter(c => has(q, c.name, c.phone, c.city)));
  const byId = new Map(pack.products.map(p => [p.id, p])), lot = (l: PackLot) => { const p = byId.get(l.product_id); return { id: l.id, lot_code: l.code, product_id: l.product_id, sku: p?.sku ?? "", name: p?.name ?? "", uom: p?.uom ?? "pcs", length_mm: l.length_mm, qty: l.free, free: l.free, status: l.status, location: l.location, site: siteName(l.site_id), site_id: l.site_id }; };
  if (view === "stock") return page(pack.lots.filter(l => (!params.site_id || l.site_id === params.site_id) && (!params.status || params.status !== "free" || Number(l.free) > 0) && has(q, l.code, byId.get(l.product_id)?.sku, l.location)).map(lot));
  if (view === "scan") { const code = String(params.code ?? "").replace(/[?#].*$/, "").replace(/^.*\//, "").trim(), l = pack.lots.find(x => x.token === code || squash(x.code) === squash(code)); return { success: true, data: l ? { kind: "lot", offline: true, ...lot(l) } : { kind: null, message: "This label is not in the copy on this device. Check it again when the connection returns." } }; }
  return null;
}

/** The same arithmetic as private.trade_price_doc, for the plain cases only. A case it does not know is a problem, never a guess. */
export function estimate(pack: Pack, site: string, customer: PackCustomer | null, lines: OfflineLine[]): Estimate {
  const klass = customer?.price_class ?? "retail", taxed = new Map<number, number>(), problems: Estimate["problems"] = [];
  const out = lines.map(l => {
    const p = pack.products.find(x => x.id === l.product_id), own: Estimate["problems"] = [], bad = (code: string, text: string) => own.push({ code, text }), qty = Number(l.qty), profile = p?.kind === "profile", length = Number(l.length_mm ?? 0);
    const rate = p?.rates.find(r => r.site_id === site && r.class === klass) ?? null, gst = Number(p?.gst ?? 0);
    if (!p) bad("unknown", "This product is not in the copy on this device");
    else {
      if (customer?.special) bad("special", `${customer.name} has special prices, which need the connection`);
      if (p.banded) bad("banded", `The price of ${p.sku} depends on the quantity, which needs the connection`); else if (!rate) bad("missing_price", `No approved price for ${p.sku}`);
      if (!p.ready) bad("tax", `The GST details of ${p.sku} are not complete`);
      if (l.uom !== (profile ? "piece" : p.uom)) bad("unit", `Without a connection, ${p.sku} is sold by the ${profile ? "piece" : p.uom}`);
      if (!Number.isInteger(qty) && (profile || ["piece", "set", "box", "packet", "roll"].includes(p.uom))) bad("whole", "Enter whole pieces");
      if (profile && !length) bad("length", `Enter the length of ${p.sku}`);
      if (Number(l.discount_pct ?? 0) > 0) bad("discount", "A discount needs the connection");
      const same = lines.filter(x => x.product_id === l.product_id && Number(x.length_mm ?? 0) === length).reduce((n, x) => n + Number(x.qty), 0);
      if (profile && qty === 1 && same === 1 && rate && (pack.single_piece_always || rate.basis !== "piece")) bad("single_piece", `One piece of ${p.sku} needs a piece price from the Sales Manager`);
    }
    const kg = profile ? roundHalfAway(Number(p?.kg_per_m ?? 0) * length / 1000 * qty, 3) : 0, billed = l.billed_kg ? Number(l.billed_kg) : kg, r = Number(rate?.rate ?? 0);
    if (profile && l.billed_kg && Math.abs(billed - kg) > kg * 0.5) bad("weight", "The weight is more than 50 % away from the calculated weight. Check the scale.");
    const times = rate?.basis === "kg" ? billed : rate?.basis === "metre" ? qty * length / 1000 : rate?.basis === "foot" ? qty * length / 304.8 : rate?.basis === "bundle" ? (p?.pieces_per_bundle ? qty / p.pieces_per_bundle : NaN) : qty;
    if (Number.isNaN(times)) bad("bundle", `Record the pieces per bundle of ${p?.sku}`);
    const taxable = own.length || Number.isNaN(times) ? 0 : roundHalfAway(r * times, 2);
    taxed.set(gst, roundHalfAway((taxed.get(gst) ?? 0) + taxable, 2)); problems.push(...own);
    return { rate: rate ? r : null, rate_basis: rate?.basis ?? null, kg, billed_kg: billed, weight_basis: l.billed_kg ? "measured" : profile ? "theoretical" : "none", gst_percent: gst, taxable, qty, problems: own };
  });
  const taxable = roundHalfAway(out.reduce((n, l) => n + l.taxable, 0), 2), tax = [...taxed].reduce((n, [g, t]) => n + roundHalfAway(t * g / 100, 2), 0);
  return { lines: out, problems, totals: { subtotal: taxable, taxable, grand_total: roundHalfAway(taxable + tax, 2), kg: roundHalfAway(out.reduce((n, l) => n + l.billed_kg, 0), 3), pieces: out.reduce((n, l) => n + l.qty, 0) } };
}

/** Work that may wait on the device: each is one physical fact, checked by the server when it arrives. Everything else needs the connection. */
export const OFFLINE_COMMANDS: Record<string, string> = { "offline.sale": "Offline sale", "count.record": "Counted bundle", "count.unidentified": "Material without a label", "lot.move": "Rack move", "lot.damage": "Damage", "receipt.verify": "Verified delivery line", "order.pick": "Picked bundle", "order.stage": "Staged bundle" };
/** A slip number a person can read out: the day, the time and two letters of the device. */
export const slipNumber = (code: string, now: Date, device: string) => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now), v = (t: string) => p.find(x => x.type === t)?.value ?? "00"; return `${code}-OFF-${v("month")}${v("day")}-${v("hour")}${v("minute")}${v("second")}${device}`; };
