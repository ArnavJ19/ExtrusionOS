// The template designer works on a copy of the spec. It offers only approved bindings; the database checks them again.
import columns from "./source-columns.json" with { type: "json" };
import { columnLabel, typeOfColumn } from "./labels.ts";
import { PERIOD_FIELDS, slug } from "./parse.ts";
import type { DocBlock, DocField, DocSpec, FieldType } from "./types.ts";
import { ANCHORS } from "./sources.ts";

export type Binding = { src: string; label: string; type: FieldType; user: boolean };
const aliases = (columns as unknown as { anchors: Record<string, Record<string, { table: string; cols: Record<string, string> }>> }).anchors;
const NAME = new Map(ANCHORS.map(a => [a.key, a.label]));
const PRIVATE = /^(id|company_id|branch_id|plant_id|deleted_at|deleted_by|updated_at|updated_by|row_version|search_.*|.*token.*|.*hash.*)$/;

export function bindingsFor(anchor: string, calcs: Record<string, string> | null): Binding[] {
  const out: Binding[] = [];
  if (anchor === "period" || anchor === "shift") for (const p of PERIOD_FIELDS) out.push({ src: `period.${p}`, label: `Period: ${columnLabel(p)}`, type: p === "from" || p === "to" ? "date" : "text", user: false });
  for (const [alias, { cols }] of Object.entries(aliases[anchor] ?? {})) for (const [col, pg] of Object.entries(cols)) {
    const person = pg === "uuid" && /(_by|_user_id|_id_by)$/.test(col);
    if (PRIVATE.test(col) || (pg === "uuid" && !person) || /json|\[\]|bytea/.test(pg)) continue;
    out.push({ src: `${alias}.${col}`, label: `${NAME.get(alias) ?? columnLabel(alias)}: ${columnLabel(col)}`, type: person ? "text" : typeOfColumn(col, pg), user: person });
  }
  for (const [c, pg] of Object.entries(calcs ?? {})) out.push({ src: `calc.${c}`, label: `Worked out: ${columnLabel(c)}`, type: typeOfColumn(c, pg), user: false });
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

export function freeKey(label: string, used: string[]): string { const base = slug(label).slice(0, 40); let key = base, n = 2; while (used.includes(key)) key = `${base}_${n++}`; return key; }

/** What changed between two revisions, in plain words. */
export function compareSpecs(before: DocSpec, after: DocSpec): string[] {
  const out: string[] = [];
  if (before.size !== after.size) out.push(`Paper: ${before.size} to ${after.size}`);
  if (before.signers.join() !== after.signers.join()) out.push(`Signatures: ${before.signers.join(", ") || "none"} to ${after.signers.join(", ") || "none"}`);
  const name = (b: DocBlock) => b.t === "note" ? `note "${b.text.slice(0, 40)}"` : `"${b.title}"`, old = new Map(before.blocks.map(b => [b.k, b])), now = new Map(after.blocks.map(b => [b.k, b]));
  for (const b of before.blocks) if (!now.has(b.k)) out.push(`Removed section ${name(b)}`);
  const parts = (b: DocBlock): { k: string; text: string; label: string }[] => b.t === "fields" ? b.fields.map(f => ({ k: f.k, label: f.label, text: JSON.stringify(f) })) : b.t === "check" ? b.items.map(i => ({ k: i.k, label: i.label, text: i.label })) : b.t === "table" ? [...b.cols.map(c => ({ k: `c:${c.c}`, label: c.label, text: JSON.stringify(c) })), ...b.extra.map((f: DocField) => ({ k: f.k, label: f.label, text: JSON.stringify(f) }))] : [{ k: "text", label: "wording", text: b.text }];
  for (const b of after.blocks) {
    const was = old.get(b.k); if (!was) { out.push(`Added section ${name(b)}`); continue; }
    if (b.t !== "note" && was.t !== "note" && b.title !== was.title) out.push(`Renamed "${was.title}" to "${b.title}"`);
    const a = new Map(parts(was).map(x => [x.k, x])), z = new Map(parts(b).map(x => [x.k, x]));
    for (const [k, x] of a) if (!z.has(k)) out.push(`${name(b)}: removed "${x.label}"`);
    for (const [k, x] of z) { const w = a.get(k); if (!w) out.push(`${name(b)}: added "${x.label}"`); else if (w.text !== x.text) out.push(`${name(b)}: changed "${w.label}"`); }
  }
  if (!out.length && JSON.stringify(before) !== JSON.stringify(after)) out.push("Only the order or line count changed");
  return out;
}
