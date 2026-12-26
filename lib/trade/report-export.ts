import { escapeCsvCell } from "../utils/csv.ts";
import { buildXlsx, type XlsxKind } from "../exports/xlsx.ts";
import { dbText } from "./db-text.ts";
import { words } from "./model.ts";
import { tr, type TradeLang } from "./text.ts";
import { reportPeriod, reportTotals, type ReportColumn, type TradeReport } from "./reports.ts";

type DataReport = Extract<TradeReport, { mode: "data" }>;
type Result = { rows: Record<string, any>[]; as_of: string; from: string; to: string; site: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Turns an address bar into report choices; anything the report does not offer is left out. */
export function reportParams(report: DataReport, q: Record<string, string | string[] | undefined>, today: string): Record<string, string> {
  const one = (k: string) => { const v = q[k]; return typeof v === "string" ? v.trim() : ""; }, out: Record<string, string> = {};
  if (report.filters.includes("period")) { const d = reportPeriod(report.period, today); out.from = DATE.test(one("from")) ? one("from") : d.from; out.to = DATE.test(one("to")) ? one("to") : d.to; }
  for (const k of ["site", "product", "customer", "vendor"] as const) if (report.filters.includes(k) && UUID.test(one(`${k}_id`))) out[`${k}_id`] = one(`${k}_id`);
  if (report.filters.includes("status") && report.statuses?.includes(one("status"))) out.status = one("status");
  if (report.filters.includes("category") && one("category")) out.category = one("category").slice(0, 80);
  return { ...out, ...report.preset };
}
const KIND: Partial<Record<ReportColumn["kind"], XlsxKind>> = { money: "currency", kg: "weight", qty: "number", int: "number", length: "number", percent: "number", date: "date", datetime: "datetime" };
const value = (c: ReportColumn, v: unknown, lang: TradeLang) => v === null || v === undefined ? "" : c.kind === "yesno" ? tr(lang, v ? "Yes" : "No") : c.kind === "words" ? (lang === "en" ? String(v).replace(/_/g, " ") : tr(lang, words(String(v)))) : c.kind === "text" && lang !== "en" ? dbText(lang, String(v), true) : KIND[c.kind] && !["date", "datetime"].includes(c.kind) ? Number(v) : v;
function body(report: DataReport, r: Result, lang: TradeLang): unknown[][] {
  const rows = r.rows.map(x => report.columns.map(c => value(c, x[c.k], lang))), t = reportTotals(report.columns, r.rows);
  if (rows.length && Object.keys(t).length) rows.push(report.columns.map((c, i) => c.k in t ? t[c.k] : i === 0 ? tr(lang, "Total") : ""));
  return rows;
}
export const reportWorkbook = (report: DataReport, r: Result, lang: TradeLang = "en") => buildXlsx([{ name: "Report", title: `${tr(lang, report.title)}${report.filters.includes("period") ? ` · ${tr(lang, "{a} to {b}", { a: r.from, b: r.to })}` : ""}${r.site ? ` · ${r.site}` : ""} · ${tr(lang, "live records at {a}", { a: r.as_of })}`, columns: report.columns.map(c => ({ header: tr(lang, c.label), kind: KIND[c.kind] ?? "text", ...(c.kind === "text" ? { width: 24 } : {}) })), rows: body(report, r, lang) }]);
export const reportCsv = (report: DataReport, r: Result, lang: TradeLang = "en") => `\ufeff${[report.columns.map(c => tr(lang, c.label)), ...body(report, r, lang)].map(l => l.map(v => typeof v === "number" ? String(v) : escapeCsvCell(v)).join(",")).join("\r\n")}\r\n`;
