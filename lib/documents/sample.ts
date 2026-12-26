// Test data for template previews. Every value is visibly synthetic and nothing is read from or written to the ERP.
import type { DocSpec, FieldType } from "./types.ts";
import type { DocContent, DocEntry } from "./values.ts";

const value = (type: FieldType, label: string, n: number): unknown => ({ num: 100.25 * n, int: 10 * n, money: 1000 * n, date: `2026-01-${String((n % 28) + 1).padStart(2, "0")}`, datetime: `2026-01-${String((n % 28) + 1).padStart(2, "0")}T04:30:00Z`, time: "10:00", yn: true, note: `Sample ${label.toLowerCase()}`, pick: "Sample choice", text: `Sample ${label.toLowerCase().slice(0, 24)}` })[type];
export function sampleContent(spec: DocSpec, rows = 6): { content: DocContent; entries: DocEntry[] } {
  const content: DocContent = { values: {}, rows: {}, hidden: [] }, entries: DocEntry[] = [];
  for (const b of spec.blocks) {
    if (b.t === "fields") for (const [n, f] of b.fields.entries()) { const v = f.type === "pick" ? f.opts?.[0] ?? "Sample" : value(f.type, f.label, n + 1); if (f.src) content.values[`${f.user ? "@" : ""}${f.src}`] = v; else entries.push({ b: b.k, r: "", f: f.k, v }); }
    if (b.t === "check") for (const [n, i] of b.items.entries()) entries.push({ b: b.k, r: "", f: i.k, v: n % 5 === 4 ? "na" : "yes" });
    if (b.t === "table") {
      if (b.cols.length) content.rows[b.k] = Array.from({ length: rows }, (_, n) => ({ _key: `r${n + 1}`, ...Object.fromEntries(b.cols.map(c => [c.c, value(c.type, c.label, n + 1)])) }));
      for (let n = 1; n <= rows; n++) for (const x of b.extra) entries.push({ b: b.k, r: b.cols.length ? `r${n}` : `n${n}`, f: x.k, v: x.type === "pick" ? x.opts?.[0] ?? "Sample" : value(x.type, x.label, n) });
    }
  }
  return { content, entries };
}
