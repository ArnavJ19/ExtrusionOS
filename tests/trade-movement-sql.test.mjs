import assert from "node:assert/strict"; import test from "node:test";
import { GSTIN_RJ, createTradeFixture } from "../scripts/lib/trade-fixture.mjs";
import { profileStockAfter } from "../lib/trade/movement-ledger.ts";

// The movement ledger of the earlier system: the same lines, balances and totals.
let f, s, p, boss;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup(); p = f.people; boss = await f.person("dealerboss", "dealer_admin", s.dealer); }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); };
const n = Number, today = async () => (await f.one("select private.business_today()::text d")).d, list = (more = {}, who = boss) => f.read("movements", { size: 100, ...more }, who);
/** Two bundles in, a sale, a split, an issue that is taken back, damage and a transfer that arrives. */
async function work() {
  const got = await f.receive(s, { bundles: [{ qty: 20, kg: 95 }, { qty: 10, kg: 47.5 }] }), [a, b] = await f.all("select id, lot_code from trade_lots where unit_id=$1 order by lot_code", [s.unit]);
  await f.sell(s, { party_name: "Walk-in", lines: [{ product_id: s.track, length_mm: 5000, qty: 4, uom: "piece", lot_id: a.id }], payments: [{ mode: "cash", amount: 6726 }] });
  await f.cmd("lot.split", { lot_id: a.id, parts: [{ qty: 6 }], reason: "Half for the rack", sop: await f.sop("bundle_split") }, p.warehouse);
  const issue = await f.cmd("issue.post", { lot_id: b.id, qty: 3, purpose: "sample", issued_to: "Architect", reason: "Sample board" }, p.stock);
  const t = await f.cmd("transfer.create", { site_id: s.ou, to_site_id: s.mnd, expected_on: await today(), reason: "Stock balancing", lines: [{ lot_id: b.id, qty: 7 }] }, p.warehouse); await f.cmd("approval.decide", { id: t.approval_id, approve: true }, p.stock); await f.cmd("transfer.dispatch", { id: t.id, vehicle: "DL01AB1234", sop: await f.sop("stock_transfer") }, p.warehouse);
  return { got, a, b, issue, t };
}

test("OU-G01 each line has the figures of the earlier ledger, and the product's stock at the site agrees with its own rule", async () => {
  const w = await work(), all = await list(), old = [...all.rows].reverse(); assert.equal(all.total, all.all); assert.ok(old.every(r => n(r.qty_after) === n(r.qty_before) + n(r.qty_delta))); assert.deepEqual([old[0].kind, n(old[0].qty_delta), n(old[0].kg_after), n(old[0].left_kg), n(old[1].left_kg)], ["receipt", 20, 95, 95, 142.5]);
  const sale = old.find(r => r.kind === "sale"); assert.deepEqual([n(sale.qty_before), n(sale.qty_after), n(sale.kg_delta), n(sale.left_kg)], [20, 16, -19, 123.5]); const issued = old.find(r => r.kind === "issue"); assert.deepEqual([issued.can_reverse, issued.reversed, issued.doc_no.startsWith("OU-ISS-")], [true, false, true]);
  const left = old.find(r => r.kind === "transfer"); assert.deepEqual([left.site, n(left.qty_delta), n(left.kg_delta)], ["OU", 0, 0], "a transfer moves the bundle, not the count"); assert.equal(n(left.left_kg), n((await f.one("select coalesce(sum(kg),0) k from trade_lots where product_id=$1 and site_id=$2 and status<>'in_transit'", [s.track, s.ou])).k), "on the road is no longer at the site");
  // The rule of the earlier system, run on the same movements.
  const raw = await f.all("select m.id::text, m.movement_no, m.lot_id::text lot, m.product_id::text product, m.to_site_id::text site, m.to_status, m.kg_after from trade_movements m where m.unit_id=$1 order by m.movement_no", [s.unit]), rule = profileStockAfter(raw.map(m => ({ id: m.id, order: n(m.movement_no), lotId: m.lot, productId: m.product, siteId: m.to_status === "in_transit" ? "road" : m.site, kgAfter: n(m.kg_after) })));
  for (const r of old.filter(x => x.kind !== "transfer")) assert.equal(n(r.left_kg), rule.get(r.id), `${r.no} ${r.kind}`); assert.ok(w.got.id);
});

test("OU-G02 an issue is taken back from the ledger: both lines stay, and the type buttons count only what is there", async () => {
  const w = await work(), before = await list(); assert.ok(!before.rows.some(r => ["reservation", "reservation_release"].includes(r.kind)), "a reservation changes no stock"); assert.deepEqual([...before.kinds].sort(), [...new Set(before.rows.map(r => r.kind))].sort());
  const other = await f.receive(s, { bundles: [{ qty: 5, kg: 23.75 }] }), lot = await f.one("select l.id from trade_lots l join trade_doc_lines d on d.id=l.receipt_line_id where d.doc_id=$1", [other.id]), issue = await f.cmd("issue.post", { lot_id: lot.id, qty: 2, purpose: "sample", issued_to: "Architect", reason: "Sample board" }, p.stock);
  assert.equal((await list({ type: "issue" }, p.keeper)).rows[0].can_reverse, false); await no(() => f.cmd("issue.reverse", { id: issue.id, reason: "Wrong bundle picked" }, p.keeper), /does not allow/); await f.cmd("issue.reverse", { id: issue.id, reason: "Wrong bundle picked" }, p.stock);
  const [back, first] = (await list()).rows.filter(r => r.doc_id === issue.id); assert.deepEqual([back.kind, n(back.reverses), n(back.qty_delta), first.reversed, first.can_reverse], ["reversal", n(first.no), 2, true, false]); assert.ok(w.issue.id);
  const page = await list({ size: 2, page: 2 }); assert.deepEqual([page.rows.length, page.page], [2, 2]); assert.deepEqual((await list({ type: "sale" })).rows.map(r => r.kind), ["sale"]);
});

test("OU-G03 the printed ledger: totals by type and day, stock left of each product, for the period, type and site", async () => {
  await work(); const day = await today(), d = await f.read("movement.ledger", { from: day, to: day }, boss), rows = d.rows; assert.equal(d.totals.count, rows.length); assert.ok(rows.every((r, i) => !i || n(rows[i - 1].no) < n(r.no)), "oldest first");
  for (const [k, pick] of [["pieces_in", r => Math.max(n(r.qty_delta), 0)], ["pieces_out", r => Math.max(-n(r.qty_delta), 0)], ["kg_in", r => Math.max(n(r.kg_delta ?? 0), 0)], ["kg_out", r => Math.max(-n(r.kg_delta ?? 0), 0)]]) { const sum = rows.reduce((t, r) => t + pick(r), 0); assert.ok(Math.abs(n(d.totals[k]) - sum) < 0.001, k); assert.ok(Math.abs(d.types.reduce((t, x) => t + n(x[k]), 0) - sum) < 0.001, `${k} by type`); }
  assert.deepEqual(d.days, [{ day, count: rows.length }]); const at = d.closing.find(x => x.sku === "OM-2045" && x.site === "OU"); assert.equal(n(at.left_kg), n(rows.filter(r => r.site === "OU" && r.sku === "OM-2045").at(-1).left_kg)); assert.equal(d.entity.legal_name, "Om Udyog (synthetic)");
  const sales = await f.read("movement.ledger", { from: day, to: day, type: "sale" }, boss); assert.deepEqual([sales.totals.count, n(sales.totals.pieces_out)], [1, 4]); assert.equal((await f.read("movement.ledger", { from: day, to: day, site_id: s.mnd }, boss)).totals.count, 0); assert.equal((await f.read("movement.ledger", { from: "2026-01-01", to: "2026-01-31" }, boss)).totals.count, 0);
  await no(() => f.read("movement.ledger", { from: day, to: "2020-01-01" }, boss), /first date is after/); await no(() => f.read("movement.ledger", { from: "2024-01-01", to: day }, boss), /at most 400 days/);
});

test("OU-G04 accessories are counted, not weighed; a site's staff see their own site, and another dealer sees nothing", async () => {
  await work(); await f.receive(s, { product: s.lock, length: undefined, rate: 30, bundles: [{ qty: 40 }] }); const lock = (await list()).rows[0]; assert.deepEqual([lock.sku, lock.kg_delta, lock.kg_after, lock.left_kg, n(lock.left_qty)], ["LOCK-1", null, null, null, 40]);
  assert.equal((await list({}, p.mundka)).total, 0); await no(() => list({ site_id: s.ou }, p.mundka), /site you work at/); const o = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(o.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); assert.equal((await list({}, await f.person("sharma", "dealer_admin", o.dealer_id))).all, 0); await no(() => list({}, p.outsider), /no role/);
});
