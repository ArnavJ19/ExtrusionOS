// Checks a book: every quoted on-screen name was really on that task's screen, nothing lacks English or Hindi,
// every task has a picture, and the role may open each page. node check.mjs <book>
import { existsSync, readFileSync } from "node:fs";
const id = process.argv[2], book = (await import(`../content/${id}.mjs`)).default, dir = `.tmp-manual/shots/${id}`, bad = [];
const norm = s => s.replace(/[\s*]+/g, " ").replace(/[’‘]/g, "'").trim().toLowerCase(), everything = [];
const load = k => { const f = `${dir}/${k.id}.json`; if (!existsSync(f)) { bad.push(`${k.id}: no pictures`); return ""; } const t = norm(JSON.parse(readFileSync(f, "utf8")).text); everything.push(t); return t; };
const seen = new Map(book.chapters.flatMap(c => c.tasks).map(k => [k.id, load(k)])), all = everything.join("\n") + norm((book.known ?? []).join("\n"));
const labels = v => typeof v === "string" ? [...v.matchAll(/\*\*(.+?)\*\*/g)].map(m => m[1]) : Array.isArray(v) ? v.flatMap(labels) : v && typeof v === "object" ? Object.values(v).flatMap(labels) : [];
let count = 0;
for (const c of book.chapters) {
  for (const k of c.tasks) {
    for (const l of new Set([...labels([k.need, k.when, k.parts?.map(p => p.steps.map(s => s.slice(0, 2)))]), ...(k.fields ?? []).filter(() => !k.noReq).map(f => f[0])])) { count++; const n = norm(l); if (!seen.get(k.id).includes(n)) bad.push(`${k.id}: "${l}" ${all.includes(n) ? "is only on another task's screen" : "WAS NEVER ON SCREEN"}`); }
    for (const l of new Set(labels([k.check, k.wrong]))) { count++; if (!all.includes(norm(l))) bad.push(`${k.id} (check/problem): "${l}" WAS NEVER ON SCREEN`); }
    for (const [i, p] of k.parts.entries()) if (p.shot !== false && !existsSync(`${dir}/${k.id}-${i + 1}.png`)) bad.push(`${k.id}: picture ${i + 1} missing`);
    if (!k.check || !k.who || !k.when || !k.need) bad.push(`${k.id}: a part of the lesson is missing`);
  }
  for (const l of new Set(labels([c.text, c.tables]))) if (!["bold", "मोटे"].includes(l)) { count++; if (!all.includes(norm(l))) bad.push(`chapter "${c.title[0]}": "${l}" WAS NEVER ON SCREEN`); }
}
// Hindi must be Hindi, English must not hold Hindi (names of Hindi buttons aside).
const deva = /[\u0900-\u097F]/, pairs = (v, path) => { if (Array.isArray(v) && v.length >= 2 && typeof v[0] === "string" && typeof v[1] === "string" && v.length <= 3 && !/\.(fields|wrong|do|then|marks|also|covers|screens|glossary|daily|exercise|messages)/.test(path)) { if (!v[0].trim() || !v[1].trim()) bad.push(`${path}: a language is empty`); if (!deva.test(v[1]) && /[a-z]{4}/i.test(v[1]) && v[0] !== v[1]) bad.push(`${path}: Hindi missing: ${v[1].slice(0, 50)}`); } else if (Array.isArray(v)) v.forEach((x, i) => pairs(x, `${path}.${i}`)); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) pairs(x, `${path}.${k}`); };
pairs(book, id);
for (const c of book.chapters) for (const k of c.tasks) { for (const f of k.fields ?? []) if (!f[1] || !deva.test(f[2] ?? "")) bad.push(`${k.id}: field ${f[0]} lacks a language`); for (const w of k.wrong ?? []) if (w.length !== 4 || !deva.test(w[2] + w[3]) || !deva.test(w[3])) bad.push(`${k.id}: problem "${w[0].slice(0, 40)}" lacks Hindi`); }
for (const [n, len, hi] of [["messages", 5, [3, 4]], ["daily", 2, [1]], ["screens", 3, [2]], ["glossary", 3, [2]], ["exercise", 4, [1, 3]]]) for (const r of book[n] ?? []) if (r.length !== len || hi.some(i => !deva.test(r[i]))) bad.push(`${n}: "${r[0].slice(0, 40)}" lacks a language`);
console.log(`${id}: ${count} quoted names checked, ${bad.length} problems`); for (const b of bad) console.log("  " + b); process.exit(bad.length ? 1 : 0);
