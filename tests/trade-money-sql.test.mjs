import assert from "node:assert/strict"; import test from "node:test";
import { GSTIN_RJ, createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";

// Customer statements, payment receipts and the supplier ledger.
let f, s, p, boss;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup(); p = f.people; boss = await f.person("dealerboss", "dealer_admin", s.dealer); }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); };
const n = Number, line = qty => ({ product_id: s.track, length_mm: 5000, qty, uom: "piece" });
const pay = (command, more, who = p.money) => f.cmd(`supplier.${command}`, { site_id: s.ou, vendor_id: s.vendor, ...more }, who), ledger = (more = {}, who = p.money) => f.read("supplier.ledger", { id: s.vendor, ...more }, who);
const balanced = async () => { for (const x of await f.all("select kind, legs from trade_finance_postings")) assert.equal(x.legs.reduce((t, l) => t + Math.round(n(l.dr ?? 0) * 100) - Math.round(n(l.cr ?? 0) * 100), 0), 0, x.kind); };

test("OU-F01 a customer statement carries the balance over the period and agrees with what is due and on account", async () => {
  await f.receive(s, { bundles: [{ qty: 40, kg: 190 }] }); await f.cmd("customer.terms", { customer_id: s.customer, credit_limit: 100000, credit_days: 10 }, p.money);
  const bill = await f.sell(s, { customer_id: s.customer, lines: [line(4)], credit: true, payments: [{ mode: "upi", amount: 1000, reference: "U-1" }] }); await f.cmd("payment.receive", { site_id: s.ou, customer_id: s.customer, mode: "cash", amount: 500 }, p.counter);
  const all = await f.read("customer.statement", { id: s.customer }, p.money); assert.deepEqual(all.entries.map(e => [e.kind, n(e.added ?? 0), n(e.taken ?? 0)]), [["invoice", 6726, 0], ["receipt", 0, 1000], ["receipt", 0, 500]]);
  const live = await f.read("customer.ledger", { id: s.customer }, p.money); assert.equal(n(all.closing), n(live.outstanding) - n(live.on_account)); assert.deepEqual([n(all.opening), n(all.added), n(all.taken), n(all.on_account)], [0, 6726, 1500, 500]); assert.deepEqual(all.open.map(x => [x.number, n(x.due)]), [[bill.doc_no, 5726]]);
  await f.seed("update trade_docs set doc_date=current_date-40 where id=$1", [bill.id]); const later = await f.read("customer.statement", { id: s.customer, from: new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10) }, p.money); assert.deepEqual([n(later.opening), later.entries.length, n(later.closing)], [6726, 2, 5226]);
  await no(() => f.read("customer.statement", { id: s.customer }, p.keeper), /finance or counter role/); await no(() => f.read("customer.statement", { id: s.customer, from: "2026-05-02", to: "2026-05-01" }, p.money), /first date is after/);
});

test("OU-F02 every payment has its own number and paper; an adjustment has none", async () => {
  await f.receive(s, { bundles: [{ qty: 40, kg: 190 }] }); await f.sell(s, { party_name: "Walk-in buyer", lines: [line(4)], payments: [{ mode: "cash", amount: 6000 }, { mode: "upi", amount: 726, reference: "U-9" }] });
  const rows = await f.all("select id, receipt_no from trade_payments order by receipt_no"); assert.equal(rows.length, 2); assert.match(rows[0].receipt_no, /^OU-RCT-\d{4}-000001$/); assert.match(rows[1].receipt_no, /000002$/);
  const paper = await f.read("payment.paper", { id: rows[0].id }, p.counter); assert.deepEqual([paper.party.name, paper.kind, n(paper.invoice.total), n(paper.invoice.due)], ["Walk-in buyer", "receipt", 6726, 0]); assert.equal(paper.entity.legal_name, "Om Udyog (synthetic)");
  await f.cmd("payment.receive", { site_id: s.ou, customer_id: s.customer, mode: "cash", amount: 300 }, p.counter); const back = await f.cmd("payment.refund", { site_id: s.ou, customer_id: s.customer, mode: "cash", amount: 100, reason: "Asked for it back" }, p.money); assert.match((await f.read("payment.paper", { id: back.id }, p.money)).number, /^OU-PAY-/);
  await f.cmd("customer.terms", { customer_id: s.customer, credit_limit: 100000 }, p.money); const bill = await f.sell(s, { customer_id: s.customer, lines: [line(2)], credit: true, payments: [] }); const moved = await f.cmd("payment.receive", { site_id: s.ou, invoice_id: bill.id, mode: "on_account", amount: 50 }, p.money); await no(() => f.read("payment.paper", { id: moved.id }, p.money), /adjustment has no receipt/);
  await no(() => f.read("payment.paper", { id: rows[0].id }, p.keeper), /finance or counter/); const o = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(o.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); const stranger = await f.person("sharma", "dealer_admin", o.dealer_id); await no(() => f.read("payment.paper", { id: rows[0].id }, stranger), /not available/); await no(() => f.read("supplier.ledger", { id: s.vendor }, stranger), /supplier of this dealer/); await no(() => f.read("customer.statement", { id: s.customer }, stranger), /active customer/);
});

test("OU-F03 the supplier ledger: bills, payments and credits, what is still unbilled, and balanced accounts", async () => {
  const got = await f.receive(s, { bundles: [{ qty: 20, kg: 95 }] }), value = n((await f.one("select cost_total from trade_docs where id=$1", [got.id])).cost_total), today = (await f.one("select private.business_today()::text d")).d;
  let l = await ledger(); assert.deepEqual([n(l.closing), l.entries.length, l.unbilled.map(x => x.id), l.can_record], [0, 0, [got.id], true]);
  await pay("opening", { amount: 2000, day: "2026-04-01" }); await no(() => pay("opening", { amount: 1 }), /already recorded/); const bill = await pay("bill", { reference: "INV-9", amount: 28025, gst: 4275, receipt_id: got.id }); assert.equal(value, 23750); assert.equal(bill.message, "Bill INV-9 recorded");
  await no(() => pay("bill", { reference: "inv-9", amount: 10 }), /already recorded/); await no(() => pay("bill", { reference: "INV-10", amount: 10, receipt_id: got.id }), /already recorded/); await no(() => pay("bill", { reference: "INV-11", amount: 100, gst: 100 }), /GST must be less/); await no(() => pay("bill", { amount: 100 }), /Bill number/); await no(() => pay("bill", { reference: "X", amount: 100, day: "2099-01-01" }), /future/);
  await no(() => pay("pay", { mode: "bank", amount: 100 }), /bank reference/); await no(() => pay("pay", { mode: "cash", amount: 100, day: "2026-04-02" }), /leaves the drawer/); const cash = await pay("pay", { mode: "cash", amount: 5000 }); await pay("pay", { mode: "bank", amount: 20000, reference: "NEFT-1" }); await pay("credit", { amount: 1180, gst: 180, reference: "CN-4" });
  l = await ledger(); assert.deepEqual([n(l.closing), l.unbilled.length], [2000 + 28025 - 25000 - 1180, 0]); assert.deepEqual(l.entries.map(e => e.kind), ["opening", "bill", "payment", "payment", "credit"]); const part = await ledger({ from: today }); assert.deepEqual([n(part.opening), n(part.closing)], [2000, n(l.closing)]);
  const day = await f.read("day", { site_id: s.ou }, p.supervisor); assert.deepEqual([n(day.collections.cash), n(day.collections.bank), n(day.collections.to_suppliers)], [-5000, -20000, 25000]);
  const back = await f.cmd("supplier.reverse", { id: cash.id, reason: "Entered twice by mistake" }, p.money); await no(() => f.cmd("supplier.reverse", { id: cash.id, reason: "Entered twice by mistake" }, p.money), /already reversed/); await no(() => f.cmd("supplier.reverse", { id: back.id, reason: "Entered twice by mistake" }, p.money), /not reversed/); assert.equal(n((await ledger()).closing), n(l.closing) + 5000); assert.equal(n((await f.read("day", { site_id: s.ou }, p.supervisor)).collections.cash), 0);
  await f.cmd("supplier.reverse", { id: bill.id, reason: "Wrong amount typed" }, p.money); assert.equal((await ledger()).unbilled.length, 1); assert.match((await pay("bill", { reference: "INV-9", amount: 28143, gst: 4293, receipt_id: got.id })).message, /differs from the value of the goods received by 100/); await balanced();
  await no(() => f.db.query("update trade_supplier_entries set note='x'"), /append|cannot|immutable|never|history/i);
});

test("OU-F04 only finance records supplier money; buyers with the cost right may read; a closed day takes no payment", async () => {
  for (const who of [p.counter, p.buyboss, p.keeper, p.salesboss]) await no(() => pay("pay", { mode: "cash", amount: 10 }, who), /does not allow/); assert.equal((await ledger({}, p.buyboss)).can_record, false); await no(() => ledger({}, p.buyer), /finance or purchase role/); await no(() => ledger({}, p.counter), /finance or purchase role/);
  await no(() => pay("pay", { mode: "cash", amount: 10, vendor_id: ids.owner }), /supplier of this dealer/); assert.equal((await f.asUser("select 1 from trade_supplier_entries", [], boss).catch(() => [])).length, 0, "the table itself is closed");
  await pay("pay", { mode: "cash", amount: 10 }); await f.cmd("day.close", { site_id: s.ou, cash_counted: 0, variance_reason: "Drawer was empty", acknowledge_pending: true, sop: await f.sop("end_of_day") }, p.supervisor); await no(() => pay("pay", { mode: "cash", amount: 10 }), /Today is closed/);
  const made = await f.cmd("finance.export", { from: "2026-01-01", to: "2099-01-01" }, p.money), rows = await f.read("finance.export", { id: made.id }, p.money); assert.match(rows.find(x => x.kind === "supplier_payment").party, /^Shree Nitriding Works · OU-SPY-/);
});
