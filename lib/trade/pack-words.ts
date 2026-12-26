// How a combined report puts a figure into words: the same on the screen and in the PDF.
import { show } from "./bi/format.ts";
import type { Column, Row } from "./bi/types.ts";
import { day, words } from "./model.ts";
import type { Card, Pack, PackChoices } from "./packs.ts";
export type T = (text: string, vars?: Record<string, unknown>) => string;
/** Words of the report itself; everything else in a text column belongs to the dealer and stays as written. */
const FIXED = new Set(["line", "source", "against"]);
export function packCell(k: Column, row: Row, t: T, own: (text: string, typed?: boolean) => string): string {
  const v = row[k.k]; if (v === null || v === undefined || v === "") return "—"; if (v === "Total") return t("Total"); if (k.k === "result") return String(v).split(", ").map(x => t(words(x.replace(/ /g, "_")))).join(", "); if (row.plain && k.k === "value") return t(words(String(v)));
  if (k.kind === "text") return FIXED.has(k.k) || v === "Total" || v === "All sites" ? t(String(v)) : own(String(v), k.k !== "title"); return show(k.kind, v, t).replace("₹", "").trim();
}
export const cardValue = (c: Card, t: T) => `${show(c.kind, c.value, t)}${c.kind === "kg" && c.value !== null ? " kg" : ""}`;
/** A period in words: one day, or from and to. */
export const packPeriod = (p: Pack, c: PackChoices, t: T) => p.when === "bundle" ? t("All entries") : p.when === "now" ? day(c.to) : p.when === "moment" && c.time ? `${day(c.to)}, ${c.time}` : c.from === c.to ? day(c.to) : t("{a} to {b}", { a: day(c.from), b: day(c.to) });
