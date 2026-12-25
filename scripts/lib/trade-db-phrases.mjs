// Every sentence the dealer database code can show a person, read from the migrations themselves. A part that is filled in is written as %.
// Used by the Hindi coverage test, so that a new refusal, message or alert without Hindi fails.
import fs from "node:fs"; import path from "node:path";
const text = q => q.slice(1, -1).replaceAll("''", "'");
/** Splits SQL into strings, words and signs. Comments and spaces are dropped. */
const tokens = sql => sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\|\||->>|->|::|[A-Za-z_][\w.]*|\d+(?:\.\d+)?|[^\s\w']/g)?.filter(x => !x.startsWith("--") && !x.startsWith("/*")) ?? [];
/** The arguments of a call whose opening bracket is at `i`. */
function args(t, i) { const out = [[]]; let depth = 0; for (let j = i; j < t.length; j++) { const x = t[j]; if ("([".includes(x)) { if (depth++) out.at(-1).push(x); } else if (")]".includes(x)) { if (!--depth) return out; out.at(-1).push(x); } else if (x === "," && depth === 1) out.push([]); else out.at(-1).push(x); } return out; }
/** What an SQL expression can say: one template for each way through its CASE branches. */
function says(t) {
  while (t[0] === "(" && args(t, 0).length === 1 && args(t, 0)[0].length === t.length - 2) t = t.slice(1, -1);
  if (!t.length || t[0] === "null") return []; const parts = [[]]; let depth = 0, cases = 0;
  for (const x of t) { if ("([".includes(x)) depth++; if (")]".includes(x)) depth--; if (x === "case") cases++; if (x === "||" && !depth && !cases) parts.push([]); else parts.at(-1).push(x); if (x === "end") cases--; }
  if (parts.length > 1) return parts.map(p => { const s = says(p); return s.length ? s : [""]; }).reduce((a, b) => a.flatMap(x => b.map(y => x + y)));
  if (t.length === 1 && t[0].startsWith("'")) return [text(t[0])];
  if (t[0] === "coalesce" || t[0] === "left") { const a = args(t, 1); return (t[0] === "left" ? a.slice(0, 1) : a).flatMap(x => { const s = says(x); return s.length ? s : []; }); }
  if (t[0] === "case") { const out = []; let d = 0, take = null, whole = false; for (const x of t.slice(1, -1)) { if (x === "case") d++; if (!d && (x === "then" || x === "else")) { if (take) out.push(...says(take)); take = []; if (x === "else") whole = true; continue; } if (!d && x === "when") { if (take) out.push(...says(take)); take = null; continue; } if (x === "end") d--; take?.push(x); } if (take) out.push(...(says(take).length ? says(take) : [""])); if (!whole) out.push(""); return out; }
  return ["%"];
}
const CALLS = { trade_alert: [4, 5], trade_ask: [5, 6], trade_sales_person: [1], trade_sales_wait: [1], trade_sales_step: [3], trade_sales_failed: [2] }, LABELS = { trade_txt: 2, trade_num: 2, trade_date: 2, trade_uid: 2 };
/** sentences: template → file. labels: the names of fields that fill the first % of a sentence. */
export function databasePhrases(root = process.cwd()) {
  const dir = path.join(root, "supabase/migrations"), sentences = new Map(), labels = new Map(), add = (m, s, f) => { const v = s.replaceAll("%%", "\u0000").replace(/%+/g, "%").replaceAll("\u0000", "%%").trim(); if (/[A-Za-z]{2}/.test(v) && !/^(undo|bad|request_id)$/.test(v) && !m.has(v)) m.set(v, f); };
  for (const file of fs.readdirSync(dir).filter(f => /^20261224[3-9]\d+_trade_/.test(f))) {
    const t = tokens(fs.readFileSync(path.join(dir, file), "utf8")), where = file.slice(15, -4);
    t.forEach((x, i) => {
      if (x === "raise" && t[i + 1] === "exception" && t[i + 2]?.startsWith("'")) add(sentences, text(t[i + 2]), where);
      // What is written into a row for a person to read, up to the next column.
      if ((x === "error" || x === "note") && t[i + 1] === "=" && t[i + 2]?.startsWith("'")) { let k = i + 2, deep = 0; while (k < t.length && (deep || ![",", ";", "where", ")"].includes(t[k]))) { if (t[k] === "(") deep++; if (t[k] === ")") deep--; k++; } says(t.slice(i + 2, k)).forEach(s => add(sentences, s, where)); }
      if (x === "return" && /^'[A-Z][a-z]+ [^{]*'$/.test(t[i + 1] ?? "")) add(sentences, text(t[i + 1]), where);
      const name = x.split(".").at(-1), open = t[i + 1] === "(" && t[i - 1] !== "function";
      if (open && CALLS[name]) { const a = args(t, i + 1); for (const k of CALLS[name]) if (a[k]) says(a[k]).forEach(s => add(sentences, s, where)); }
      if (open && name in LABELS) { const a = args(t, i + 1)[LABELS[name]]; if (a?.length === 1 && a[0].startsWith("'")) add(labels, text(a[0]), where); }
      if (open && (name === "jsonb_build_object")) { const a = args(t, i + 1); for (let k = 0; k + 1 < a.length; k += 2) if (a[k].length === 1 && ["'message'", "'text'", "'reason'"].includes(a[k][0])) says(a[k + 1]).forEach(s => add(sentences, s, where)); }
    });
  }
  return { sentences, labels };
}
/** Every text of the seeded procedures: when, who, checks, limits and records. */
export function procedurePhrases(root = process.cwd()) {
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/20261224340000_trade_control.sql"), "utf8"), from = sql.indexOf("('material_receiving', 'Material receiving'"), rows = sql.slice(from, sql.indexOf("v(k, t, h, tr, rs, i, ch", from)).split("\n"), out = new Map();
  for (const row of rows) { const v = (row.match(/'(?:[^']|'')*'/g) ?? []).map(text); if (v.length !== 15) continue; [v[1], ...v.slice(3, 6), ...v[6].split("|").map(x => x.split("=")[1]), ...v.slice(7)].forEach(s => { if (!out.has(s)) out.set(s, v[0]); }); }
  return out;
}
