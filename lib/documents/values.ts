// One reading of a document's values, shared by the screen, the PDF and the spreadsheet so all three always agree.
import { pdfDate, pdfDateTime } from "../pdf/format.ts";
import type { CheckBlock, DocBlock, DocField, FieldType, TableBlock } from "./types.ts";

export type DocEntry = { b: string; r: string; f: string; v: unknown; by?: string | null; at?: string; source?: string };
/** A procedure filed under the document's SOP area. `version` is null until a version has been released. */
export type SopRef = { id: string; title: string; version: number | null };
export type DocContent = { values: Record<string, unknown>; rows: Record<string, Record<string, unknown>[]>; hidden: string[]; sop?: SopRef[] };
export const EMPTY_CONTENT: DocContent = { values: {}, rows: {}, hidden: [] };
export const HIDDEN = "Not shown to your role";

const number = (max: number, min = 0) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: max, minimumFractionDigits: min });
const DECIMAL = number(3), WHOLE = number(0), MONEY = number(2, 2);

/** Empty stays empty: a value nobody recorded is never printed as zero. */
export function formatValue(type: FieldType | "check", value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (type === "check") return value === "yes" ? "Yes" : value === "no" ? "No" : "Not applicable";
  if (type === "yn" || typeof value === "boolean") return value === true || value === "true" ? "Yes" : "No";
  if (type === "num" || type === "int" || type === "money") {
    const n = Number(value);
    return Number.isFinite(n) ? (type === "money" ? MONEY : type === "int" ? WHOLE : DECIMAL).format(n) : String(value);
  }
  if (type === "date") return pdfDate(value, "");
  if (type === "datetime") return pdfDateTime(value, "");
  if (type === "time") return String(value).slice(0, 5);
  const text = typeof value === "object" ? (Array.isArray(value) ? value.join(", ") : JSON.stringify(value)) : String(value);
  return /^[a-z]+(_[a-z0-9]+)+$/.test(text) ? `${text[0].toUpperCase()}${text.slice(1).replaceAll("_", " ")}` : text;
}

export const entryKey = (block: string, row: string, field: string) => `${block}|${row}|${field}`;
export const indexEntries = (entries: DocEntry[]) => new Map(entries.map(e => [entryKey(e.b, e.r, e.f), e]));

export function fieldValue(block: string, field: DocField, content: DocContent, entries: Map<string, DocEntry>): { value: unknown; hidden: boolean } {
  if (!field.src) return { value: entries.get(entryKey(block, "", field.k))?.v ?? null, hidden: false };
  return { value: content.values[`${field.user ? "@" : ""}${field.src}`] ?? null, hidden: content.hidden.includes(field.src) };
}

export type TableRow = { key: string; source: Record<string, unknown>; recorded: Record<string, unknown> };
/** Source rows first, then lines typed or written by hand, in the order they were numbered. */
export function tableRows(block: TableBlock, content: DocContent, entries: DocEntry[]): TableRow[] {
  const rows = new Map<string, TableRow>();
  (content.rows[block.k] ?? []).forEach((source, n) => { const key = String(source._key ?? `s${n + 1}`); rows.set(key, { key, source, recorded: {} }); });
  const typed = entries.filter(e => e.b === block.k).sort((a, b) => Number(a.r.replace(/\D/g, "").slice(0, 9)) - Number(b.r.replace(/\D/g, "").slice(0, 9)));
  for (const e of typed) {
    if (!rows.has(e.r)) rows.set(e.r, { key: e.r, source: {}, recorded: {} });
    rows.get(e.r)!.recorded[e.f] = e.v;
  }
  return [...rows.values()];
}

export type FlatSection = { title: string; columns: { header: string; type: FieldType | "check" }[]; rows: unknown[][] };
/** Every section as a table: a two-column list for fields and checklists, the table itself for tables. */
export function flatten(blocks: DocBlock[], content: DocContent, entries: DocEntry[]): FlatSection[] {
  const index = indexEntries(entries);
  return blocks.flatMap((block): FlatSection[] => {
    if (block.t === "note") return [];
    if (block.t === "check") return [{ title: block.title, columns: [{ header: "Check", type: "text" }, { header: "Result", type: "check" }], rows: checkRows(block, index).map(r => [r.label, formatValue("check", r.value)]) }];
    if (block.t === "fields") return [{ title: block.title, columns: [{ header: "Field", type: "text" }, { header: "Value", type: "text" }, { header: "Unit", type: "text" }],
      rows: block.fields.map(f => { const { value, hidden } = fieldValue(block.k, f, content, index); return [f.label, hidden ? HIDDEN : f.type === "num" || f.type === "int" || f.type === "money" ? value : formatValue(f.type, value), f.unit ?? (f.type === "money" ? "INR" : "")]; }) }];
    return [{ title: block.title, columns: [...block.cols.map(c => ({ header: c.label, type: c.type })), ...block.extra.map(x => ({ header: x.unit ? `${x.label} ${x.unit}` : x.label, type: x.type }))],
      rows: tableRows(block, content, entries).map(r => [...block.cols.map(c => r.source[c.c] ?? null), ...block.extra.map(x => r.recorded[x.k] ?? null)]) }];
  });
}

export function checkRows(block: CheckBlock, entries: Map<string, DocEntry>) {
  return block.items.map(item => ({ ...item, value: entries.get(entryKey(block.k, "", item.k))?.v ?? null }));
}
