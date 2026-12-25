// Spreadsheet and CSV versions of a document. They read the same values as the printed page.
import { escapeCsvCell } from "../utils/csv.ts";
import { buildXlsx, type XlsxKind, type XlsxSheet } from "../exports/xlsx.ts";
import type { DocSpec, FieldType } from "./types.ts";
import { flatten, formatValue, type DocContent, type DocEntry } from "./values.ts";
import type { InstanceRow } from "./views.ts";

const KIND: Partial<Record<FieldType | "check", XlsxKind>> = { num: "number", int: "number", money: "currency", date: "date", datetime: "datetime" };
const NUMERIC = ["num", "int", "money"];
export type ExportHead = [string, string][];

export function documentWorkbook(title: string, head: ExportHead, spec: DocSpec, content: DocContent, entries: DocEntry[]): Uint8Array {
  const sheets: XlsxSheet[] = [{ name: "Document", title, columns: [{ header: "Item", kind: "text", width: 22 }, { header: "Value", kind: "text", width: 60 }], rows: head }];
  for (const s of flatten(spec.blocks, content, entries)) sheets.push({ name: s.title, title: `${title}: ${s.title}`, columns: s.columns.map(c => ({ header: c.header, kind: KIND[c.type] ?? "text" })),
    rows: s.rows.map(r => r.map((v, n) => NUMERIC.includes(s.columns[n].type) || KIND[s.columns[n].type] ? v : typeof v === "number" ? v : formatValue(s.columns[n].type, v))) });
  return buildXlsx(sheets);
}

const csvCell = (v: unknown) => typeof v === "number" ? String(v) : escapeCsvCell(v);
export function documentCsv(head: ExportHead, spec: DocSpec, content: DocContent, entries: DocEntry[]): string {
  const lines: unknown[][] = head.map(r => [...r]);
  for (const s of flatten(spec.blocks, content, entries)) { lines.push([], [s.title], s.columns.map(c => c.header)); for (const r of s.rows) lines.push(r.map((v, n) => NUMERIC.includes(s.columns[n].type) ? v : formatValue(s.columns[n].type, v))); }
  return `\ufeff${lines.map(l => l.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function packageRegister(label: string, items: InstanceRow[]): Uint8Array {
  return buildXlsx([{ name: "Register", title: `Documents for ${label}`, columns: [{ header: "Document", kind: "text" }, { header: "Revision", kind: "number" }, { header: "Title", kind: "text", width: 44 }, { header: "Record", kind: "text", width: 26 }, { header: "Status", kind: "text", width: 22 }, { header: "Items missing", kind: "number" }, { header: "Template approved", kind: "text" }, { header: "Created", kind: "datetime" }, { header: "Created by", kind: "text" }],
    rows: items.map(i => [i.number, i.revision, i.title, i.label, formatValue("text", i.state.includes("_") ? i.state : `${i.state[0].toUpperCase()}${i.state.slice(1)}`), i.missing, i.template_approved ? "Yes" : "No", i.created_at, i.created_by]) }]);
}
