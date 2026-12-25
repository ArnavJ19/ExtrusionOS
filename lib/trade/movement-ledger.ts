// The movement ledger of the earlier Om Udyog system: its periods, names and figures. The database reads the movements.
import type { TradeLang } from "./text.ts";
export const LEDGER_TYPES: Record<string, string> = {
  receipt: "Receipt", sale: "Sale", issue: "Issue", transfer: "Transfer", return: "Return", adjustment_in: "Adjustment in", adjustment_out: "Adjustment out", damage: "Damage", scrap: "Scrap", location_transfer: "Location transfer", split: "Split", merge: "Merge", reversal: "Reversal",
  cutting: "Cutting", remnant: "Remnant", hold: "On hold", hold_released: "Released from hold", supplier_return: "Return to supplier",
};
const LEDGER_TYPES_HI: Record<string, string> = {
  receipt: "प्राप्ति", sale: "बिक्री", issue: "निकासी", transfer: "ट्रांसफर", return: "वापसी", adjustment_in: "सुधार, बढ़ा", adjustment_out: "सुधार, घटा", damage: "क्षति", scrap: "स्क्रैप", location_transfer: "रैक बदली", split: "बँटवारा", merge: "मिलाया गया", reversal: "उलटी प्रविष्टि",
  cutting: "कटिंग", remnant: "बचा टुकड़ा", hold: "रोका गया", hold_released: "रोक से छूटा", supplier_return: "सप्लायर को वापसी",
};
/** The name of a kind of movement. Its Hindi stands here: on a button the same English word is a command ("Issue"), in the ledger it is a kind of entry. */
export const ledgerType = (kind: string, lang: TradeLang) => (lang === "hi" ? LEDGER_TYPES_HI[kind] : undefined) ?? LEDGER_TYPES[kind] ?? kind;
export const LEDGER_PERIODS = { today: "Today", yesterday: "Yesterday", this_week: "This week", last_week: "Last week", last_7: "Last 7 days", this_month: "This month", last_month: "Last month", last_30: "Last 30 days", this_fy: "This financial year", custom: "Custom dates" } as const;
export type LedgerPeriod = keyof typeof LEDGER_PERIODS;
export const MAX_LEDGER_DAYS = 400;
const DAY = 864e5, iso = (d: Date) => d.toISOString().slice(0, 10), real = (v: string | null | undefined) => { if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && iso(d) === v ? d : null; };
/** A preset or two dates as a period of Indian business days. Weeks start on Monday, the financial year on 1 April. */
export function ledgerPeriod(q: { period?: string | null; from?: string | null; to?: string | null }, today: string): { preset: LedgerPeriod; from: string; to: string; label: string } | { error: string } {
  const preset = (q.period && Object.hasOwn(LEDGER_PERIODS, q.period) ? q.period : "today") as LedgerPeriod, t = new Date(`${today}T00:00:00Z`), y = t.getUTCFullYear(), m = t.getUTCMonth(), week = (t.getUTCDay() + 6) % 7, back = (n: number) => new Date(t.getTime() - n * DAY); let from = t, to = t;
  switch (preset) {
    case "yesterday": from = to = back(1); break; case "this_week": from = back(week); break; case "last_week": from = back(week + 7); to = back(week + 1); break; case "last_7": from = back(6); break; case "last_30": from = back(29); break;
    case "this_month": from = new Date(Date.UTC(y, m, 1)); break; case "last_month": from = new Date(Date.UTC(y, m - 1, 1)); to = new Date(Date.UTC(y, m, 0)); break; case "this_fy": from = new Date(Date.UTC(m >= 3 ? y : y - 1, 3, 1)); break;
    case "custom": { const a = real(q.from), b = real(q.to); if (!a || !b) return { error: "Choose both a start and an end date." }; if (b < a) return { error: "The end date is before the start date." }; if ((b.getTime() - a.getTime()) / DAY + 1 > MAX_LEDGER_DAYS) return { error: "Choose a range of at most 400 days." }; from = a; to = b; break; }
  }
  return { preset, from: iso(from), to: iso(to), label: LEDGER_PERIODS[preset] };
}
export const movementNo = (no: number | string) => `MV-${String(no).padStart(6, "0")}`;
/** System tokens are clipped and the note capped, so one long import note cannot stretch a row over half a page. */
export function shortReference(note: string | null | undefined, max = 90): string { if (!note) return ""; const text = note.split(/\s+/).map(w => w.length > 24 ? `${w.slice(0, 20)}…` : w).join(" "); return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text; }

export type BalanceMovement = { id: string; order: number; lotId: string; productId: string; siteId: string; kgAfter: number };
/** The earlier system's own rule for the stock left of a product at a site: the latest weight of each of its bundles there. The tests hold the database to it. */
export function profileStockAfter(movements: BalanceMovement[]): Map<string, number> {
  const lots = new Map<string, { site: string; kg: number }>(), totals = new Map<string, number>(), out = new Map<string, number>(), add = (k: string, kg: number) => { const v = (totals.get(k) ?? 0) + kg; totals.set(k, v); return v; };
  for (const m of [...movements].sort((a, b) => a.order - b.order)) { const was = lots.get(m.lotId); if (was) add(`${m.productId}|${was.site}`, -was.kg); lots.set(m.lotId, { site: m.siteId, kg: m.kgAfter }); out.set(m.id, Math.round(add(`${m.productId}|${m.siteId}`, m.kgAfter) * 1000) / 1000); }
  return out;
}
