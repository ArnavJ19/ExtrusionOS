import test from "node:test";
import assert from "node:assert/strict";
import { createCashFixture, cIds as i, nid, istDay } from "../scripts/lib/autopilot-batch3-fixture.mjs";

// Migration 20261224200000: quote recovery default, die and freight in clearance and credit checks, charges billed
// again after a full return, and billet cover by metal weight. Synthetic data only.
let f;
let seq = 71000;
const id = () => nid(seq++);
const n = Number;
test.before(async () => { f = await createCashFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const value = async (sql, params) => (await f.one(`select ${sql} v`, params)).v;
const clearance = dispatch => value("private.olo_dispatch_clearance($1,$2)", [i.company, dispatch]);
const exposure = () => value("private.ap3_exposure($1,$2,0,null)", [i.company, i.customer2]);
const asAccounts = async (sql, params) => (await f.asUser(sql, params, i.accounts))[0];

/** One 500 kg line at Rs 200/kg with a die charge of Rs 10,000 and freight of Rs 2,000, all at 18% GST: Rs 1,32,160. */
async function chargedOrder({ terms = null } = {}) {
  const order = id(), line = id();
  await f.confirmOrder({ id: order, value: 132160, lines: [{ id: line, kg: 500 }] });
  await f.seed("update order_items set charges_billed_separately=true, die_service_charge=10000, freight_charge=2000, hsn_code='7604' where id=$1", [line]);
  if (terms) await f.call("dispatch_finance_command", "terms.set", { scope: "order", order_id: order, reason: "Agreed in the order confirmation", ...terms }, i.accounts);
  return { order, line };
}
async function pack({ order, line }, kg) {
  const dispatch = id(), row = id();
  await f.packDispatch({ id: dispatch, order, lines: [{ id: row, kg, rate: 200, item: line }] });
  return { dispatch, row };
}
/** An issued invoice of one packed dispatch; the charge lines come from the real writer. */
async function bill({ order, line }, { dispatch, row }, kg, paid = 0) {
  const invoice = id();
  await f.seed(`insert into invoices(id,company_id,customer_id,order_id,dispatch_id,invoice_number,invoice_date,due_date,status,subtotal,tax_total,grand_total,amount_paid,place_of_supply_state_code,supplier_state_code)
    values($1,$2,$3,$4,$5,$6,$7,$8,'generated',0,0,0,0,'27','07')`, [invoice, i.company, i.customer2, order, dispatch, `INV-RC-${invoice.slice(-4)}`, istDay(), istDay(30)]);
  await f.seed(`insert into invoice_items(id,company_id,invoice_id,order_item_id,source_line_id,source_record_id,profile_id,line_kind,quantity,unit_rate,line_total,gst_percent,hsn_code)
    values($1,$2,$3,$4,$5,$6,$7,'goods',$8,200,$8::numeric*200,18,'7604')`, [id(), i.company, invoice, line, row, dispatch, i.profile2, kg]);
  await f.db.exec("alter table invoice_items disable trigger user; alter table invoice_items enable trigger canonicalize_invoice_charge_line");
  await f.raw("select private.add_invoice_charge_lines($1,$2)", [invoice, i.company]);
  await f.db.exec("alter table invoice_items enable trigger user");
  await f.seed(`update invoices i set subtotal=t.goods, tax_total=t.goods*0.18, grand_total=t.goods*1.18, amount_paid=$2
    from (select sum(line_total) goods from invoice_items where invoice_id=$1) t where i.id=$1`, [invoice, paid]);
  return invoice;
}
const charges = async invoice => (await f.db.query("select line_kind, line_total::int amount from invoice_items where invoice_id=$1 and line_kind<>'goods' order by 1", [invoice])).rows;
const bothCharges = [{ line_kind: "die_charge", amount: 10000 }, { line_kind: "freight_charge", amount: 2000 }];

test("a quote line saved without a recovery uses the planning recovery", async () => {
  assert.equal(n(await value("(select column_default from information_schema.columns where table_schema='public' and table_name='quote_items' and column_name='expected_recovery_percent')", [])), 75);
});

test("payment before dispatch needs the die and freight charges as well as the goods", async () => {
  const a = await chargedOrder({ terms: { terms: "payment_before_dispatch" } });
  const first = await pack(a, 200);
  let k = await clearance(first.dispatch);
  assert.deepEqual([k.state, n(k.amounts.dispatch_value), n(k.amounts.required)], ["blocked", 61360, 61360], "200 kg goods 47,200 + charges 14,160");

  // Money for the goods alone used to clear the truck.
  await f.seed("insert into customer_on_account_credits(id,company_id,customer_id,source,payment_method,received_on,amount,created_by) values($1,$2,$3,'receipt','bank_transfer',$4,$5,$6)", [id(), i.company, i.customer2, istDay(), 47200 + 35000, i.accounts]);
  assert.equal(n((await clearance(first.dispatch)).amounts.received), 47200, "the other open invoices of Rs 35,000 come first");
  assert.equal((await clearance(first.dispatch)).state, "blocked");
  await assert.rejects(f.gateOut(first.dispatch), /Finance clearance is needed/);
  await f.seed("update customer_on_account_credits set amount=amount+14160 where customer_id=$1", [i.customer2]);
  assert.equal((await clearance(first.dispatch)).state, "covered");
  await f.gateOut(first.dispatch);

  // The rest of the line owes goods only: its charges fell due with the first truck.
  const second = await pack(a, 300);
  k = await clearance(second.dispatch);
  assert.deepEqual([n(k.amounts.dispatch_value), n(k.amounts.earlier_dispatched_value), n(k.amounts.required)], [70800, 61360, 132160]);

  // Billing the first truck moves nothing: the total still equals the order.
  await bill(a, first, 200, 61360);
  assert.equal(n((await clearance(second.dispatch)).amounts.required), 132160);
});

test("credit exposure counts unbilled charges once, and the gate check includes them", async () => {
  const before = n((await exposure()).unbilled);
  const a = await chargedOrder();
  const remaining = () => value("private.ap3_order_remaining_value($1,$2)", [i.company, a.order]);
  assert.equal(n(await remaining()), 132160);
  const first = await pack(a, 200), second = await pack(a, 300);
  await f.gateOut(first.dispatch);
  assert.equal(n((await exposure()).unbilled) - before, 61360);
  assert.equal(n(await remaining()), 70800, "a charge is owed with the dispatch or with the order, never both");

  // 35,000 open + 61,360 unbilled + 70,800 for this truck = 1,67,160.
  const limit = amount => f.seed("insert into customer_credit_limits(id,company_id,customer_id,credit_limit,credit_days,grace_days,reason,set_by,status) values($1,$2,$3,$4,30,60,'Synthetic limit',$5,'active')", [id(), i.company, i.customer2, amount, i.owner]);
  await limit(167159);
  await assert.rejects(f.gateOut(second.dispatch), /Credit hold/);
  await f.seed("update customer_credit_limits set credit_limit=167160 where customer_id=$1", [i.customer2]);
  await f.gateOut(second.dispatch);
  assert.equal(n((await exposure()).unbilled) - before, 132160, "two unbilled trucks of one line carry its charges once");
  assert.equal(n(await remaining()), 0);

  await bill(a, first, 200);
  assert.equal(n((await exposure()).unbilled) - before, 70800, "billed charges are owed on the invoice");
});

test("a line whose charges are inside the kg rate adds nothing", async () => {
  const a = await chargedOrder({ terms: { terms: "payment_before_dispatch" } });
  await f.seed("update order_items set charges_billed_separately=false where id=$1", [a.line]);
  const p = await pack(a, 200);
  assert.equal(n((await clearance(p.dispatch)).amounts.required), 47200);
  assert.equal(n(await value("private.unbilled_dispatch_charges($1,$2)", [i.company, p.dispatch])), 0);
});

test("after a full return the replacement invoice carries the die and freight again, and the credit cannot then be reversed", async () => {
  const a = await chargedOrder();
  const first = await pack(a, 500);
  await f.gateOut(first.dispatch);
  const invoice = await bill(a, first, 500);
  assert.deepEqual(await charges(invoice), bothCharges);
  await f.seed("update dispatches set delivery_status='returned' where id=$1", [first.dispatch]);

  const replacement = await pack(a, 500);
  await f.gateOut(replacement.dispatch);
  const draft = async () => {
    await f.raw("select private.ap3_prepare_invoice_draft($1,$2)", [i.company, replacement.dispatch]);
    return n((await f.one("select charges_value from invoice_drafts where dispatch_id=$1", [replacement.dispatch])).charges_value);
  };
  assert.equal(await draft(), 0, "the charges are still billed until the return is credited");
  const credit = await asAccounts("select public.issue_dispatch_return_credit_note_atomic($1,'Full load returned by customer',$2) id", [first.dispatch, id()]);
  assert.equal((await f.one("select status from invoices where id=$1", [invoice])).status, "credited");
  assert.equal(await draft(), 12000);
  assert.equal(n(await value("private.unbilled_dispatch_charges($1,$2)", [i.company, replacement.dispatch])), 14160);

  const again = await bill(a, replacement, 500);
  assert.deepEqual(await charges(again), bothCharges);
  const reverse = () => asAccounts("select public.reverse_credit_note_atomic($1,'Credit raised in error') id", [credit.id]);
  await assert.rejects(reverse(), /cannot be reversed: its die charge is billed again on invoice INV-RC-/);
  await f.seed("update invoices set status='cancelled' where id=$1", [again]);
  await reverse();
  assert.equal((await f.one("select status from credit_notes where id=$1", [credit.id])).status, "reversed");
  const third = await bill(a, replacement, 500);
  assert.deepEqual(await charges(third), [], "a reversed credit puts the charge back on the first invoice");
});

test("an invoice with die and freight lines can be issued; a goods line without kg still cannot", async () => {
  const a = await chargedOrder();
  const p = await pack(a, 500);
  const invoice = await bill(a, p, 500);
  // The totals statement of the invoice writer seals the lines once the status is 'sent'.
  await f.seed("update invoices set status='sent' where id=$1", [invoice]);
  const seal = () => f.asOwnerFor("update invoices set updated_at=now() where id=$1", [invoice], i.accounts);
  await f.seed("update invoice_items set quantity=null where invoice_id=$1 and line_kind='goods'", [invoice]);
  await assert.rejects(seal(), /Malformed issued_invoice snapshot/);
  await f.seed("update invoice_items set quantity=500 where invoice_id=$1 and line_kind='goods'", [invoice]);
  await seal();
  const { issued_snapshot: sealed } = await f.one("select issued_snapshot from invoices where id=$1", [invoice]);
  assert.deepEqual(sealed.items.map(line => n(line.line_total)).sort((x, y) => x - y), [2000, 10000, 100000]);
});

test("a partial credit leaves the charges billed", async () => {
  const a = await chargedOrder();
  const first = await pack(a, 200), second = await pack(a, 300);
  const invoice = await bill(a, first, 200);
  await f.seed(`insert into credit_notes(id,company_id,invoice_id,dispatch_id,credit_note_number,credit_date,reason,subtotal,tax_total,grand_total,item_snapshot,idempotency_key,created_by,status)
    select $1,$2,$3,$4,'CN-RC-1',$5,'Goods line credited',40000,7200,47200,jsonb_build_array(jsonb_build_object('id',id)),$1,$6,'issued' from invoice_items where invoice_id=$3 and line_kind='goods'`,
    [id(), i.company, invoice, first.dispatch, istDay(), i.accounts]);
  assert.deepEqual(await charges(await bill(a, second, 300)), []);
});

// 3,000 kg at 75% recovery needs 4,000 kg of billet: 11 standard 7 inch x 5.8 m billets of 388.823 kg.
async function billetOrder({ kg = 3000 } = {}) {
  const order = id(), line = id();
  await f.seed("update aluminium_profiles set billet_diameter_required_inch=7 where id=$1", [i.profile2]);
  await f.confirmOrder({ id: order, lines: [{ id: line, kg }] });
  await f.seed("update orders set production_profile_id=$2, production_quantity_kg=$3 where id=$1", [order, i.profile2, kg]);
  await f.raw("select public.rebuild_order_billet_requirements($1)", [order]);
  return order;
}
async function billets(count, { mm, kg }) {
  const lot = id();
  await f.seed(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status)
    values($1,$2,$3,$4,$5,'6063','T5',$6,7,177.8,$7,$8,'received')`, [lot, i.company, `OB-${lot.slice(-4)}`, i.vendor, istDay(), count, mm, count * kg]);
  for (let k = 1; k <= count; k++) await f.seed(`insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
    values($1,$2,$3,'outsourced',$4,$5,7,177.8,$6,'6063','T5',$7,'cast')`, [id(), i.company, lot, `OUT-${lot.slice(-4)}-${k}`, k, mm, kg]);
}
const allocate = () => f.raw("select public.allocate_billets_by_priority($1)", [i.company]);
const state = async order => {
  const o = await f.one("select current_stage, billets_required r, billets_allocated a, billets_short s, billet_allocation_status st from orders where id=$1", [order]);
  return [o.current_stage, o.st, o.r, o.a, o.s];
};
const linkedKg = async order => n((await f.one("select coalesce(sum(weight_kg),0) kg from foundry_billets where order_id=$1 and status='allocated'", [order])).kg);

test("short billets do not make an order billet ready until their weight covers it", async () => {
  const order = await billetOrder();
  assert.deepEqual(await state(order), ["order_confirmed", "shortage", 11, 0, 11]);
  await billets(11, { mm: 2900, kg: 194.411 });
  await allocate();
  // 11 half-length billets are 2,138.5 kg of the 4,000 kg needed; by count this order used to be ready.
  assert.deepEqual(await state(order), ["order_confirmed", "partial", 16, 11, 5]);
  await billets(20, { mm: 2900, kg: 194.411 });
  await allocate();
  assert.deepEqual(await state(order), ["billet_ready", "complete", 21, 21, 0]);
  assert.ok(await linkedKg(order) >= 4000);
  assert.equal(n((await f.one("select count(*) c from foundry_billets where status='cast' and order_id is null")).c), 10, "no more is taken than the order needs");
  await f.raw("select public.rebuild_order_billet_requirements($1)", [order]);
  assert.deepEqual(await state(order), ["billet_ready", "complete", 21, 21, 0], "a rebuild keeps the billets that cover the weight");
});

test("standard billets keep their count, and long billets need fewer", async () => {
  const standard = await billetOrder();
  await billets(12, { mm: 5800, kg: 388.823 });
  await allocate();
  assert.deepEqual(await state(standard), ["billet_ready", "complete", 11, 11, 0]);
  const long = await billetOrder({ kg: 1500 });
  await f.seed("update foundry_billets set status='scrap' where status='cast'");
  await billets(6, { mm: 11600, kg: 777.646 });
  await allocate();
  assert.deepEqual(await state(long), ["billet_ready", "complete", 3, 3, 0]);
});

test("a smaller order returns only the billets it can spare", async () => {
  const order = await billetOrder();
  await billets(21, { mm: 2900, kg: 194.411 });
  await allocate();
  await f.seed("update orders set production_quantity_kg=1500, manufacturing_weight_kg=1500 where id=$1", [order]);
  await f.raw("select public.rebuild_order_billet_requirements($1)", [order]);
  assert.deepEqual((await state(order)).slice(1), ["complete", 11, 11, 0]);
  assert.ok(await linkedKg(order) >= 2000);
});

test("finished production never calls for another billet", async () => {
  const order = await billetOrder();
  await billets(11, { mm: 5700, kg: 360 });
  await allocate();
  assert.equal((await state(order))[4], 1, "11 light billets are 3,960 kg of 4,000 kg");
  const line = (await f.one("select id from order_items where order_id=$1", [order])).id;
  await f.seed(`insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,status,planned_quantity_kg,actual_quantity_kg,completed_at,job_number)
    values($1,$2,$3,$4,$5,'completed',3000,3000,now(),'JOB-RC-1')`, [id(), i.company, order, line, i.profile2]);
  await f.raw("select public.refresh_order_billet_allocations($1)", [order]);
  assert.deepEqual((await state(order)).slice(1), ["complete", 11, 11, 0]);
});

test("the material-risk alert reads free stock as metal", async () => {
  const order = await billetOrder();
  await billets(11, { mm: 2900, kg: 194.411 });
  const risk = await value("private.olo_requirement_risk($1,(select id from order_billet_requirements where order_id=$2))", [i.company, order]);
  assert.deepEqual([risk.state, risk.needed, risk.outsourced_available, risk.short], ["short", 11, 11, 5]);
});
