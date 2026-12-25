// Turning what a person types into document entries. Times on forms are factory (IST) times.
import type { DocSpec, FieldType } from "./types.ts";
import { entryKey, type DocEntry } from "./values.ts";

export type Draft = Record<string, string>;
export const draftKey = entryKey;

export function toInput(type: FieldType | "check", value: unknown): string {
  if (value === null || value === undefined) return "";
  if (type === "yn") return value === true || value === "true" ? "true" : "false";
  if (type === "datetime") { const t = Date.parse(String(value)); return Number.isNaN(t) ? "" : new Date(t + 19800000).toISOString().slice(0, 16); }
  if (type === "date") return String(value).slice(0, 10);
  if (type === "time") return String(value).slice(0, 5);
  return String(value);
}
export const fromInput = (type: FieldType | "check", value: string): string | null => value.trim() === "" ? null : type === "datetime" ? `${value.length === 16 ? `${value}:00` : value}+05:30` : value.trim();

/** Every field a person fills in, with its type. Fields bound to a source record are left out. */
export function editableTypes(spec: DocSpec): Map<string, FieldType | "check"> {
  const out = new Map<string, FieldType | "check">();
  for (const b of spec.blocks) {
    if (b.t === "fields") for (const f of b.fields) if (!f.src) out.set(`${b.k}|${f.k}`, f.type);
    if (b.t === "table") for (const f of b.extra) out.set(`${b.k}|${f.k}`, f.type);
    if (b.t === "check") for (const f of b.items) out.set(`${b.k}|${f.k}`, "check");
  }
  return out;
}
export function startingDraft(spec: DocSpec, entries: DocEntry[]): Draft {
  const types = editableTypes(spec);
  return Object.fromEntries(entries.map(e => [entryKey(e.b, e.r, e.f), toInput(types.get(`${e.b}|${e.f}`) ?? "text", e.v)]));
}
/** Only what changed is sent, so two people working on different parts do not undo each other. */
export function changedEntries(spec: DocSpec, before: Draft, now: Draft): { b: string; r: string; f: string; v: string | null }[] {
  const types = editableTypes(spec);
  return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(k => (before[k] ?? "") !== (now[k] ?? "")).map(k => { const [b, r, f] = k.split("|"); return { b, r, f, v: fromInput(types.get(`${b}|${f}`) ?? "text", now[k] ?? "") }; });
}
