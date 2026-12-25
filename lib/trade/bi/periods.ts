import type { Period } from "./types.ts";
const iso = (d: Date) => d.toISOString().slice(0, 10), at = (day: string) => new Date(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => { const d = at(day); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const first = (y: number, m: number) => iso(new Date(Date.UTC(y, m, 1))), last = (y: number, m: number) => iso(new Date(Date.UTC(y, m + 1, 0)));
export const daysBetween = (a: string, b: string) => Math.round((at(b).getTime() - at(a).getTime()) / 864e5) + 1;
/** The dates of a named period, on the India calendar. A week starts on Monday, the financial year on 1 April. */
export function periodDates(p: Period, today: string): { from: string; to: string } | null {
  const d = at(today), y = d.getUTCFullYear(), m = d.getUTCMonth(), monday = addDays(today, -((d.getUTCDay() + 6) % 7)), q = Math.floor(m / 3) * 3, fy = m >= 3 ? y : y - 1;
  switch (p) {
    case "today": return { from: today, to: today }; case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) }; case "week": return { from: monday, to: today }; case "last_week": return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case "month": return { from: first(y, m), to: today }; case "last_month": return { from: first(y, m - 1), to: last(y, m - 1) }; case "quarter": return { from: first(y, q), to: today }; case "last_quarter": return { from: first(y, q - 3), to: last(y, q - 1) };
    case "fy": return { from: first(fy, 3), to: today }; case "last_fy": return { from: first(fy - 1, 3), to: last(fy, 2) }; case "year": return { from: first(y, 0), to: today }; case "days_30": return { from: addDays(today, -29), to: today }; case "days_90": return { from: addDays(today, -89), to: today }; case "days_365": return { from: addDays(today, -364), to: today };
    default: return null;
  }
}
export const PERIOD_LABELS: Record<Period, string> = { today: "Today", yesterday: "Yesterday", week: "This week", last_week: "Last week", month: "This month", last_month: "Last month", quarter: "This quarter", last_quarter: "Last quarter", fy: "This financial year", last_fy: "Last financial year", year: "This calendar year", days_30: "Last 30 days", days_90: "Last 90 days", days_365: "Last 365 days", all: "All dates", custom: "Own dates" };
const DATE = /^\d{4}-\d{2}-\d{2}$/, real = (v: unknown): v is string => typeof v === "string" && DATE.test(v) && !Number.isNaN(at(v).getTime()) && iso(at(v)) === v;
/** Reads the period from an address: a named one, or own dates. Anything unreadable falls back to the report's default. */
export function readPeriod(q: Record<string, unknown>, fallback: Period, today: string): { period: Period; from?: string; to?: string } {
  const named = typeof q.period === "string" && Object.hasOwn(PERIOD_LABELS, q.period) ? q.period as Period : null;
  if ((named === null || named === "custom") && real(q.from) && real(q.to) && q.from <= q.to) return { period: "custom", from: q.from, to: q.to };
  const p = named && named !== "custom" ? named : fallback, d = periodDates(p, today); return d ? { period: p, ...d } : { period: p };
}
