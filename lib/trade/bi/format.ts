import { roundHalfAway } from "../../calculations/weight-basis.ts";
import { day, money, qty, when, words } from "../model.ts";
import type { Kind } from "./types.ts";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const month = (v: string) => `${MONTHS[Number(v.slice(5, 7)) - 1] ?? ""} ${v.slice(2, 4)}`;
export const isNumber = (k: Kind) => ["money", "kg", "qty", "int", "percent", "length"].includes(k);
/** One value for reading. A missing value is a dash, never a zero. */
export function show(kind: Kind, v: unknown, t: (s: string) => string = s => s): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (kind) { case "money": return money(v as number); case "kg": return qty(v as number, "", 1); case "qty": return qty(v as number, "", 2); case "int": return qty(v as number, "", 0); case "length": return qty(v as number, "", 1); case "percent": return `${qty(v as number, "", 1)} %`; case "date": return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? day(String(v)) : String(v); case "month": return /^\d{4}-\d{2}/.test(String(v)) ? month(String(v)) : String(v); case "datetime": return when(String(v)); case "yesno": return t(v ? "Yes" : "No"); case "words": return t(words(String(v))); default: return String(v); }
}
/** Table cells keep words whole: short values stay on one line, long text wraps in a column of its own width, and the table scrolls sideways when it needs more room. */
export const cellClass = (k: Kind, v: unknown): string => isNumber(k) ? `whitespace-nowrap text-right tabular-nums ${Number(v) < 0 ? "text-rose-800" : ""}` : k === "text" && String(v ?? "").length > 28 ? "min-w-52 break-words" : "whitespace-nowrap";
/** Short numbers for axes and tiles, in lakh and crore. */
export function short(kind: Kind, v: number): string { const a = Math.abs(v), s = v < 0 ? "-" : "", c = kind === "money" ? "₹" : "", f = (n: number, d: number) => n.toLocaleString("en-IN", { maximumFractionDigits: d }); const n = a >= 1e7 ? `${f(a / 1e7, 2)} Cr` : a >= 1e5 ? `${f(a / 1e5, 2)} L` : a >= 1e4 ? `${f(a / 1e3, 1)} k` : f(a, a < 10 ? 2 : a < 100 ? 1 : 0); return `${s}${c}${n}${kind === "percent" ? " %" : ""}`; }
export function ticks(min: number, max: number, count = 4): number[] { if (Math.abs(max - min) <= Math.max(1e-5, 1e-9 * Math.max(Math.abs(min), Math.abs(max)))) { if (Math.max(Math.abs(max), Math.abs(min)) <= 1e-5) return [0, 1]; min = Math.min(0, min); max = Math.max(0, max); } const raw = (max - min) / count, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= raw) ?? raw, a = Math.floor(min / step + 1e-9) * step, out: number[] = []; for (let v = a; v < max + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6); return out; }
/** The label of a chart's category: dates and states are put into words, names stay as they are. */
export function label(v: unknown, t: (s: string) => string): string { const s = String(v ?? "—"); if (/^\d{4}-\d{2}-01$/.test(s)) return month(s); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`; if (/^\d [A-Z]/.test(s)) return t(s.slice(2)); return /^[a-z]+(_[a-z]+)*$/.test(s) ? t(words(s)) : t(s); }
export const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"], BLUES = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"], OTHER = "#94a3b8", UP = "#008a17", DOWN = "#ec4647";
export const STATUS_COLOR: Record<string, string> = { critical: "#b91c1c", high: "#ea580c", normal: "#d97706", low: "#64748b" };
/** Rounding for percentages and small figures on a screen, by the shared library. */
export const rounded = (v: number, places = 0): number => roundHalfAway(v, places);
