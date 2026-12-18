import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createBatch4Fixture, ids as i, istDay } from "../scripts/lib/fs-batch4-fixture.mjs";

// Phase 19 (§54): lifecycle scenarios driven through the real database commands, with the cross-domain invariants of
// sql/phase19-invariants.sql checked after every step. Each scenario tries the valid operation and deliberately invalid
// ones (over-allocation, duplicates, another company, the wrong department) and checks nothing partial is left behind.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const INVARIANTS = readFileSync(new URL("../sql/phase19-invariants.sql", import.meta.url), "utf8");
const n = (v) => Number(v);

/** Every invariant must hold; returns the names checked. */
async function invariantsHold(step) {
  const rows = (await f.db.query(INVARIANTS)).rows;
  assert.ok(rows.length >= 17, "all invariants ran");
  const broken = rows.filter((r) => n(r.violations) !== 0).map((r) => `${r.invariant}=${r.violations}`);
  assert.deepEqual(broken, [], `invariants after ${step}`);
  return rows.map((r) => r.invariant);
}

/** Runs one statement as a signed-in user with every trigger active, keeping its writes. */
async function as(actor, sql, params = []) {
  await f.db.exec("savepoint p19_as;");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [actor]);
    await f.db.exec("set role authenticated;");
    const result = (await f.db.query(sql, params)).rows;
    await f.db.exec("reset role; release savepoint p19_as;");
    return result;
  } catch (error) {
    await f.db.exec("rollback to savepoint p19_as; reset role;");
    throw error;
  }
}
const receipt = (actor, invoice, amount, key, allocation = amount) => as(actor, "select public.post_financial_receipt_atomic($1,$2,$3) data",
  [{ amount, payment_date: istDay(0), payment_method: "bank_transfer", reference_number: `UTR-${key.slice(-6)}` }, [{ invoice_id: invoice, amount: allocation }], key]);
const invoiceRow = (id) => f.one("select grand_total, amount_paid, balance_due, customer_credit_due, status from invoices where id=$1", [id]);
const paymentsFor = async (id) => n((await f.one("select count(*) c from payments where invoice_id=$1", [id])).c);

test("P19 §54 scenarios 1, 39, 42-45: invoice to receipts — exact balances, idempotent retries, refusals leave nothing behind", async () => {
  await invariantsHold("fixture load");
  const inv = await f.invoice({ kg: 1000, rate: 300 }); // 300,000 + 18 % GST = 354,000
  assert.equal(n((await invoiceRow(inv.invoice)).grand_total), 354000);
  await invariantsHold("invoice issued");

  // A part payment reduces the balance to the paisa.
  const key1 = f.next();
  await receipt(i.accounts, inv.invoice, 100000.5, key1);
  let row = await invoiceRow(inv.invoice);
  assert.equal(n(row.amount_paid), 100000.5);
  assert.equal(n(row.balance_due), 253999.5);
  assert.equal(row.status, "partially_paid");
  await invariantsHold("part payment");

  // 42 / 43: the same request sent again (a retry after a lost response) records nothing new.
  await receipt(i.accounts, inv.invoice, 100000.5, key1);
  assert.equal(await paymentsFor(inv.invoice), 1, "the retried receipt is posted once");
  assert.equal(n((await invoiceRow(inv.invoice)).balance_due), 253999.5);

  // Over-allocating more than the open balance is refused as a whole; nothing is posted.
  await assert.rejects(() => receipt(i.accounts, inv.invoice, 300000, f.next()), /more than|exceed|balance|overpay/i);
  assert.equal(await paymentsFor(inv.invoice), 1);
  // 44: another company cannot post against this invoice; 45: a production user cannot post receipts.
  await assert.rejects(() => receipt(i.foreign, inv.invoice, 1000, f.next()), /not found|permission|denied|company|access/i);
  await assert.rejects(() => receipt(i.production, inv.invoice, 1000, f.next()), /permission|denied|not allowed|role|access/i);
  assert.equal(await paymentsFor(inv.invoice), 1, "refused attempts leave no payment");
  await invariantsHold("refused receipts");

  // The rest settles the invoice exactly; it is paid with nothing owed either way.
  await receipt(i.accounts, inv.invoice, 253999.5, f.next());
  row = await invoiceRow(inv.invoice);
  assert.equal(n(row.balance_due), 0); assert.equal(n(row.customer_credit_due), 0); assert.equal(row.status, "paid");
  await invariantsHold("paid in full");
});

test("P19 §54 scenarios 18, 20, 31: partial production, rejection and a partial shipment keep metal and records consistent", async () => {
  // A job with QC rejection, one completed short of plan, and one shipment of part of an order.
  await f.job({ kg: 900, input: 1100, rejected: 60, planned: 1000 });
  await f.job({ kg: 400, input: 480, planned: 600 });
  const o = await f.order({ kg: 1000 });
  await f.shipment({ order: o.order, line: o.line, kg: 420.25, expectedOffset: 1 });
  await invariantsHold("production and partial shipment");
  const k = await f.ap("kpi_command", "values", { from: istDay(0), to: istDay(0) }, i.owner);
  // Good output = (900 − 60) + 400 = 1,240 kg of 1,580 kg billet input.
  assert.equal(n(k.items.recovery.numerator), 1240);
  assert.equal(n(k.items.recovery.denominator), 1580);
  assert.equal(n(k.items.qc_rejected_kg.value), 60);
  assert.equal(n(k.items.production_planned_kg.value) >= 1600, true);
  assert.equal(n(k.items.shipped_kg.value), 420.25);

  // A shipment entered with a negative tare is refused by the database, not left half-written.
  const before = n((await f.one("select count(*) c from packing_list_items")).c);
  await f.db.exec("savepoint p19_bad;");
  await assert.rejects(() => f.db.query(`insert into packing_list_items(company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,source_kind,source_record_id)
    select company_id, id, $2, 'P19-BAD', 1, 10, 20, 6, 'production', order_id from dispatches where order_id=$1 limit 1`, [o.order, i.profile2]));
  await f.db.exec("rollback to savepoint p19_bad;");
  assert.equal(n((await f.one("select count(*) c from packing_list_items")).c), before);
  await invariantsHold("refused packing line");
});

test("P19 §54 review: a partial dispatch of reserved stock keeps the reservation within what is left", async () => {
  // All 100 kg reserved for an order, then 40 kg dispatched: the batch has 60 kg left and 60 kg still reserved.
  const o = await f.order({ kg: 100 });
  const { dispatch } = await f.shipment({ order: o.order, line: o.line, kg: 40 });
  const batch = f.next(), reservation = f.next();
  await f.seed(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,quantity_pieces,total_weight_kg,status,origin_type)
    values($1,$2,$3,'mill',6,10,100,'reserved','opening_balance')`, [batch, i.company, i.profile2]);
  await f.seed(`insert into profile_stock_reservations(id,company_id,profile_stock_batch_id,profile_id,order_id,reserved_weight_kg,initial_reserved_weight_kg,status)
    values($1,$2,$3,$4,$5,100,100,'active')`, [reservation, i.company, batch, i.profile2, o.order]);
  await f.seed(`insert into profile_stock_consumptions(company_id,reservation_id,profile_stock_batch_id,profile_id,order_id,dispatch_id,consumed_weight_kg)
    values($1,$2,$3,$4,$5,$6,40)`, [i.company, reservation, batch, i.profile2, o.order, dispatch]);
  await f.seed("update profile_stock_batches set total_weight_kg = 60 where id=$1", [batch]);
  await invariantsHold("partial dispatch of reserved stock");
  // Reserving more than is left is still caught.
  await f.seed("update profile_stock_reservations set initial_reserved_weight_kg = 120, reserved_weight_kg = 120 where id=$1", [reservation]);
  const rows = (await f.db.query(INVARIANTS)).rows;
  assert.equal(n(rows.find((r) => r.invariant === "reservations_within_stock_batch").violations), 1);
});

test("P19 §54: the invariant sweep catches a broken record (it is not vacuous)", async () => {
  const inv = await f.invoice({ kg: 100, rate: 300 });
  await f.seed("update invoices set amount_paid = amount_paid + 5 where id=$1", [inv.invoice]);
  const rows = (await f.db.query(INVARIANTS)).rows;
  assert.equal(n(rows.find((r) => r.invariant === "invoice_paid_matches_receipts").violations), 1, "a paid amount without a receipt is caught");
  await f.seed("update invoices set amount_paid = amount_paid - 5 where id=$1", [inv.invoice]);
  await f.seed(`update order_billet_requirements set billets_allocated = billets_allocated + 1 where id = (select id from order_billet_requirements limit 1)`);
  const after = (await f.db.query(INVARIANTS)).rows;
  const requirements = n((await f.one("select count(*) c from order_billet_requirements")).c);
  if (requirements > 0) assert.equal(n(after.find((r) => r.invariant === "requirement_count_matches_billets").violations), 1);
});
