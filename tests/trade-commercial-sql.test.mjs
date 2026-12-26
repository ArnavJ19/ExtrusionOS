import assert from "node:assert/strict";
import test from "node:test";
import { createTradeFixture } from "../scripts/lib/trade-fixture.mjs";

// Om Udyog selling: price rules, approvals, counter sales, GST, credit, orders, picking, returns, cancellation and day close.
let f, s, p;
test.before(async () => { f = await createTradeFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup(); p = f.people; });
test.afterEach(async () => { await f.rollback(); });
const n = Number;
const refused = (promise, code, text) => assert.rejects(promise, e => { assert.equal(e.code, code, e.message); if (text) assert.match(e.message, text); return true; });
const clean = async () => assert.deepEqual(await f.integrity(), []);
const line = (qty, more = {}) => ({ product_id: s.track, length_mm: 5000, qty, ...more });

test("OU-C01 a counter sale posts invoice, stock, cost and money once, and a retry changes nothing", async () => {
  const [a] = (await f.receive(s)).lots;
  const key = f.nextId();
  const body = { customer_id: s.customer, lines: [line(4)], payments: [{ mode: "cash", amount: 5000 }, { mode: "upi", amount: 1726, reference: "UPI-1" }] };
  const sale = await f.sell(s, body, p.counter, key);
  // 4 x 4.75 = 19 kg x 300 = 5700 + 18 % = 6726
  assert.equal(n(sale.total), 6726); assert.equal(n(sale.due), 0); assert.match(sale.doc_no, /^OUI\/\d{2}\/\d{6}$/); assert.ok(sale.doc_no.length <= 16);
  assert.equal(n((await f.lot(a.id)).qty), 16);
  const d = await f.read("doc.get", { id: sale.id });
  assert.equal(n(d.cgst), 513); assert.equal(n(d.sgst), 513); assert.equal(n(d.igst), 0); assert.equal(n(d.cost_total), 4750);
  const again = await f.sell(s, body, p.counter, key).catch(e => e);
  assert.ok(again.replayed); assert.equal(again.id, sale.id); assert.equal(n((await f.lot(a.id)).qty), 16, "stock is deducted once");
  const hand = await f.cmd("sale.handover", { id: sale.id, collected_by: "Driver", sop: await f.sop("dispatch") }, p.counter);
  assert.equal(n((await f.lot(a.id)).qty), 16, "handover does not touch stock again");
  await refused(f.cmd("sale.handover", { id: sale.id, collected_by: "Driver", sop: await f.sop("dispatch") }, p.counter), "23514", /already/);
  assert.equal((await f.read("doc.get", { id: hand.id })).status, "delivered");
  for (const x of await f.all("select legs from trade_finance_postings")) assert.equal(x.legs.reduce((t, l) => t + n(l.dr ?? 0) - n(l.cr ?? 0), 0).toFixed(2), "0.00");
  await clean();
});

test("OU-C02 GST follows the product and the place of supply; nothing assumes 18 %", async () => {
  await f.receive(s); await f.receive(s, { product: s.lock, length: undefined, bundles: [{ qty: 50 }], rate: 30 });
  await f.cmd("product.save", { id: s.lock, gst_percent: 12 });
  const up = await f.cmd("sale.preview", { site_id: s.ou, customer_id: s.customerUp, lines: [line(2), { product_id: s.lock, qty: 3 }] }, p.counter);
  assert.equal(up.treatment, "igst"); assert.equal(n(up.totals.igst), 531, "2850 at 18 % + 150 at 12 %"); assert.equal(n(up.totals.cgst), 0);
  await f.db.exec("savepoint g"); await f.cmd("product.save", { id: s.lock, gst_percent: null });
  await refused(f.sell(s, { party_name: "Walk in", lines: [{ product_id: s.lock, qty: 3 }], payments: [] }), "23514", /GST rate/);
  await f.db.exec("rollback to savepoint g");
  assert.equal((await f.cmd("sale.preview", { site_id: s.ou, party_name: "x", lines: [line(2)], charges: [{ kind: "cutting", amount: 100 }] }, p.counter)).totals.taxable, 2950);
});

test("OU-C03 the rate comes from the rules: customer before site before class, time limits, quantity bands, conflicts stop", async () => {
  await f.receive(s);
  const rate = async (body) => { const r = await f.cmd("sale.preview", { site_id: s.ou, customer_id: s.customer, lines: [line(2)], ...body }, p.counter); return r.lines[0]; };
  assert.equal(n((await rate({})).rate), 300);
  await f.cmd("customer.terms", { customer_id: s.customer, price_class: "dealer" }, p.salesboss);
  await f.cmd("price.save", { label: "Dealers", price_class: "dealer", product_id: s.track, basis: "kg", rate: 290 }, p.salesboss);
  assert.equal(n((await rate({})).rate), 290);
  await f.cmd("price.save", { label: "Raman", customer_id: s.customer, product_id: s.track, basis: "piece", rate: 1416, includes_gst: true }, p.salesboss);
  const own = await rate({}); assert.equal(own.rate_basis, "piece"); assert.equal(n(own.rate), 1200); assert.equal(n(own.taxable), 2400);
  assert.equal(n((await rate({ customer_id: s.customerUp })).rate), 300, "another customer keeps the list price");
  await f.cmd("price.save", { label: "Bulk", product_id: s.track, basis: "kg", rate: 285, min_kg: 60 }, p.salesboss);
  assert.equal(n((await rate({ customer_id: s.customerUp, lines: [line(14)] })).rate), 285);
  await f.cmd("price.save", { label: "Ended offer", product_id: s.track, customer_id: s.customerUp, basis: "kg", rate: 100, promotion: true, valid_from: "2020-01-01", valid_to: "2020-02-01" }, p.salesboss);
  assert.equal(n((await rate({ customer_id: s.customerUp })).rate), 300);
  await f.cmd("price.save", { label: "Second list", product_id: s.track, basis: "kg", rate: 310 }, p.salesboss);
  assert.equal((await rate({ customer_id: s.customerUp })).problems[0].code, "price_conflict");
  await refused(f.cmd("price.save", { label: "Mine", product_id: s.track, basis: "kg", rate: 1 }, p.counter), "42501");
});

test("OU-C04 a past invoice keeps its terms when the price changes, and a rule is replaced, not edited", async () => {
  await f.receive(s);
  const sale = await f.sell(s, { party_name: "Walk in", lines: [line(2)], payments: [{ mode: "cash", amount: 3363 }] });
  const rule = await f.one("select id from trade_price_rules where product_id=$1", [s.track]);
  await f.cmd("price.save", { label: "Track retail", product_id: s.track, basis: "kg", rate: 330, replaces_id: rule.id, reason: "Metal went up" }, p.salesboss);
  const d = await f.read("doc.get", { id: sale.id }); assert.equal(n(d.lines[0].rate), 300); assert.equal(n(d.grand_total), 3363);
  await f.db.exec("savepoint x"); await assert.rejects(f.db.query("update trade_price_rules set rate=1 where retired_at is null"), { code: "23514" }); await f.db.exec("rollback to savepoint x");
  await f.db.exec("savepoint x"); await assert.rejects(f.db.query("update trade_doc_lines set rate=1 where doc_id=$1", [sale.id]), { code: "23514" }); await f.db.exec("rollback to savepoint x");
  assert.equal((await f.read("prices", { status: "history" }, p.salesboss)).total, 1);
});

test("OU-C05 one piece without a piece price needs the Sales Manager; a split line does not get around it", async () => {
  await f.receive(s);
  const body = { site_id: s.ou, customer_id: s.customer, lines: [line(1)] };
  const pre = await f.cmd("sale.preview", body, p.counter);
  assert.deepEqual(pre.problems.map(x => x.code), ["single_piece"]);
  await refused(f.cmd("sale.post", { ...body, fingerprint: pre.fingerprint, sop: await f.sop("counter_sale"), payments: [{ mode: "cash", amount: 1681.5 }] }, p.counter), "23514", /Approval/);
  const ask = await f.cmd("sale.request", body, p.counter);
  assert.ok(await f.one("select 1 from trade_alerts where event_key='single_piece_price' and status='open'"));
  await refused(f.cmd("approval.decide", { id: ask.approvals[0], approve: true, sop: await f.sop("pricing_approval") }, p.salesboss), "22023", /rate/);
  await refused(f.cmd("approval.decide", { id: ask.approvals[0], approve: true, rate: 1500, basis: "piece", sop: await f.sop("pricing_approval") }, p.money), "42501");
  await f.cmd("approval.decide", { id: ask.approvals[0], approve: true, rate: 1500, basis: "piece", sop: await f.sop("pricing_approval") }, p.salesboss);
  await refused(f.sell(s, { customer_id: s.customer, lines: [line(2, { discount_pct: 5 })], approvals: ask.approvals, payments: [] }), "23514", /Approval/);
  const sale = await f.sell(s, { customer_id: s.customer, lines: [line(1)], approvals: ask.approvals, payments: [{ mode: "cash", amount: 1770 }] });
  assert.equal(n(sale.total), 1770);
  await refused(f.sell(s, { customer_id: s.customer, lines: [line(1)], approvals: ask.approvals, payments: [{ mode: "cash", amount: 1770 }] }), "23514", /Approval/);
  await clean();
});

test("OU-C06 discounts stop at the role's limit and at the minimum price", async () => {
  await f.receive(s);
  const codes = async (disc, who) => (await f.cmd("sale.preview", { site_id: s.ou, customer_id: s.customer, lines: [line(5, { discount_pct: disc })] }, who)).problems.map(x => x.code);
  assert.deepEqual(await codes(2, p.counter), []); assert.deepEqual(await codes(3, p.counter), ["discount"]);
  assert.deepEqual(await codes(6, p.salesboss), []); assert.deepEqual(await codes(8, p.salesboss), ["below_minimum"]);
  await refused(f.cmd("sale.post", { site_id: s.ou, customer_id: s.customer, lines: [line(5, { rate: 1 })], fingerprint: "made-up", payments: [], sop: await f.sop("counter_sale") }, p.counter), "23514", /changed/);
});

test("OU-C07 the last pieces cannot be sold twice, and a failed sale leaves nothing behind", async () => {
  await f.receive(s, { bundles: [{ qty: 5, kg: 23.75 }] });
  await f.sell(s, { party_name: "First", lines: [line(4)], payments: [{ mode: "cash", amount: 6726 }] });
  const before = await f.one("select (select count(*) from trade_docs) d,(select count(*) from trade_movements) m,(select count(*) from trade_payments) p,(select count(*) from stock_movements) l,(select sum(last_value) from trade_counters) c");
  await refused(f.sell(s, { party_name: "Second", lines: [line(2)], payments: [{ mode: "cash", amount: 3363 }] }), "23514", /free/);
  await refused(f.sell(s, { party_name: "Third", lines: [line(2)], payments: [{ mode: "upi", amount: 100 }] }), "23514");
  const after = await f.one("select (select count(*) from trade_docs) d,(select count(*) from trade_movements) m,(select count(*) from trade_payments) p,(select count(*) from stock_movements) l,(select sum(last_value) from trade_counters) c");
  assert.deepEqual(after, before, "no document, movement, payment, ledger row or number is used up");
});

test("OU-C08 credit needs a limit; above it finance decides once; partial payments and money on account reconcile", async () => {
  await f.receive(s, { bundles: [{ qty: 60, kg: 285 }] });
  const lines = [line(10)]; // 16,815
  await refused(f.sell(s, { customer_id: s.customer, lines, payments: [{ mode: "cash", amount: 5000 }] }), "23514", /unpaid/);
  await refused(f.sell(s, { customer_id: s.customer, lines, credit: true, payments: [] }), "23514", /Credit approval/);
  await refused(f.cmd("customer.terms", { customer_id: s.customer, credit_limit: 20000 }, p.salesboss), "42501");
  await f.cmd("customer.terms", { customer_id: s.customer, credit_limit: 20000, credit_days: 15 }, p.money);
  const sale = await f.sell(s, { customer_id: s.customer, lines, credit: true, payments: [{ mode: "cash", amount: 5000 }] });
  assert.equal(n(sale.due), 11815);
  await refused(f.sell(s, { customer_id: s.customer, lines, credit: true, payments: [] }), "23514", /limit/);
  const ask = await f.cmd("sale.request", { site_id: s.ou, customer_id: s.customer, lines, credit_amount: 16815, reason: "Site handover this week" }, p.counter);
  await f.cmd("approval.decide", { id: ask.approvals[0], approve: true, sop: await f.sop("credit_authorization") }, p.money);
  await f.sell(s, { customer_id: s.customer, lines, credit: true, approvals: ask.approvals, payments: [] });
  await refused(f.sell(s, { customer_id: s.customer, lines, credit: true, approvals: ask.approvals, payments: [] }), "23514", /Credit approval/);
  await f.cmd("payment.receive", { site_id: s.ou, customer_id: s.customer, mode: "upi", amount: 12000, reference: "UPI-9" }, p.counter);
  await f.cmd("payment.receive", { site_id: s.ou, invoice_id: sale.id, mode: "on_account", amount: 11815 }, p.counter);
  await refused(f.cmd("payment.receive", { site_id: s.ou, invoice_id: sale.id, mode: "cash", amount: 1 }, p.counter), "23514", /due/);
  const led = await f.read("customer.ledger", { id: s.customer }, p.money);
  assert.equal(n(led.on_account), 185); assert.equal(n(led.outstanding), 16815);
  const balance = led.entries.reduce((t, e) => t + n(e.debit ?? 0) - n(e.credit ?? 0), 0);
  assert.equal(balance, n(led.outstanding) - n(led.on_account), "the ledger adds up to what is owed");
});

test("OU-C09 proforma -> acceptance -> order -> reserve -> pick -> stage -> part invoices, without a second deduction", async () => {
  const lots = (await f.receive(s, { bundles: [{ qty: 12, kg: 57 }, { qty: 12, kg: 57 }] })).lots;
  const q = await f.cmd("quote.save", { doc_type: "proforma", site_id: s.ou, customer_id: s.customer, lines: [line(15)] }, p.seller);
  assert.equal(q.status, "approved");
  await refused(f.cmd("quote.convert", { id: q.id }, p.seller), "23514", /acceptance/);
  await f.cmd("quote.sent", { id: q.id, channel: "whatsapp", recipient: "9810000001" }, p.seller);
  await f.cmd("quote.accept", { id: q.id, evidence: "Confirmed on WhatsApp" }, p.seller);
  const o = await f.cmd("quote.convert", { id: q.id, customer_po: "PO-1" }, p.seller);
  assert.equal(n(o.reserved), 15);
  await refused(f.sell(s, { party_name: "Walk in", lines: [line(10)], payments: [] }), "23514", /Only 9/);
  let d = await f.read("doc.get", { id: o.id });
  const [r1, r2] = [...d.reservations].sort((a, b) => n(b.qty) - n(a.qty));
  await refused(f.cmd("order.pick", { reservation_id: r1.id, scan: r2.lot_code, qty: r1.qty, sop: await f.sop("material_picking") }, p.keeper), "23514", /Wrong bundle/);
  await refused(f.cmd("order.pick", { reservation_id: r1.id, scan: r1.lot_code, qty: 11, sop: await f.sop("material_picking") }, p.keeper), "23514", /Count again/);
  await refused(f.cmd("order.invoice", { id: o.id, payments: [], sop: await f.sop("invoice_posting") }, p.seller), "23514", /Pick/);
  await f.cmd("order.pick", { reservation_id: r1.id, scan: r1.lot_code, qty: r1.qty, sop: await f.sop("material_picking") }, p.keeper);
  const inv = await f.cmd("order.invoice", { id: o.id, payments: [{ mode: "bank", amount: 20178, reference: "NEFT1" }], sop: await f.sop("invoice_posting") }, p.seller);
  assert.equal(n(inv.total), 20178, "12 of 15 pieces"); assert.equal((await f.read("doc.get", { id: o.id })).status, "partly_fulfilled");
  await f.cmd("order.pick", { reservation_id: r2.id, scan: r2.lot_code, qty: r2.qty, sop: await f.sop("material_picking") }, p.keeper);
  const st = await f.cmd("order.stage", { reservation_id: r2.id }, p.keeper);
  assert.notEqual(st.lot_id, r2.lot_id, "a part bundle is staged as its own labelled bundle");
  await f.cmd("order.invoice", { id: o.id, payments: [{ mode: "cash", amount: 5044.5 }], sop: await f.sop("invoice_posting") }, p.seller);
  d = await f.read("doc.get", { id: o.id }); assert.equal(d.status, "fulfilled");
  assert.equal(n(d.lines[0].qty_invoiced), 15); assert.equal(n((await f.one("select sum(qty) q from trade_lots")).q), 9);
  assert.equal(n((await f.one("select sum(-qty_delta) q from trade_movements where movement_type='sales_issue'")).q), 15);
  assert.ok(lots.length); await clean();
});

test("OU-C10 reservations expire, can be released, and move to another order only with approval", async () => {
  await f.receive(s, { bundles: [{ qty: 10, kg: 47.5 }] });
  const a = await f.cmd("order.create", { site_id: s.ou, customer_id: s.customer, lines: [line(10)] }, p.seller);
  const b = await f.cmd("order.create", { site_id: s.ou, customer_id: s.customerUp, lines: [line(4)] }, p.seller);
  assert.equal(n(b.reserved), 0);
  const ra = (await f.read("doc.get", { id: a.id })).reservations[0], lb = (await f.read("doc.get", { id: b.id })).lines[0];
  const mv = await f.cmd("reservation.move", { reservation_id: ra.id, to_line_id: lb.id, reason: "Urgent site" }, p.seller);
  await f.db.exec("savepoint m"); await refused(f.cmd("approval.decide", { id: mv.approval_id, approve: true }, p.seller), "42501");
  await f.cmd("approval.decide", { id: mv.approval_id, approve: true }, p.salesboss);
  assert.equal((await f.read("doc.get", { id: a.id })).reservations.length, 0); await f.db.exec("rollback to savepoint m");
  await f.seed("update trade_reservations set expires_at=now()-interval '1 minute' where id=$1", [ra.id]);
  assert.equal(n((await f.read("stock", { group: "product" })).rows[0].free), 10, "an expired hold is free at once");
  await f.asService("select public.trade_sweep_run() r"); await f.settle();
  assert.equal((await f.one("select status from trade_reservations where id=$1", [ra.id])).status, "released");
  assert.ok(await f.one("select 1 from trade_movements where movement_type='reservation_release'"));
  await f.cmd("order.amend", { id: b.id, line_id: lb.id, qty: 2, reason: "Customer reduced" }, p.seller);
  assert.equal(n((await f.read("doc.get", { id: b.id })).grand_total), 3363);
  await f.cmd("order.cancel", { id: a.id, reason: "Customer withdrew" }, p.seller);
  await clean();
});

test("OU-C11 returns go to quarantine, are inspected by someone else, credited once and never exceed what was sold", async () => {
  await f.receive(s);
  const sale = await f.sell(s, { customer_id: s.customer, lines: [line(6)], payments: [{ mode: "cash", amount: 10089 }] });
  const l = (await f.read("doc.get", { id: sale.id })).lines[0].id;
  await refused(f.cmd("return.create", { invoice_id: sale.id, reason: "Too many", lines: [{ line_id: l, qty: 7 }], sop: await f.sop("customer_return") }, p.counter), "23514", /Only 6/);
  const r = await f.cmd("return.create", { invoice_id: sale.id, reason: "Wrong size taken", lines: [{ line_id: l, qty: 2 }], sop: await f.sop("customer_return") }, p.counter);
  const rl = (await f.read("doc.get", { id: r.id })).lines[0];
  assert.equal((await f.lot(rl.lot_id)).status, "quarantined");
  await refused(f.cmd("return.inspect", { id: r.id, note: "Fine", lines: [{ line_id: rl.id, disposition: "resaleable" }] }, p.counter), "42501");
  const done = await f.cmd("return.inspect", { id: r.id, note: "No damage seen", lines: [{ line_id: rl.id, disposition: "resaleable" }] }, p.warehouse);
  assert.equal((await f.lot(rl.lot_id)).status, "available");
  const cn = await f.read("doc.get", { id: done.credit_note_id }); assert.equal(n(cn.grand_total), 3363); assert.match(cn.doc_no, /^OUC\//);
  assert.equal(n((await f.read("customer.ledger", { id: s.customer })).on_account), 3363, "a paid bill leaves the credit on account");
  await refused(f.cmd("return.create", { invoice_id: sale.id, reason: "Again more", lines: [{ line_id: l, qty: 5 }], sop: await f.sop("customer_return") }, p.counter), "23514", /Only 4/);
  await f.cmd("payment.refund", { site_id: s.ou, customer_id: s.customer, mode: "cash", amount: 3363, reason: "Customer asked for cash" }, p.money);
  await clean();
});

test("OU-C12 a cancelled invoice needs approval and puts every piece back where it came from", async () => {
  const [a] = (await f.receive(s, { bundles: [{ qty: 6, kg: 28.5 }] })).lots;
  const sale = await f.sell(s, { customer_id: s.customer, lines: [line(6)], payments: [{ mode: "cash", amount: 10089 }] });
  assert.equal((await f.lot(a.id)).status, "depleted");
  const c = await f.cmd("sale.cancel", { id: sale.id, reason: "Billed to the wrong party" }, p.salesboss);
  await refused(f.cmd("approval.decide", { id: c.approval_id, approve: true }, p.salesboss), "42501");
  await f.cmd("approval.decide", { id: c.approval_id, approve: true }, p.money);
  const l = await f.lot(a.id); assert.equal(n(l.qty), 6); assert.equal(n(l.kg), 28.5); assert.equal(l.status, "available");
  assert.equal((await f.read("doc.get", { id: sale.id })).status, "cancelled"); assert.equal(n((await f.read("customer.ledger", { id: s.customer })).on_account), 10089);
  await clean();
});

test("OU-C13 a closed day refuses postings until another person reopens it", async () => {
  await f.receive(s);
  await f.sell(s, { party_name: "Walk in", lines: [line(2)], payments: [{ mode: "cash", amount: 3363 }] });
  const day = await f.read("day", { site_id: s.ou }, p.supervisor);
  assert.equal(n(day.collections.cash), 3363); assert.equal(n(day.opening.kg), 0); assert.equal(n(day.closing.kg), 85.5); assert.equal(n(day.movements.sold_kg), 9.5);
  const sop = await f.sop("end_of_day");
  await refused(f.cmd("day.close", { site_id: s.ou, cash_counted: 3363, sop }, p.supervisor), "23514", /still open/);
  await refused(f.cmd("day.close", { site_id: s.ou, cash_counted: 3300, acknowledge_pending: true, sop }, p.supervisor), "22023", /cash difference/);
  await refused(f.cmd("day.close", { site_id: s.ou, cash_counted: 3363, acknowledge_pending: true }, p.supervisor), "23514", /Cash counted/);
  await f.cmd("day.close", { site_id: s.ou, cash_counted: 3300, variance_reason: "Change given twice", acknowledge_pending: true, sop }, p.supervisor);
  await refused(f.sell(s, { party_name: "Late", lines: [line(2)], payments: [{ mode: "cash", amount: 3363 }] }), "23514", /closed/);
  await refused(f.cmd("payment.receive", { site_id: s.ou, customer_id: s.customer, mode: "cash", amount: 10 }, p.counter), "23514", /closed/);
  const re = await f.cmd("day.reopen", { site_id: s.ou, reason: "A late customer" }, p.supervisor);
  await f.cmd("approval.decide", { id: re.approval_id, approve: true }, p.money);
  await f.sell(s, { party_name: "Late", lines: [line(2)], payments: [{ mode: "cash", amount: 3363 }] });
  assert.equal((await f.read("report", { key: "day_closing" })).rows[0].status, "reopened");
});

test("OU-C14 cost never reaches people without the right, and the cost of sales follows the chosen method", async () => {
  await f.receive(s, { rate: 200 }); await f.receive(s, { rate: 300 });
  const sale = await f.sell(s, { party_name: "Walk in", lines: [line(20)], payments: [{ mode: "cash", amount: 33630 }] });
  assert.equal(n((await f.read("doc.get", { id: sale.id })).cost_total), 23750, "weighted average of 200 and 300");
  for (const who of [p.counter, p.seller, p.keeper]) assert.ok(!/cost_total|cost_amount/.test(JSON.stringify(await f.read("doc.get", { id: sale.id }, who))));
  await refused(f.read("report", { key: "margin" }, p.seller), "42501");
  assert.equal((await f.read("report", { key: "sales_by_product" }, p.seller)).rows[0].margin, null);
  assert.equal(n((await f.read("report", { key: "margin" }, p.salesboss)).rows[0].margin), 4750);
  await refused(f.cmd("unit.update", { valuation_method: "fifo" }), "23514");
});
test("OU-C15 credit on an order's next bill is asked for against the order, and used once", async () => {
  await f.receive(s); await f.cmd("customer.terms", { customer_id: s.customer, credit_limit: 1000, credit_days: 15 }, p.money);
  const o = await f.cmd("order.create", { site_id: s.ou, customer_id: s.customer, lines: [{ product_id: s.track, length_mm: 5000, qty: 4, uom: "piece" }] }, p.seller), r = (await f.read("doc.get", { id: o.id })).reservations[0];
  await f.cmd("order.pick", { reservation_id: r.id, scan: r.lot_code, qty: 4, sop: await f.sop("material_picking") }, p.keeper);
  const bill = async more => f.cmd("order.invoice", { id: o.id, payments: [], credit: true, sop: await f.sop("invoice_posting"), ...more }, p.salesboss);
  await assert.rejects(bill(), e => e.hint === "credit");
  await refused(f.cmd("sale.request", { order_id: o.id, credit_amount: 9999999 }, p.salesboss), "23514", /exceed/); await refused(f.cmd("sale.request", { order_id: o.id, credit_amount: 6726 }, p.keeper), "42501");
  const ask = await f.cmd("sale.request", { order_id: o.id, credit_amount: 6726 }, p.salesboss); await assert.rejects(bill({ approvals: ask.approvals }), e => e.hint === "credit", "asking is not approval");
  await refused(f.cmd("approval.decide", { id: ask.approvals[0], approve: true, sop: await f.sop("credit_authorization") }, p.salesboss), "42501"); await f.cmd("approval.decide", { id: ask.approvals[0], approve: true, sop: await f.sop("credit_authorization") }, p.money);
  const inv = await bill({ approvals: ask.approvals }); assert.equal(n(inv.due), 6726); assert.equal((await f.one("select status from trade_approvals where id=$1", [ask.approvals[0]])).status, "used"); assert.deepEqual(await f.integrity(), []);
});
test("OU-C16 role matrix: for all 16 roles, each kind of work is refused or reachable exactly as the role says", async () => {
  const [lot] = (await f.receive(s)).lots, ask = await f.cmd("adjust.request", { lot_id: lot.id, new_qty: 19, reason: "One piece bent", sop: await f.sop("inventory_adjustment") }, p.warehouse), who = p.outsider;
  const work = { receive: ["receipt.create", { site_id: s.ou, source_kind: "purchase" }], transfer: ["transfer.create", { site_id: s.ou, to_site_id: s.mnd }], adjust: ["adjust.request", { lot_id: lot.id }], adjust_approve: ["approval.decide", { id: ask.approval_id }], count: ["count.open", { site_id: s.ou }], sell: ["sale.preview", { site_id: s.ou }], quote: ["quote.preview", { site_id: s.ou }], price: ["price.save", {}], payment: ["payment.receive", { site_id: s.ou }], refund: ["payment.refund", { site_id: s.ou, customer_id: s.customer }],
    procure: ["po.create", { site_id: s.ou, sop: await f.sop("procurement") }], replenish: ["replenish.create", { site_id: s.ou }], master: ["product.from_sections", { profile_ids: [] }], finance: ["finance.export", {}], close_day: ["day.close", { site_id: s.ou }], "*": ["settings.save", { settings: {} }] };
  const views = { cost: ["report", { key: "valuation" }], finance_view: ["finance", {}], audit: ["activity", {}] };
  const roles = (await f.all("select distinct role from (values ('director'),('unit_admin'),('inventory_manager'),('warehouse_manager'),('store_supervisor'),('storekeeper'),('sales_manager'),('sales_executive'),('counter_sales'),('procurement_manager'),('procurement_executive'),('finance_manager'),('accounts_executive'),('dispatch_executive'),('quality_inspector'),('auditor')) r(role)")).map(r => r.role); assert.equal(roles.length, 16);
  const denied = async fn => { await f.db.exec("savepoint probe"); try { await fn(); return false; } catch (e) { return e.code === "42501"; } finally { await f.db.exec("rollback to savepoint probe"); } }; let checks = 0;
  for (const role of roles) {
    const a = await f.cmd("staff.assign", { user_id: who, role }), caps = (await f.one("select private.trade_role_caps($1) c", [role])).c, has = c => caps.includes("*") || caps.includes(c);
    for (const [cap, [command, payload]] of Object.entries(work)) { assert.equal(await denied(() => f.cmd(command, payload, who)), !has(cap), `${role} ${command}`); checks++; }
    for (const [cap, [view, params]] of Object.entries(views)) { assert.equal(await denied(() => f.read(view, params, who)), !has(cap), `${role} view ${view}`); checks++; }
    await f.cmd("staff.remove", { id: a.id });
  }
  assert.equal(checks, 304); assert.ok(await denied(() => f.read("stock", {}, who)), "without a role there is nothing to see");
});
