// Demand forecasting for one product: plain, testable functions. Sales on days without stock are not read as demand, and a short history says so.
export type Series = { days: number; starts: number; sold: [number, number][]; unmet: [number, number][]; gaps: [number, number][] };
export type Method = "moving_average" | "weighted_average" | "smoothing" | "seasonal" | "intermittent" | "override" | "none";
export type Sufficiency = "enough" | "limited" | "insufficient";
export type Forecast = { method: Method; daily: number; horizons: { days: number; quantity: number; low: number; high: number }[]; sufficiency: Sufficiency; error_percent: number | null; bias: number | null; tested: number; deviation: number; days_known: number; days_with_stock: number; days_sold: number; note: string; spikes: number };
export const HORIZONS = [7, 15, 30, 60, 90];
const mean = (v: number[]) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
export const deviation = (v: number[]) => { const m = mean(v); return v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : 0; };
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Demand of each day since the product first came in. null = there was no stock, so nothing can be learned from that day unless a request was written down. */
export function dailyDemand(s: Series): (number | null)[] {
  const out: (number | null)[] = Array.from({ length: Math.max(0, s.days - s.starts) }, () => 0), put = (day: number, q: number) => { const i = day - s.starts; if (i >= 0 && i < out.length) out[i] = (out[i] ?? 0) + q; };
  for (const [a, b] of s.gaps) for (let d = a; d <= b; d++) { const i = d - s.starts; if (i >= 0 && i < out.length) out[i] = null; }
  for (const [d, q] of s.sold) put(d, Math.max(0, q)); for (const [d, q] of s.unmet) put(d, Math.max(0, q));
  return out;
}
/** One very large order is cut back to a high but usual day, so that it does not raise the forecast for months. */
export function trimSpikes(v: (number | null)[]): { values: (number | null)[]; spikes: number } {
  const sold = v.filter((x): x is number => x !== null && x > 0).sort((a, b) => a - b); if (sold.length < 8) return { values: v, spikes: 0 };
  const at = (p: number) => sold[Math.min(sold.length - 1, Math.floor(p * sold.length))], top = at(0.75) + 3 * (at(0.75) - at(0.25)); let spikes = 0; if (top <= 0) return { values: v, spikes: 0 };
  return { values: v.map(x => { if (x !== null && x > top) { spikes++; return top; } return x; }), spikes };
}
type Model = (history: (number | null)[]) => number;
const known = (h: (number | null)[], n: number) => h.slice(-n).filter((x): x is number => x !== null);
export const MODELS: Record<Exclude<Method, "override" | "none" | "seasonal">, Model> = {
  moving_average: h => mean(known(h, 60)),
  weighted_average: h => { const a = known(h, 30), b = known(h.slice(0, -30), 30), c = known(h.slice(0, -60), 30), parts: [number[], number][] = [[a, 3], [b, 2], [c, 1]], used = parts.filter(([v]) => v.length); const w = used.reduce((n, [, k]) => n + k, 0); return w ? used.reduce((n, [v, k]) => n + mean(v) * k, 0) / w : 0; },
  smoothing: h => { const v = weeks(h); if (!v.length) return 0; let level = v[0]; for (const x of v.slice(1)) level += 0.3 * (x - level); return level; },
  // Croston's method with Syntetos and Boylan's correction: size of an order and time between orders are followed apart.
  intermittent: h => { let size = 0, gap = 0, since = 0, first = true; const a = 0.15; for (const x of h) { if (x === null) continue; since++; if (x > 0) { if (first) { size = x; gap = since; first = false; } else { size += a * (x - size); gap += a * (since - gap); } since = 0; } } return first || gap <= 0 ? 0 : (1 - a / 2) * size / gap; },
};
/** Average demand a day for each full week, oldest first. A week with fewer than three days of stock is left out. */
export function weeks(h: (number | null)[]): number[] { const out: number[] = []; for (let end = h.length; end >= 7; end -= 7) { const v = h.slice(end - 7, end).filter((x): x is number => x !== null); if (v.length >= 3) out.unshift(mean(v)); } return out; }
/** Month factors need two full years. Without them no season is claimed. */
export function seasonFactor(h: (number | null)[], ahead: number): number | null {
  if (h.length < 730) return null; const year = known(h, 365), base = mean(year); if (base <= 0) return null;
  const window = [365, 730].map(back => { const from = h.length - back, v = h.slice(from, from + ahead).filter((x): x is number => x !== null); return v.length ? mean(v) : null; }).filter((x): x is number => x !== null); if (window.length < 2) return null;
  const f = mean(window) / base; return Math.min(2.5, Math.max(0.4, f));
}
/** Walks through the past: forecasts four weeks at a time from what was known then, and measures the miss. */
export function backtest(h: (number | null)[], model: Model, span = 28): { error: number | null; bias: number | null; tested: number; misses: number[] } {
  const misses: number[] = []; let actual = 0, absolute = 0, signed = 0;
  for (let cut = h.length - span; cut >= Math.max(56, h.length - span * 6); cut -= span) { const v = h.slice(cut, cut + span).filter((x): x is number => x !== null); if (v.length < span / 2) continue; const f = model(h.slice(0, cut)), a = mean(v); misses.push(f - a); actual += a; absolute += Math.abs(f - a); signed += f - a; }
  return { error: actual > 0 ? r3(100 * absolute / actual) : null, bias: actual > 0 ? r3(100 * signed / actual) : null, tested: misses.length, misses };
}
export function forecast(s: Series, override?: { daily: number; reason: string } | null, discontinued = false): Forecast {
  const raw = dailyDemand(s), { values: h, spikes } = trimSpikes(raw), stocked = h.filter(x => x !== null).length, sold = h.filter(x => (x ?? 0) > 0).length, base = { days_known: h.length, days_with_stock: stocked, days_sold: sold, spikes };
  const flat = (method: Method, daily: number, sd: number, suff: Sufficiency, note: string, t: { error: number | null; bias: number | null; tested: number } = { error: null, bias: null, tested: 0 }, factor?: (days: number) => number): Forecast => ({ method, daily: r3(daily), deviation: r3(sd), sufficiency: suff, error_percent: t.error, bias: t.bias, tested: t.tested, note, ...base,
    // An 80 % range: demand of single days is treated as independent, and the miss of the past forecasts is added.
    horizons: HORIZONS.map(days => { const q = daily * (factor?.(days) ?? 1) * days, spread = 1.28 * Math.sqrt(days * sd * sd + (t.error === null ? 0 : (q * t.error / 100 * 0.8) ** 2)); return { days, quantity: r3(q), low: r3(Math.max(0, q - spread)), high: r3(q + spread) }; }) });
  if (discontinued) return flat("none", 0, 0, "enough", "Discontinued: no further demand is planned.");
  const seen = h.filter((x): x is number => x !== null), sd = deviation(seen);
  if (override) return flat("override", override.daily, sd, "enough", `Set by a person: ${override.reason}`);
  if (stocked < 28 || sold < 3) return flat(sold ? "moving_average" : "none", sold ? mean(seen) : 0, sd, "insufficient", sold ? "Fewer than 28 days with stock or fewer than 3 days with sales. This is only the plain average so far." : "Nothing has been sold yet, so there is no forecast.");
  const rare = sold / stocked < 0.25, names = (rare ? ["intermittent", "moving_average"] : ["weighted_average", "moving_average", "smoothing"]) as (keyof typeof MODELS)[];
  const ranked = names.map(n => ({ n, t: backtest(h, MODELS[n]) })).sort((a, b) => (a.t.error ?? 1e9) - (b.t.error ?? 1e9)), best = ranked[0], season = seasonFactor(h, 30) !== null, daily = season ? mean(known(h, 365)) : MODELS[best.n](h);   // a season is put on the level of the whole year; the recent level already holds it
  const suff: Sufficiency = stocked >= 90 && best.t.tested >= 2 ? "enough" : "limited";
  return flat(season ? "seasonal" : best.n, daily, sd, suff, `${suff === "limited" ? "A short history: use with care. " : ""}${season ? "The same season of two past years is used." : "Less than two full years of history, so no season is used."}${spikes ? ` ${spikes} unusually large day(s) were cut back.` : ""}`, best.t, season ? d => seasonFactor(h, d) ?? 1 : undefined);
}
