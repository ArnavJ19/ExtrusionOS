// Text that comes from the database, in the person's language. The database keeps English; the Hindi is put together here.
import { HINDI_DB, HINDI_LABELS } from "./hindi-db.ts";
import { HINDI_SOP } from "./hindi-sop.ts";
import { words } from "./model.ts";
import { tr, type TradeLang } from "./text.ts";

type Pattern = { size: number; test: RegExp; hindi: string };
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
let patterns: Pattern[] | null = null;
/** Sentences with a filled-in part; the one with the most fixed letters is tried first, so "% is %" never wins over a longer one. */
const all = () => patterns ??= Object.entries(HINDI_DB).filter(([en]) => /%(?!%)/.test(en.replaceAll("%%", ""))).map(([en, hindi]) => ({ size: en.replace(/[^A-Za-z]/g, "").length, test: new RegExp(`^${en.replaceAll("%%", "\u0000").split("%").map(literal).join("([\\s\\S]*?)").replaceAll("\u0000", "%")}$`), hindi })).sort((a, b) => b.size - a.size);
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
/** A status, field or role that fills a sentence. What has no Hindi, such as a name or a number, stays as it is. */
function word(v: string): string {
  if (HINDI_LABELS[v]) return HINDI_LABELS[v]; if (HINDI_SOP[v]) return HINDI_SOP[v];
  for (const x of [v, cap(v), words(v)]) { const h = tr("hi", x); if (h !== x) return h; }
  return v;
}
/** A filled-in part never ends in one of these: "GRN-1 is posted" is "% is %", not "% posted". */
const HALF = /\b(is|was|has|for|of|to|from|and|are|not|at)$/;
/**
 * One sentence of the database. An unknown one is returned unchanged. `typed` is for a field that a person may have written:
 * there only sentences with many fixed words count, so that nobody's own words are rearranged.
 */
const OWN = /^(Put away|[A-Z]{2,}[A-Z0-9/-]*\d (sold|received|cut|dispatched|staged|reserved|left the site|arrived short|missing on arrival|cancelled|reversed))$/;   // written by the system where a person may also write
export function dbText(lang: TradeLang, text: string | null | undefined, typed = false): string {
  if (!text || lang !== "hi") return text ?? ""; if (typed && OWN.test(text)) typed = false;
  if (/: (added, [\d.]+|removed)(;|$)| → /.test(text)) return text.replace(/\b(quantity|rate|discount) (?=[\d.]+ (?:% )?→)|\bper (kg|piece|metre|foot|unit)\b|: added, |: removed(?=;|$)/g, (m, a?: string, b?: string) => a ? `${{ quantity: "मात्रा", rate: "दर", discount: "छूट" }[a]} ` : b ? `प्रति ${word(b)}` : m === ": added, " ? ": जोड़ा, " : ": हटाया");
  const lead = /^(Overdue|For you): ([\s\S]+)$/.exec(text); if (lead) return HINDI_DB[`${lead[1]}: %`].replace("{1s}", () => dbText(lang, lead[2], typed));
  if (HINDI_DB[text] && !/%(?!%)/.test(text) && (!typed || text.length >= 14)) return HINDI_DB[text].replaceAll("%%", "%");
  if (!typed && text.length < 400 && text.includes(" · ")) return text.split(" · ").map(x => dbText(lang, x)).join(" · ");
  const screen = typed ? text : tr("hi", text); if (screen !== text) return screen; if (text.length > 1200) return text;
  for (const p of all()) { if (typed && p.size < 14) break; const m = p.test.exec(text); if (m && !m.slice(1).some(v => HALF.test(v)) && !(p.size < 6 && [...p.hindi.matchAll(/\{(\d)t\}/g)].some(x => word(m[Number(x[1])]) === m[Number(x[1])]))) return p.hindi.replace(/\{(\d)([tls]?)\}/g, (_, n: string, how: string) => { const v = (m[Number(n)] ?? "").trim(); return how === "t" ? word(v) : how === "l" ? v.split(/,\s*/).map(word).join(", ") : how === "s" ? v.split(/;\s+/).map(x => dbText(lang, x)).join("; ") : v; }).replaceAll("%%", "%").trim(); }
  return text;
}
/** A text of a procedure. One the dealer has rewritten is shown as written. */
export const sopText = (lang: TradeLang, text: string | null | undefined) => (lang === "hi" && text ? HINDI_SOP[text] : undefined) ?? text ?? "";
