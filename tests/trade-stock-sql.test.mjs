import assert from "node:assert/strict";
import test from "node:test";
import { createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";

// Om Udyog stock: receipts, bundles, locations, transfers, counts, cutting, corrections and the ledger behind them.
let f, s, p;
test.before(async () => { f = await createTradeFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup(); p = f.people; });
test.afterEach(async () => { await f.rollback(); });
const n = Number;
const refused = (promise, code, text) => assert.rejects(promise, e => { assert.equal(e.code, code, e.message); if (text) assert.match(e.message, text); return true; });
const clean = async () => assert.deepEqual(await f.integrity(), []);

test("OU-S01 a standard receipt posts one lot, one QR and one ledger row per bundle, with the measured weight", async () => {
  const r = await f.receive(s, { bundles: [{ qty: 20, kg: 95.4 }, { qty: 18, kg: 85.1 }] });
  assert.equal(r.lots.length, 2);
  const a = await f.lot(r.lots[0].id);
  assert.equal(n(a.kg), 95.4); assert.equal(a.weight_basis, "measured"); assert.equal(a.status, "available"); assert.match(a.lot_code, /^OU-B-\d{4}-\d{6}$/);
  const led = await f.one("select sum(m.quantity) kg, sum(m.quantity_pieces) pcs from stock_movements m join stock_ledger_accounts a on a.id=m.account_id where a.material_kind='trade_stock' and a.material_id=$1", [a.id]);
  assert.equal(n(led.kg), 95.4); assert.equal(n(led.pcs), 20);
  const view = await f.read("lot.get", { id: a.id });
  assert.equal(n(view.theoretical_kg), 95, "theoretical weight stays separate and never replaces the scale reading");
  const scan = await f.read("scan", { code: `https://example.invalid/scan/${view.token}` }, p.counter);
  assert.equal(scan.id, a.id); assert.equal(n(scan.qty), 20);
  await clean();
});

test("OU-S02 partial, wrong and damaged material is held for a second person and never becomes saleable by itself", async () => {
  const r = await f.cmd("receipt.create", { site_id: s.ou, source_kind: "purchase", vendor_id: s.vendor, invoice_ref: "INV-D1", lines: [{ product_id: s.track, length_mm: 5000, qty: 40, rate: 250 }, { product_id: s.lock, qty: 100, rate: 30 }] }, p.keeper);
  const d = await f.read("doc.get", { id: r.id });
  const v1 = await f.cmd("receipt.verify", { id: r.id, line_id: d.lines[0].id, bundles: [{ qty: 18, kg: 100 }], length_mm: 4800 }, p.keeper);
  assert.deepEqual([...v1.discrepancies].sort(), ["short", "weight", "wrong_length"]);
  await f.cmd("receipt.verify", { id: r.id, line_id: d.lines[1].id, bundles: [{ qty: 100 }], condition: "damaged", disposition: "quarantine" }, p.keeper);
  await refused(f.cmd("receipt.submit", { id: r.id }, p.keeper), "23514", /confirm/);
  const sub = await f.cmd("receipt.submit", { id: r.id, sop: await f.sop("material_receiving") }, p.keeper);
  assert.ok(sub.approval_id);
  assert.equal(n((await f.one("select count(*) n from trade_lots")).n), 0, "nothing is stock before approval");
  await refused(f.cmd("approval.decide", { id: sub.approval_id, approve: true, sop: await f.sop("goods_receipt_approval") }, p.keeper), "42501");
  const done = await f.cmd("approval.decide", { id: sub.approval_id, approve: true, note: "Accepted short", sop: await f.sop("goods_receipt_approval") }, p.supervisor);
  assert.equal(done.lots.length, 2);
  assert.deepEqual((await f.all("select status from trade_lots order by status")).map(x => x.status), ["available", "damaged"]);
  const dispute = await f.cmd("dispute.open", { receipt_id: r.id, severity: "medium", description: "Short and wrong length" }, p.supervisor);
  assert.equal((await f.read("doc.get", { id: dispute.id })).lines.length, 2);
  await clean();
});

test("OU-S03 the same supplier invoice and the same request cannot be received twice", async () => {
  await f.receive(s, { invoice: "SUP-77" });
  await assert.rejects(f.cmd("receipt.create", { site_id: s.ou, source_kind: "purchase", vendor_id: s.vendor, invoice_ref: " sup-77 ", lines: [{ product_id: s.track, length_mm: 5000, qty: 1 }] }), { code: "23505" });
  const key = f.nextId(), body = { site_id: s.ou, source_kind: "purchase", vendor_id: s.vendor, invoice_ref: "SUP-78", lines: [{ product_id: s.track, length_mm: 5000, qty: 1 }] };
  const a = await f.cmd("receipt.create", body, p.keeper, key), b = await f.cmd("receipt.create", body, p.keeper, key);
  assert.equal(a.id, b.id); assert.equal(b.replayed, true);
  await refused(f.cmd("receipt.create", { ...body, invoice_ref: "SUP-79" }, p.keeper, key), "23505");
});

test("OU-S04 split and merge keep pieces, kg and lineage; an old label stays readable as retired", async () => {
  const [a] = (await f.receive(s)).lots;
  const sp = await f.cmd("lot.split", { lot_id: a.id, parts: [{ qty: 5 }, { qty: 3, kg: 14.2 }], reason: "Counter display", sop: await f.sop("bundle_split") }, p.keeper);
  assert.deepEqual(sp.lots.map(x => n(x.kg)), [23.75, 14.2]);
  assert.equal(n((await f.lot(a.id)).qty), 12); assert.equal(n((await f.lot(a.id)).kg), 57.05);
  const mg = await f.cmd("lot.merge", { lot_ids: sp.lots.map(x => x.id), reason: "One bundle again", sop: await f.sop("bundle_merge") }, p.keeper);
  assert.equal(n((await f.lot(mg.id)).kg), 37.95);
  await refused(f.cmd("lot.merge", { lot_ids: [mg.id, sp.lots[0].id], reason: "Empty one", sop: await f.sop("bundle_merge") }, p.keeper), "23514");
  const before = (await f.read("lot.get", { id: a.id })).token;
  const re = await f.cmd("lot.label", { lot_id: a.id, reason: "Label torn", replace: true }, p.keeper);
  assert.notEqual(re.token, before);
  assert.equal((await f.read("scan", { code: before })).retired, true);
  const trace = (await f.read("lot.get", { id: mg.id })).trace;
  assert.ok(trace.bundles.some(b => b.id === a.id), "the merged bundle leads back to the original");
  await clean();
});

test("OU-S05 put-away respects capacity, length, finish and held stock", async () => {
  const lots = (await f.receive(s, { bundles: [{ qty: 20, kg: 95 }, { qty: 20, kg: 95 }] })).lots;
  await f.cmd("rack.create", { site_id: s.ou, code: "A", shelves: 1, bins: 2, capacity_bundles: 1, max_length_mm: 6000 }, p.stock);
  await f.cmd("lot.move", { lot_id: lots[0].id, location: "a-l1-s01" }, p.keeper);
  await refused(f.cmd("lot.move", { lot_id: lots[1].id, location: "A-L1-S01" }, p.keeper), "23514", /full/);
  await refused(f.cmd("lot.move", { lot_id: lots[1].id, location: "QUARANTINE" }, p.keeper), "23514");
  const sug = (await f.read("lot.get", { id: lots[1].id })).suggested;
  assert.deepEqual(sug.map(x => x.code), ["A-L1-S02"]);
  await refused(f.cmd("lot.move", { lot_id: lots[1].id, location: "A-L1-S02" }, p.mundka), "42501");
  await clean();
});

test("OU-S06 a transfer holds the stock, needs approval and a second receiver, and keeps a shortage visible until it is resolved", async () => {
  const [a] = (await f.receive(s)).lots;
  const t = await f.cmd("transfer.create", { site_id: s.ou, to_site_id: s.pgj, expected_on: "2030-01-01", reason: "Refill Paharganj", lines: [{ lot_id: a.id, qty: 8 }] }, p.supervisor);
  await refused(f.cmd("transfer.dispatch", { id: t.id, vehicle: "DL01AB1234", sop: await f.sop("stock_transfer") }, p.supervisor), "23514", /approved/);
  await refused(f.cmd("lot.split", { lot_id: a.id, parts: [{ qty: 15 }], reason: "Takes held pieces", sop: await f.sop("bundle_split") }, p.keeper), "23514", /reserved/);
  await refused(f.cmd("approval.decide", { id: t.approval_id, approve: true }, p.supervisor), "42501");
  await f.cmd("approval.decide", { id: t.approval_id, approve: true }, p.stock);
  await f.cmd("transfer.dispatch", { id: t.id, vehicle: "DL01AB1234", sop: await f.sop("stock_transfer") }, p.supervisor);
  assert.equal(n((await f.lot(a.id)).qty), 12);
  const d = await f.read("doc.get", { id: t.id });
  assert.equal(d.lines[0].uom, "piece", "sections are moved in pieces, whatever unit they are priced in");
  const moving = await f.lot(d.lines[0].lot_id);
  assert.equal(moving.status, "in_transit");
  await refused(f.cmd("transfer.receive", { id: t.id, lines: [{ line_id: d.lines[0].id, qty: 8 }] }, p.supervisor), "42501");
  await f.cmd("transfer.receive", { id: t.id, lines: [{ line_id: d.lines[0].id, qty: 6, note: "Two pieces missing" }] }, p.warehouse);
  assert.equal((await f.read("doc.get", { id: t.id })).status, "exception");
  assert.equal(n((await f.one("select sum(qty) q from trade_lots where status='in_transit'")).q), 2);
  assert.equal(n((await f.one("select sum(qty) q from trade_lots where site_id=$1 and status='available'", [s.pgj])).q), 6);
  await refused(f.cmd("transfer.resolve", { id: t.id, outcome: "written_off", reason: "Not found on the truck" }, p.warehouse), "42501");
  await f.cmd("transfer.resolve", { id: t.id, outcome: "written_off", reason: "Not found on the truck" }, p.stock);
  assert.equal(n((await f.one("select sum(qty) q from trade_lots")).q), 18);
  assert.equal(n((await f.one("select amount from trade_finance_postings where kind='transit_loss'")).amount), 2375);
  await clean();
});

test("OU-S07 cutting accounts for kerf, keeps a usable remnant, scraps a short end and can be reversed while untouched", async () => {
  const [a] = (await f.receive(s, { length: 4800, bundles: [{ qty: 10, kg: 45.6 }] })).lots;
  const cut = await f.cmd("cut.post", { lot_id: a.id, stock_pieces: 1, cuts: [{ length_mm: 2000, qty: 1 }], sop: await f.sop("cutting") }, p.keeper);
  assert.equal(n(cut.remainder_mm), 2797, "4800 - 2000 - 3 mm kerf");
  const remnant = await f.lot(cut.outputs.find(x => x.kind === "remnant").id);
  assert.equal(n(remnant.length_mm), 2797); assert.equal(remnant.status, "available");
  assert.equal(n((await f.read("report", { key: "stock_by_lot", status: "remnant" })).rows.length), 1);
  const short = await f.cmd("cut.post", { lot_id: a.id, stock_pieces: 2, cuts: [{ length_mm: 2200, qty: 2 }], sop: await f.sop("cutting") }, p.keeper);
  assert.equal(short.outputs.at(-1).kind, "scrap"); assert.equal(n(short.remainder_mm), 394);
  await refused(f.cmd("cut.post", { lot_id: a.id, stock_pieces: 1, cuts: [{ length_mm: 2400, qty: 2 }], sop: await f.sop("cutting") }, p.keeper), "23514", /kerf/);
  await clean();
  await f.cmd("cut.reverse", { id: cut.id, reason: "Wrong length asked" }, p.stock);
  assert.equal(n((await f.lot(a.id)).qty), 8); assert.equal(n((await f.lot(remnant.id)).qty), 0);
  await refused(f.cmd("cut.reverse", { id: cut.id, reason: "Again please" }, p.stock), "23514");
  await clean();
});

test("OU-S08 damaged stock is separated and cannot be sold, moved to a rack or scrapped unclassified", async () => {
  const [a] = (await f.receive(s)).lots;
  await refused(f.cmd("lot.scrap", { lot_id: a.id, reason: "Straight to scrap", sop: await f.sop("scrap_handling") }, p.supervisor), "23514");
  const d = await f.cmd("lot.damage", { lot_id: a.id, qty: 4, reason: "Bent in handling", sop: await f.sop("damaged_stock") }, p.keeper);
  assert.equal((await f.lot(d.id)).status, "damaged");
  await refused(f.sell(s, { party_name: "Walk in", lines: [{ product_id: s.track, length_mm: 5000, qty: 17 }], payments: [{ mode: "cash", amount: 1 }] }), "23514", /Only 16/);
  await refused(f.sell(s, { party_name: "Walk in", lines: [{ product_id: s.track, lot_id: d.id, length_mm: 5000, qty: 2 }], payments: [{ mode: "cash", amount: 1 }] }), "23514", /free/);
  await f.cmd("lot.scrap", { lot_id: d.id, reason: "Cannot be used", sop: await f.sop("scrap_handling") }, p.supervisor);
  const issue = await f.cmd("issue.post", { lot_id: d.id, qty: 4, purpose: "scrap_to_foundry", issued_to: "Omalco foundry", reason: "Remelt" }, p.supervisor);
  assert.ok(await f.one("select 1 from notifications where condition_key=$1", [`trade_scrap:${issue.id}`]), "the foundry is told to receive it");
  await clean();
});

test("OU-S09 a blind count hides the system figure, forces an independent recount and posts only after a third person approves", async () => {
  const lots = (await f.receive(s, { bundles: [{ qty: 20, kg: 95 }, { qty: 20, kg: 95 }] })).lots;
  const c = await f.cmd("count.open", { site_id: s.ou, scope: "location", location: "RECEIVING", blind: true }, p.keeper);
  let d = await f.read("doc.get", { id: c.id }, p.keeper);
  assert.equal(d.lines[0].qty, undefined); assert.equal(d.lines[0].kg, undefined);
  await refused(f.sell(s, { party_name: "Walk in", lines: [{ product_id: s.track, length_mm: 5000, qty: 1 }], payments: [] }, p.counter), "23514");
  await refused(f.cmd("lot.split", { lot_id: lots[0].id, parts: [{ qty: 1 }], reason: "During count", sop: await f.sop("bundle_split") }, p.keeper), "23514", /frozen/);
  await f.cmd("count.record", { id: c.id, scan: lots[0].lot_code, qty: 20 }, p.keeper);
  await refused(f.cmd("count.submit", { id: c.id, sop: await f.sop("stock_reconciliation") }, p.keeper), "23514", /every bundle/);
  await f.cmd("count.record", { id: c.id, scan: lots[1].lot_code, qty: 17 }, p.keeper);
  await f.cmd("count.submit", { id: c.id, sop: await f.sop("stock_reconciliation") }, p.keeper);
  const line = d.lines.find(x => x.lot_code === lots[1].lot_code).id;
  await refused(f.cmd("count.record", { id: c.id, line_id: line, qty: 17 }, p.keeper), "23514", /different person/);
  await f.cmd("count.record", { id: c.id, line_id: line, qty: 17 }, p.supervisor);
  await f.cmd("count.submit", { id: c.id, sop: await f.sop("stock_reconciliation") }, p.supervisor);
  await refused(f.cmd("count.approve", { id: c.id }, p.stock), "23514", /investigation/);
  await f.cmd("count.propose", { id: c.id, line_id: line, action: "adjust", investigation: "Three pieces sold without a bill" }, p.supervisor);
  await refused(f.cmd("count.approve", { id: c.id }, p.supervisor), "42501");
  await f.cmd("count.approve", { id: c.id }, p.stock);
  assert.equal(n((await f.lot(lots[1].id)).qty), 17); assert.equal(n((await f.lot(lots[1].id)).kg), 80.75);
  assert.equal(n((await f.one("select amount from trade_finance_postings where kind='stock_loss'")).amount), 3562.5);
  await clean();
});

test("OU-S10 a correction needs another person, fails if the bundle moved, and nobody can edit a balance or a ledger row", async () => {
  const [a] = (await f.receive(s)).lots;
  const q = await f.cmd("adjust.request", { lot_id: a.id, new_qty: 19, reason: "One piece short in the bundle", sop: await f.sop("inventory_adjustment") }, p.keeper);
  await refused(f.cmd("approval.decide", { id: q.approval_id, approve: true }, p.keeper), "42501");
  await refused(f.cmd("approval.decide", { id: q.approval_id, approve: true }, p.counter), "42501");
  await f.cmd("approval.decide", { id: q.approval_id, approve: true }, p.stock);
  assert.equal(n((await f.lot(a.id)).qty), 19);
  const q2 = await f.cmd("adjust.request", { lot_id: a.id, new_qty: 18, reason: "Another one short", sop: await f.sop("inventory_adjustment") }, p.keeper);
  await f.cmd("lot.split", { lot_id: a.id, parts: [{ qty: 2 }], reason: "Moved after asking", sop: await f.sop("bundle_split") }, p.keeper);
  await refused(f.cmd("approval.decide", { id: q2.approval_id, approve: true }, p.stock), "23514", /moved/);
  for (const sql of ["update trade_lots set qty=99 where id=$1", "delete from trade_lots where id=$1", "update trade_movements set reason='x' where lot_id=$1", "delete from trade_movements where lot_id=$1"]) {
    await f.db.exec("savepoint raw"); await assert.rejects(f.db.query(sql, [a.id])); await f.db.exec("rollback to savepoint raw");
  }
  for (const table of ["trade_lots", "trade_docs", "trade_movements", "trade_price_rules", "trade_payments"]) await assert.rejects(f.asUser(`select * from ${table}`, [], ids.owner), { code: "42501" });
  await clean();
});

test("OU-S11 the trading unit is closed to people without a role, limited by site, and separate from Omalco stock", async () => {
  await f.receive(s);
  await refused(f.read("stock", {}, p.outsider), "42501");
  await refused(f.read("stock", {}, ids.inventory), "42501");
  assert.equal((await f.read("stock", {}, p.mundka)).total, 0, "a Mundka supervisor does not see counter stock");
  await refused(f.cmd("issue.post", { lot_id: (await f.one("select id from trade_lots limit 1")).id, qty: 1, purpose: "sample", issued_to: "X Y", reason: "Sample please" }, p.mundka), "42501");
  await refused(f.read("report", { key: "valuation" }, p.keeper), "42501");
  assert.equal((await f.read("doc.get", { id: (await f.one("select id from trade_docs where doc_type='receipt'")).id }, p.keeper)).lines[0].rate, undefined, "a storekeeper never sees the purchase rate");
  const omalco = (await f.asUser("select public.inventory_authority_command('bundles','{}') r", [], ids.owner))[0].r;
  assert.ok(!JSON.stringify(omalco).includes("OU-B-"), "Omalco's own stock position does not contain Om Udyog bundles");
  assert.equal((await f.db.query("select count(*)::int n from private.fs_stock_reconciliation where material_kind='trade_stock' and state='difference'")).rows[0].n, 0);
  await assert.rejects(f.asUser("select public.inventory_authority_command('retail.designate',$1) r", [JSON.stringify({ site_id: s.ou, label: "Second book" })], ids.owner), { code: "23514" });
});

test("OU-S12 accessories are counted in their own unit without a weight", async () => {
  const [a] = (await f.receive(s, { product: s.lock, length: undefined, bundles: [{ qty: 144 }], rate: 30 })).lots;
  const l = await f.lot(a.id); assert.equal(n(l.kg), 0); assert.equal(l.weight_basis, "none"); assert.equal(n(l.qty), 144);
  await refused(f.sell(s, { party_name: "Walk in", lines: [{ product_id: s.lock, qty: 1.5 }] }), "22023", /whole/);
  const v = (await f.read("report", { key: "valuation" })).rows.find(x => x.sku === "LOCK-1");
  assert.equal(n(v.stock_value), 4320);
  await clean();
});
test("OU-S13 opening stock needs a second person; held stock is released by the right role; a sample issue can be put back", async () => {
  const r = await f.cmd("receipt.create", { site_id: s.ou, source_kind: "opening", note: "Stock on the first day", lines: [{ product_id: s.track, length_mm: 5000, qty: 10 }] }, p.warehouse), line = (await f.read("doc.get", { id: r.id }, p.warehouse)).lines[0].id;
  await f.cmd("receipt.verify", { id: r.id, line_id: line, bundles: [{ qty: 10, kg: 47.5 }], length_mm: 5000 }, p.warehouse); const sent = await f.cmd("receipt.submit", { id: r.id, sop: await f.sop("material_receiving") }, p.warehouse);
  assert.equal(n((await f.one("select count(*) n from trade_lots")).n), 0, "nothing is stock before the approval"); await refused(f.cmd("approval.decide", { id: sent.approval_id, approve: true, sop: await f.sop("goods_receipt_approval") }, p.warehouse), "42501");
  await f.cmd("approval.decide", { id: sent.approval_id, approve: true, sop: await f.sop("goods_receipt_approval") }, p.stock); const l = await f.one("select * from trade_lots"); assert.deepEqual([n(l.qty), l.origin, l.status], [10, "opening", "available"]);
  await f.cmd("lot.hold", { lot_id: l.id, reason: "Finish looks uneven" }, p.keeper); await refused(f.cmd("issue.post", { lot_id: l.id, qty: 1, purpose: "sample", issued_to: "Architect", reason: "Sample board" }, p.supervisor), "23514"); await refused(f.cmd("lot.release", { lot_id: l.id, reason: "Looks fine now" }, p.keeper), "42501"); await f.cmd("lot.release", { lot_id: l.id, reason: "Checked in daylight" }, p.warehouse);
  const i = await f.cmd("issue.post", { lot_id: l.id, qty: 1, purpose: "sample", issued_to: "Architect", reason: "Sample board" }, p.supervisor); assert.equal(n((await f.lot(l.id)).qty), 9); await refused(f.cmd("issue.reverse", { id: i.id, reason: "Sample came back" }, p.supervisor), "42501"); await f.cmd("issue.reverse", { id: i.id, reason: "Sample came back" }, p.warehouse); assert.deepEqual([n((await f.lot(l.id)).qty), n((await f.lot(l.id)).kg)], [10, 47.5]); await clean();
});
