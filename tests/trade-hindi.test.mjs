import assert from "node:assert/strict"; import { readFileSync, readdirSync } from "node:fs"; import test from "node:test";
import { databasePhrases, procedurePhrases } from "../scripts/lib/trade-db-phrases.mjs"; import { dbText, sopText } from "../lib/trade/db-text.ts"; import { HINDI_DB, HINDI_LABELS } from "../lib/trade/hindi-db.ts"; import { HINDI_SOP } from "../lib/trade/hindi-sop.ts"; import { numberToHindiWordsINR } from "../lib/utils/number-to-hindi-words.ts";
import { screenPhrases } from "../scripts/lib/trade-phrases.mjs"; import { HINDI as OWN } from "../lib/trade/hindi.ts"; import { HINDI_BI } from "../lib/trade/bi/hindi.ts"; import { tr } from "../lib/trade/text.ts"; import { words } from "../lib/trade/model.ts";
const HINDI = { ...HINDI_BI, ...OWN };

test("OU-H01 every phrase a dealer screen can show has Hindi, with the same filled-in parts", () => {
  const all = screenPhrases(), missing = [...all].filter(([s]) => tr("hi", s) === s && !Object.hasOwn(HINDI, s)).map(([s, where]) => `${where}: ${s}`);
  assert.ok(all.size > 1300, `${all.size} phrases`); assert.deepEqual(missing, []);
  const parts = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(); for (const [en, hi] of Object.entries(HINDI)) assert.equal(parts(hi), parts(en), en);
});
test("OU-H02 every status the database gives a document or bundle has Hindi", () => {
  const sql = readdirSync("supabase/migrations").filter(f => /^20261224[34]/.test(f)).map(f => readFileSync(`supabase/migrations/${f}`, "utf8")).join("\n"), at = sql.indexOf("create function private.trade_transitions"), found = new Set([...sql.slice(at, at + 4500).matchAll(/'([a-z_>\s]+)'/g)].flatMap(m => m[1].split(/[>\s]+/)).filter(x => x.length > 1 && x !== "then"));
  assert.ok(found.size > 30); assert.deepEqual([...found].filter(s => tr("hi", words(s)) === words(s)), []);
});
test("OU-H03 names and numbers are filled in, never translated, and an empty part disappears", () => {
  assert.equal(tr("hi", "Remove {name}? PINs stop working on it.", { name: "Open" }), "Open हटाएँ? उस पर PIN काम नहीं करेंगे।"); assert.equal(tr("en", "Stopped on {at}{note}", { at: "1 Jan", note: null }), "Stopped on 1 Jan"); assert.equal(tr("hi", "Raman Fabricators"), "Raman Fabricators"); assert.equal(tr("en", "{a} {b}", { a: "{b}", b: 2 }), "{b} 2", "typed text is not read as a template");
});
test("OU-H04 every sentence the database can show has Hindi, with every filled-in part kept", () => {
  // Faults of the program itself, not messages for a person at work.
  const fault = /^(Unknown |The (gateway|function|identity|accounting entry|delivery rule) |Stock (lots|balances) |Lot % |Reservations are |Approvals are |Bundle % has no ledger)/, { sentences, labels } = databasePhrases();
  assert.ok(sentences.size > 700 && labels.size > 250, `${sentences.size} ${labels.size}`); assert.deepEqual([...sentences.keys()].filter(s => !fault.test(s) && !Object.hasOwn(HINDI_DB, s)), []);
  for (const [en, hi] of Object.entries(HINDI_DB)) { const n = en.replaceAll("%%", "").split("%").length - 1, used = new Set([...hi.matchAll(/\{(\d)[tls]?\}/g)].map(m => Number(m[1]))), lost = Array.from({ length: n }, (_, i) => i + 1).filter(i => !used.has(i)); assert.ok(Math.max(0, ...used) <= n, en); if (!["Your role at this dealer does not allow this%", "% % discount is above your limit of % %"].includes(en)) assert.deepEqual(lost, [], en); }
  assert.deepEqual([...labels.keys()].filter(l => !Object.hasOwn(HINDI_LABELS, l) && tr("hi", l) === l), [], "names of fields");
});
test("OU-H05 database sentences are put into Hindi; names, numbers and what a person typed stay as they are", () => {
  const same = [["GSTIN is required.", "GSTIN ज़रूरी है।"], ["Choose a supplier.", "सप्लायर चुनें।"], ["OU-GRN-0001 is posted", "OU-GRN-0001 अभी “पोस्ट हुआ” है"], ["Discrepancies: short, weight", "अंतर: कम, वज़न"], ["Credit approval is needed: Outstanding would be 5000 against a limit of 1000", "उधार की स्वीकृति चाहिए: 1000 की सीमा पर बकाया 5000 हो जाएगा"], ["Overdue: OU-1 needs inspection", "समय निकल गया: OU-1 की जाँच चाहिए"], ["The weight on line 3 is more than 50 % away from 20 kg. Check the scale reading.", "लाइन 3 का वज़न 20 kg से 50 % से ज़्यादा अलग है। काँटे की रीडिंग जाँचें।"]]; for (const [en, hi] of same) assert.equal(dbText("hi", en), hi);
  for (const typed of ["Open", "Sample", "Closed", "Raman is a good customer", "Stock for Diwali", "Sent from Mundka to Paharganj"]) assert.equal(dbText("hi", typed, true), typed); assert.equal(dbText("en", "GSTIN is required."), "GSTIN is required."); assert.equal(dbText("hi", null), ""); assert.equal(dbText("hi", "x".repeat(5000)).length, 5000);
  const from = Date.now(); for (let i = 0; i < 200; i++) dbText("hi", `${"is for to from % of ".repeat(40)}${i}`); assert.ok(Date.now() - from < 3000, "a long text does not slow the page");
});
test("OU-H08 every alert of the daily watch has Hindi, and so have the reasons the system writes in the stock ledger", () => {
  const sql = readFileSync("supabase/migrations/20261224530000_trade_intelligence.sql", "utf8"), a = sql.indexOf("create function private.trade_watch_rows"), rows = sql.slice(a, sql.indexOf("create function private.trade_watch(", a)), fixed = [...rows.matchAll(/, '([A-Z][^']{8,}\.)' from/g)].map(m => m[1]); assert.ok(fixed.length > 10, String(fixed.length));
  const filled = ["Movement chain broken: OU-B-1", "OU-SC-1: OU-B-2 is short by 3", "OU-B-1 has 2 working QR codes", "OUC/26/1 left without an e-way bill number", "OU-GRN-1 has waited 30 hours for its check", "OU-GRN-1 of Raman has no bill yet", "OM-2045 covers 400 days of sales", "Raman owes 500 against a limit of 100", "OUI/1 of Raman is overdue for 40 days", "OUI/1 was sold below cost", "OUI/1 has a low margin", "OUI/1 carries a discount of 12.0 %", "Counter closed with a cash difference of 500.00", "Raman has 500 on account", "OU-B-1 was corrected by 40 kg", "OU-JV-1 was dated 01 Dec 2026 and entered on 04 Dec 2026", "OUI/1 looks like OUI/2", "OU-PO-1 from Raman is 4 days late", "OUI/1 is billed and not handed over", "OUI/1 gave credit above the limit without approval", "30 on hand. Pause buying or offer it.", "500 is due.", "Sales 100, cost 200.", "Billed by Raman."];
  const words = /\b(is|was|has|for|of|and|the|or|by|with|on|owes|covers|looks)\b/; for (const s of [...fixed, ...filled]) { const h = dbText("hi", s); assert.notEqual(h, s); assert.doesNotMatch(h, words, s); }
  for (const s of ["Put away", "OUI/26/000001 sold", "OU-GRN-2026-000001 received", "OUT/26/000001 dispatched", "OUO/26/000001 staged", "OUO/26/000001 reserved", "OU-CUT-1 cut"]) assert.match(dbText("hi", s, true), /[\u0900-\u097f]/, s); assert.equal(dbText("hi", "Material received", true), "Material received");
});
test("OU-H06 the procedures have Hindi as first set up; a text the dealer rewrote is shown as written", () => {
  assert.deepEqual([...procedurePhrases().keys()].filter(s => !Object.hasOwn(HINDI_SOP, s)), []); assert.equal(sopText("hi", "Every bundle counted"), "हर बंडल गिना"); assert.equal(sopText("hi", "Count twice, Ramesh"), "Count twice, Ramesh"); assert.equal(sopText("en", "Every bundle counted"), "Every bundle counted");
});
test("OU-H07 rupees in Hindi words", () => {
  for (const [n, hi] of [[0, "शून्य रुपये मात्र"], [1, "एक रुपये मात्र"], [21.5, "इक्कीस रुपये और पचास पैसे मात्र"], [100, "एक सौ रुपये मात्र"], [5044.5, "पाँच हज़ार चौवालीस रुपये और पचास पैसे मात्र"], [230000, "दो लाख तीस हज़ार रुपये मात्र"], [12345678.99, "एक करोड़ तेईस लाख पैंतालीस हज़ार छह सौ अठहत्तर रुपये और निन्यानवे पैसे मात्र"]]) assert.equal(numberToHindiWordsINR(n), hi);
});
