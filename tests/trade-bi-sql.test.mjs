import assert from "node:assert/strict"; import test from "node:test";
import { createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";

// Books, facts, papers, watch and schedules of the dealer system. Expected figures are worked out by hand in the comments.
let f, s, p, boss; const n = Number;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup(); p = f.people; boss = await f.person("biboss", "dealer_admin", s.dealer); }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); };
const line = (qty, more = {}) => ({ product_id: s.track, length_mm: 5000, qty, uom: "piece", ...more }), q = (query, who = boss) => f.read("bi.query", query, who), sp = (key, more = {}, who = boss) => f.read("bi.special", { key, ...more }, who);
const today = async () => (await f.one("select private.business_today()::text d")).d, sum = (rows, k) => Math.round(rows.reduce((t, r) => t + n(r[k] ?? 0), 0) * 100) / 100;
const stock = () => f.receive(s, { bundles: [{ qty: 40, kg: 190 }] });   // 40 pieces of 5 m, 190 kg at 250 = 47,500
const trial = async () => { const r = await sp("trial_balance", { from: "2026-04-01" }, p.money); for (const [a, b] of [["opening_dr", "opening_cr"], ["dr", "cr"], ["closing_dr", "closing_cr"]]) assert.equal(sum(r.rows, a), sum(r.rows, b), `${a} = ${b}`); assert.equal(r.rows.filter(x => x.kind === "unclassified").length, 0, JSON.stringify(r.rows.filter(x => x.kind === "unclassified"))); return Object.fromEntries(r.rows.map(x => [x.account, n(x.closing_dr) - n(x.closing_cr)])); };

/** A small month of business: bought, sold for cash and on credit, returned, cut, counted, paid. */
async function business() {
  const got = await stock(); await f.cmd("customer.terms", { customer_id: s.customer, credit_limit: 100000, credit_days: 10 }, p.money);
  const cash = await f.sell(s, { party_name: "Walk-in buyer", lines: [line(4)], payments: [{ mode: "cash", amount: 6726 }] });
  const credit = await f.sell(s, { customer_id: s.customer, lines: [line(10)], credit: true, payments: [{ mode: "upi", amount: 1000, reference: "U-1" }] });
  return { got, cash, credit };
}

test("OU-B01 every field of every dataset runs, alone and as a total, with and without a period", async () => {
  await business(); const cat = await f.read("bi.catalogue", {}, boss); assert.equal(cat.length, 37); let fields = 0;
  for (const d of cat) { const dims = d.fields.filter(x => x.role === "dim").map(x => x.k), mets = d.fields.filter(x => x.role === "metric").map(x => x.k); assert.ok(dims.length && (mets.length), d.dataset);
    for (let i = 0; i < dims.length; i += 20) await q({ dataset: d.dataset, dims: dims.slice(i, i + 20), metrics: mets.slice(0, 15), from: "2026-04-01", limit: 5, compare: "previous" }).catch(e => assert.fail(`${d.dataset}: ${e.message}`));
    for (let i = 0; i < mets.length; i += 20) await q({ dataset: d.dataset, metrics: mets.slice(i, i + 20) }).catch(e => assert.fail(`${d.dataset}: ${e.message}`)); fields += dims.length + mets.length; }
  assert.ok(fields > 600, `${fields} fields`);
});
test("OU-B02 every analysis runs", async () => {
  await business(); for (const key of ["trial_balance", "balances", "cash_flow", "gst_summary", "budget", "targets", "periods", "stock_series", "turnover", "abc_xyz", "stockout_days", "demand", "cohorts", "affinity", "gst_sales", "sequence_gaps", "duplicates", "dispatch_check", "chain", "omalco_requests", "omalco_account", "omalco_trace"]) assert.ok(Array.isArray((await sp(key).catch(e => assert.fail(`${key}: ${e.message}`))).rows), key);
  assert.ok(Array.isArray((await sp("general_ledger", { account: "Cash" })).rows)); await no(() => sp("omalco_stock"), /Only Omalco/); assert.ok(Array.isArray((await sp("omalco_stock", { unit_id: s.unit }, ids.owner)).rows)); await no(() => sp("nothing"), /Unknown report/);
});
test("OU-B03 the same sale gives the same figures in the report, the ledger, the bill and the statement", async () => {
  await business();
  // 4 + 10 pieces x 4.75 kg = 66.5 kg at 300 = 19,950; cost 66.5 x 250 = 16,625; profit 3,325 = 16.667 %; 50 a kg.
  const r = await q({ dataset: "sales", dims: ["sku"], metrics: ["bills", "qty", "kg", "metres", "feet", "taxable", "tax", "total", "cost", "gp", "margin", "gp_per_kg", "price_per_kg"] });
  assert.deepEqual(r.rows.map(x => [x.sku, n(x.bills), n(x.qty), n(x.kg), n(x.metres), n(x.taxable), n(x.tax), n(x.total), n(x.cost), n(x.gp), n(x.margin), n(x.gp_per_kg), n(x.price_per_kg)]), [[r.rows[0].sku, 2, 14, 66.5, 70, 19950, 3591, 23541, 16625, 3325, 16.667, 50, 300]]);
  assert.equal(n(r.totals.margin), 16.667); assert.equal(n(r.rows[0].feet), 229.659);
  const books = await trial(); assert.equal(books.Sales, -19950); assert.equal(books["Cost of goods sold"], 16625); assert.equal(books["Stock-in-hand"], 47500 - 16625); assert.equal(books["Trade debtors"], 23541 - 6726 - 1000); assert.equal(books.Cash, 6726);
  const st = await q({ dataset: "stock", metrics: ["qty", "kg", "stock_value", "free_kg", "theoretical_kg", "metres"] }); assert.deepEqual([n(st.totals.qty), n(st.totals.kg), n(st.totals.stock_value), n(st.totals.free_kg), n(st.totals.metres)], [26, 123.5, 30875, 123.5, 130]); assert.equal(n(st.totals.stock_value), books["Stock-in-hand"]);
  const bills = await q({ dataset: "bills", dims: ["terms"], metrics: ["bills", "total", "due"], sort: [{ f: "terms" }] }); assert.deepEqual(bills.rows.map(x => [x.terms, n(x.bills), n(x.total), n(x.due)]), [["cash", 1, 6726, 0], ["credit", 1, 16815, 15815]]);
  const cust = await q({ dataset: "customers", dims: ["customer"], metrics: ["due", "sales", "gp"], filters: [{ f: "customer_id", v: s.customer }] }); assert.deepEqual([n(cust.rows[0].due), n(cust.rows[0].sales), n(cust.rows[0].gp)], [15815, 14250, 2375]); assert.equal(n(cust.rows[0].due), books["Trade debtors"]);
  const flow = await sp("cash_flow", { from: "2026-04-01" }); assert.equal(sum(flow.rows, "amount"), n(flow.closing) - n(flow.opening)); assert.equal(n(flow.closing), 7726);
  const gst = await sp("gst_summary"); assert.deepEqual([n(gst.rows[0].taxable), n(gst.rows[0].cgst), n(gst.rows[0].sgst)], [19950, 1795.5, 1795.5]);
  const turn = await sp("turnover", { from: await today(), to: await today() }); assert.equal(turn.rows.length, 1); assert.equal(n(turn.rows[0].sales), 19950); assert.equal(turn.rows[0].abc, "A"); assert.equal(turn.rows[0].xyz, "unknown", "too short a period to judge the variation");
});
test("OU-B04 a return lowers sales, cost and profit; a cancelled bill is in no figure", async () => {
  const { credit } = await business(), doc = await f.read("doc.get", { id: credit.id }), ret = await f.cmd("return.create", { invoice_id: credit.id, reason: "Wrong length supplied", lines: [{ line_id: doc.lines[0].id, qty: 2 }], sop: await f.sop("customer_return") }, p.counter), back = await f.read("doc.get", { id: ret.id });
  await f.cmd("return.inspect", { id: ret.id, note: "Good condition", lines: back.lines.map(l => ({ line_id: l.id, disposition: "resaleable" })) }, p.warehouse);
  // 12 pieces net = 57 kg: 17,100 sales, 14,250 cost.
  const r = await q({ dataset: "sales", metrics: ["taxable", "kg", "cost", "gp", "returns", "returns_kg", "bills"] }); assert.deepEqual(["taxable", "kg", "cost", "gp", "returns", "returns_kg", "bills"].map(k => n(r.totals[k])), [17100, 57, 14250, 2850, 2850, 9.5, 2]);
  const books = await trial(); assert.equal(-(books.Sales + books["Sales returns"]), 17100); assert.equal(books["Cost of goods sold"], 14250);
});
test("OU-B05 nothing outside the field list reaches the database, and values are never read as SQL", async () => {
  await business(); await no(() => q({ dataset: "sales", dims: ["f.taxable; drop table trade_docs"] }), /unknown column/); await no(() => q({ dataset: "trade_docs", dims: ["id"] }), /Choose the data/); await no(() => q({ dataset: "sales", metrics: ["customer"] }), /not used that way/); await no(() => q({ dataset: "sales", dims: ["sku"], sort: [{ f: "customer" }] }), /Sort by a column/);
  const r = await q({ dataset: "sales", dims: ["customer"], metrics: ["taxable"], filters: [{ f: "customer", v: "x' or 1=1 --" }] }); assert.deepEqual(r.rows, []); await no(() => q({ dataset: "sales", dims: ["sku"], filters: [{ f: "length_mm", op: "gt", v: "abc" }] }), /wrong kind of value/); await no(() => q({ dataset: "sales", dims: ["sku"], filters: [{ f: "sku", op: "; delete", v: "a" }] }), /valid filter/);
  const high = await q({ dataset: "sales", dims: ["customer"], metrics: ["taxable"], filters: [{ f: "taxable", op: "gt", v: 6000 }] }); assert.deepEqual(high.rows.map(x => n(x.taxable)), [14250]);
});
test("OU-B06 rights: cost, money, sites and other dealers", async () => {
  await business(); await no(() => q({ dataset: "sales", metrics: ["gp"] }, p.counter), /not visible to your role/); assert.equal(n((await q({ dataset: "sales", metrics: ["taxable"] }, p.counter)).totals.taxable), 19950); await no(() => q({ dataset: "sales", metrics: ["taxable"] }, p.keeper), /does not allow/); await no(() => q({ dataset: "stock", metrics: ["stock_value"] }, p.keeper), /not visible/); await no(() => q({ dataset: "sales", dims: ["sku"], filters: [{ f: "cost", op: "gt", v: 1 }] }, p.counter), /not visible/);
  assert.deepEqual((await q({ dataset: "stock", dims: ["bundle"] }, p.mundka)).rows, [], "a person of another site"); await no(() => q({ dataset: "stock", dims: ["bundle"], site_id: s.ou }, p.mundka), /site you work at/); await no(() => sp("trial_balance", {}, p.seller), /does not allow/);
  const o = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(o.id, { gstin: "08AABCS1234K1ZG", name: "Sharma Aluminium" }); const stranger = await f.person("sharma2", "dealer_admin", o.dealer_id); assert.equal((await q({ dataset: "sales", metrics: ["taxable"] }, stranger)).totals.taxable, null); await no(() => q({ dataset: "sales", metrics: ["taxable"], unit_id: s.unit }, stranger), /another dealer/); await no(() => q({ dataset: "sales", metrics: ["taxable"] }, p.outsider), /no role|Choose the dealer/);
  const batch = await f.read("bi.batch", { queries: [{ dataset: "stock", metrics: ["kg"] }, { dataset: "sales", metrics: ["gp"] }, { key: "nothing" }] }, p.counter); assert.equal(n(batch.results[0].totals.kg), 123.5); assert.equal(batch.results[1].refused, true); assert.ok(batch.results[2].error);
  for (const t of ["trade_vouchers", "trade_papers", "trade_accounts", "trade_records"]) await no(() => f.asUser(`select * from public.${t}`, [], boss), /permission denied/); await no(() => f.asUser("select * from private.trade_f_sales", [], boss), /permission denied/);
});
