import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { candidatesSchema, coverageSchema, historySchema, metalPageSchema, profitPageSchema, releasePageSchema, settingsReadSchema } from "../lib/finance/commercial-control.ts";

// Phase 11 (migration 20261215500000): every authority type enforced (discount, payment, concession, price override
// added), payment releases with maker-checker, expiry, rejection, escalation and emergency review, the metal exposure
// register and profitability by dimension, all through public.commercial_control_command. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cc = (command, payload, actor = i.owner) => f.ap("commercial_control_command", command, payload ?? {}, actor);
const rule = (payload) => f.ap("fs_authority", "save_rule", { min_amount: 0, max_amount: null, second_approver_from: null, second_approver_roles: null, ...payload }, i.owner);
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const num = (v) => (v === null || v === undefined ? v : Number(v));

async function approvedExpense(total) {
  const id = f.next();
  await f.seed(`insert into expense_ledger(id,company_id,expense_number,vendor_id,vendor_name_snapshot,expense_category,description,total_amount,amount_paid,balance_amount,
      payment_status,approval_status,approved_by,approved_at,created_by,invoice_date,currency)
    values($1,$2,$3,$4,'Hydraulics Co','repairs','Press seal kit',$5,0,$5,'unpaid','approved',$6,now(),$7,current_date,'INR')`,
  [id, i.company, `EXP-P11-${id.slice(-4)}`, i.vendor, total, i.owner, i.accounts2]);
  return id;
}
const pay = (expense, amount, actor = i.accounts) => f.asUser("select public.record_expense_payment_atomic($1,$2::jsonb,$3) r",
  [expense, JSON.stringify({ amount_paid: amount, payment_method: "bank_transfer", reference_number: `UTR${crypto.randomUUID().slice(0, 8)}` }), crypto.randomUUID()], actor);

test("P11 coverage lists all 11 authority types; rules can now be published for the four that were not connected", async () => {
  const cov = await cc("coverage", {}, i.salesManager);
  coverageSchema.parse(cov); // the page reads exactly this shape
  assert.equal(cov.types.length, 11);
  assert.deepEqual(cov.types.map((t) => t.type).filter((t) => ["discount", "payment", "concession", "price_override"].includes(t)).sort(),
    ["concession", "discount", "payment", "price_override"]);
  await f.seed("update app_users set dealer_id=gen_random_uuid() where id=$1", [i.dealer]); // a working dealer login, refused by its role
  await refused(cc("coverage", {}, i.dealer), /not permitted|role|denied/i);
  await refused(cc("metal.register", {}, i.salesManager), /not permitted|role|denied/i);

  await rule({ transaction_type: "payment", approver_roles: ["owner", "admin"], reason: "Owner or admin releases payments" });
  await rule({ transaction_type: "concession", approver_roles: ["owner", "quality"], reason: "Quality head approves concessions" });
  await rule({ transaction_type: "price_override", approver_roles: ["owner"], reason: "Only the owner sells below floor" });
  await rule({ transaction_type: "discount", approver_roles: ["owner", "sales_manager"], reason: "Discount authority" });
  await refused(rule({ transaction_type: "concession", approver_roles: ["sales_manager"], reason: "Sales approves concessions" }), /access to this workflow/);
  await refused(rule({ transaction_type: "payment", approver_roles: ["quality"], min_amount: 500000, reason: "Quality pays suppliers" }), /access to this workflow/);
  const after = await cc("coverage", {});
  assert.equal(after.types.find((t) => t.type === "payment").rules, 1);

  const retired = await one("select id from authority_rules where company_id=$1 and transaction_type='payment'", [i.company]);
  await f.ap("fs_authority", "retire_rule", { id: retired.id, reason: "Replaced by banded policy" }, i.owner);
  await rule({ transaction_type: "payment", approver_roles: ["owner"], reason: "Owner releases every payment" });
  const history = await cc("policy.history", { type: "payment" }, i.accounts);
  historySchema.parse(history);
  assert.deepEqual(history.versions.map((v) => v.active), [true, false], "versions newest first, the retired one kept");
});

test("P11 payment releases: no rule = unchanged; with a rule a payment needs an approved, unexpired release from someone else", async () => {
  const exp = await approvedExpense(200000);
  await pay(exp, 1000); // no payment rule yet: recorded as before
  await rule({ transaction_type: "payment", approver_roles: ["owner", "admin"], second_approver_from: 50000, second_approver_roles: ["owner"], reason: "Payments policy Dec 2026" });
  await refused(pay(exp, 5000), /payment release/);

  const req = await cc("payment.request", { expense_id: exp, amount: 10000, reason: "Seal kit supplier due 15 Dec" }, i.accounts);
  await refused(cc("payment.request", { expense_id: exp, amount: 999999, reason: "Too much" }, i.accounts), /no more than the balance/);
  await refused(cc("payment.approve", { id: req.id }, i.accounts), /own entry|does not approve/);
  await refused(cc("payment.reject", { id: req.id }, i.admin), /reason for rejecting/);
  const ok = await cc("payment.approve", { id: req.id, note: "Checked GRN" }, i.admin);
  assert.equal(ok.status, "approved");
  await pay(exp, 10000);
  assert.equal((await one("select status from payment_release_requests where id=$1", [req.id])).status, "used");
  await refused(pay(exp, 10000), /payment release/, "a release is used once");

  // Above 50,000 a second, different person (the owner) must approve.
  const big = await cc("payment.request", { expense_id: exp, amount: 60000, reason: "Balance payment" }, i.accounts);
  const first = await cc("payment.approve", { id: big.id }, i.admin);
  assert.equal(first.status, "requested");
  await refused(cc("payment.approve", { id: big.id }, i.admin), /second, different person/);
  assert.equal((await cc("payment.approve", { id: big.id }, i.owner)).status, "approved");
  await f.raw("update payment_release_requests set expires_at = now() - interval '1 minute' where id=$1", [big.id]);
  await refused(pay(exp, 60000), /payment release/, "an expired release cannot be used");
  const list = await cc("payment.list", { status: "expired" }, i.accounts);
  releasePageSchema.parse(list); releasePageSchema.parse(await cc("payment.list", {}, i.accounts));
  candidatesSchema.parse(await cc("payment.candidates", {}, i.accounts));
  assert.deepEqual(list.rows.map((r) => r.id), [big.id]);

  // Rejection needs a reason; the requester never decides their own request.
  const third = await cc("payment.request", { expense_id: exp, amount: 2000, reason: "Freight on seal kit" }, i.admin);
  await refused(cc("payment.reject", { id: third.id, note: "No" }, i.admin), /own payment release/);
  assert.equal((await cc("payment.reject", { id: third.id, note: "Freight is on the supplier" }, i.owner)).status, "rejected");

  // Emergency: owner or admin only, a real reason, a one-day window, and a different person must review it afterwards.
  await refused(cc("payment.emergency", { expense_id: exp, amount: 5000, reason: "Urgent" }, i.owner), /20 to 300/);
  await refused(cc("payment.emergency", { expense_id: exp, amount: 5000, reason: "Supplier stops the seal kit dispatch today unless paid" }, i.accounts), /not permitted|role|denied/i);
  const em = await cc("payment.emergency", { expense_id: exp, amount: 5000, reason: "Supplier stops the seal kit dispatch today unless paid" }, i.owner);
  await pay(exp, 5000);
  assert.equal((await cc("coverage", {})).emergency_unreviewed, 1);
  await refused(cc("payment.review", { id: em.id, note: "Fine by me" }, i.owner), /different person/);
  await cc("payment.review", { id: em.id, note: "Checked supplier letter and UTR" }, i.accounts);
  assert.equal((await cc("coverage", {})).emergency_unreviewed, 0);
  await refused(cc("payment.list", {}, i.foreign).then((r) => { if (r.rows.length) throw new Error("foreign rows"); throw new Error("not permitted"); }), /not permitted/);
  const audits = await one("select count(*)::int n from audit_logs where company_id=$1 and action like 'payment_release.%'", [i.company]);
  assert.ok(audits.n >= 6);
});

test("P11 discount: the person completing a quotation approval must hold discount authority; a second qualifying person above the band", async () => {
  await rule({ transaction_type: "discount", approver_roles: ["owner", "sales_manager"], second_approver_from: 5000, second_approver_roles: ["owner", "admin"],
    reason: "Discount authority Dec 2026" });
  const small = await f.reviewQuote({ total: 50000 });
  await f.seed("update quote_items set discount=2000 where quote_id=$1", [small]);
  await f.decide("quote", small, "approve", i.salesManager);
  assert.equal((await one("select status from quotes where id=$1", [small])).status, "approved_for_sending");

  const big = await f.reviewQuote({ total: 90000 });
  await f.seed("update quote_items set discount=6000 where quote_id=$1", [big]);
  await f.decide("quote", big, "approve", i.salesManager);
  assert.equal((await one("select status from quotes where id=$1", [big])).status, "internal_review", "held for a second discount approver");
  await f.decide("quote", big, "approve", i.owner);
  assert.equal((await one("select status from quotes where id=$1", [big])).status, "approved_for_sending");
  const steps = (await f.db.query("select step, completes, approver_role from authority_approvals where source_id=$1 and transaction_type='discount' order by approved_at",
    [big])).rows.map((r) => [r.step, r.completes, r.approver_role]);
  assert.deepEqual(steps, [[1, false, "sales_manager"], [2, true, "owner"]]);

  // Without discount authority the approval is refused outright.
  await f.raw("update authority_rules set retired_at=now(), retired_by=$1, retired_reason='test' where company_id=$2 and transaction_type='discount'", [i.owner, i.company]);
  await rule({ transaction_type: "discount", approver_roles: ["owner"], reason: "Only the owner gives discounts" });
  const third = await f.reviewQuote({ total: 40000 });
  await f.seed("update quote_items set discount=1500 where quote_id=$1", [third]);
  await refused(f.decide("quote", third, "approve", i.salesManager), /Discount of INR 1500.00/);
  assert.equal((await one("select status from quotes where id=$1", [third])).status, "internal_review");
});

test("P11 price override and concession go through the authority rules, held for a second person when the band says so", async () => {
  // Below-floor exception: shortfall (30 - 20) x 570 kg = INR 5,700.
  await f.seed(`insert into price_floors(id,company_id,alloy,finishing_type,min_kg,max_kg,floor_per_kg,status,reason,set_by) values($1,$2,null,null,0,null,30,'active','Floor Dec 2026',$3)`,
    [f.next(), i.company, i.owner]);
  const q = await f.reviewQuote({ total: 60000 });
  await f.seed("update quote_items set conversion_charge_per_kg=20 where quote_id=$1", [q]);
  const req = await f.ap("ap_quote_sales", "floor_request", { quote_id: q, reason: "Matching a competing offer for this project" }, i.sales);
  await rule({ transaction_type: "price_override", approver_roles: ["owner", "admin"], second_approver_from: 5000, second_approver_roles: ["owner"], reason: "Floor overrides" });
  assert.equal((await f.ap("ap_quote_sales", "floor_decide", { request_id: req.id, decision: "approve", note: "Fine for this project" }, i.admin)).status, "requested");
  const amount = await one("select amount from authority_approvals where source_id=$1 and transaction_type='price_override'", [req.id]);
  assert.equal(num(amount.amount), 5700);
  assert.equal((await f.ap("ap_quote_sales", "floor_decide", { request_id: req.id, decision: "approve", note: "Agreed" }, i.owner)).status, "approved");

  // Concession: quality approves first, the owner second (band from INR 0).
  await rule({ transaction_type: "concession", approver_roles: ["owner", "quality"], second_approver_from: 0, second_approver_roles: ["owner"], reason: "Concessions need the owner" });
  const o = await f.order({});
  const job = await f.readyJob({ order: o.order, line: o.line, kg: 570 });
  const stock = f.next();
  await f.seed(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,quantity_pieces,total_weight_kg,bundle_number,status,origin_type,alloy,temper,qc_status,piece_length_m,production_job_id)
    values($1,$2,$3,'mill_finish',120,20,114,$4,'available','production_surplus','6063','T5','released',6,$5)`, [stock, i.company, i.profile2, `STK-P11-${stock.slice(-4)}`, job]);
  const qr = (command, payload, actor = i.quality) => f.ap("quality_release_command", command, payload, actor);
  const restriction = await qr("restriction.open", { restriction_kind: "customer", subject_kind: "stock", subject_id: stock, customer_id: i.customer, reason: "Customer requires primary-metal billets only" });
  const today = (await one("select private.ist_today()::text d")).d;
  const asked = await qr("concession.request", { restriction_id: restriction.id, customer_id: i.customer, reason: "Customer QA accepted by email ref 4471", valid_until: today }, i.dispatchManager);
  await qr("concession.approve", { id: asked.id, note: "Checked email 4471" });
  assert.equal((await one("select approved_at from quality_concessions where id=$1", [asked.id])).approved_at, null, "first of two: not yet in force");
  await qr("concession.approve", { id: asked.id, note: "Owner agrees" }, i.owner);
  assert.ok((await one("select approved_at from quality_concessions where id=$1", [asked.id])).approved_at);
});

test("P11 metal register keeps acceptance, advance, reservation and price protection apart; profit counts only evidenced jobs", async () => {
  const o = await f.order({ kg: 1000 });
  await f.seed("insert into order_metal_terms(order_id,company_id,basis,note,set_by) values($1,$2,'fixed','Fixed for this project',$3)", [o.order, i.company, i.owner]);
  await f.seed(`insert into metal_bookings(id,company_id,order_id,supplier_reference,quantity_kg,rate_per_kg,booked_on,status,booked_by)
    values($1,$2,$3,'NALCO booking 77',400,231,current_date,'open',$4)`, [f.next(), i.company, o.order, i.owner]);
  const customer = (await one("select customer_id from orders where id=$1", [o.order])).customer_id;
  await f.seed(`insert into customer_on_account_credits(id,company_id,customer_id,source,payment_method,received_on,amount,applied_amount,status,created_by)
    values($1,$2,$3,'receipt','bank_transfer',current_date,50000,0,'open',$4)`, [f.next(), i.company, customer, i.accounts]);
  const reg = await cc("metal.register", {}, i.accounts);
  metalPageSchema.parse(reg);
  const row = reg.rows.find((r) => r.order_id === o.order);
  assert.ok(row, "the open order is on the register");
  assert.equal(row.basis, "fixed"); assert.equal(row.basis_recorded, true);
  assert.equal(num(row.external_booked_kg), 400); assert.equal(num(row.protected_kg), 400); assert.equal(num(row.protected_rate), 231);
  assert.equal(num(row.advance_received), 50000);
  assert.equal(num(row.uncovered_kg), num(row.open_kg) - 400);
  assert.ok(row.notes.some((n) => /advance money on account, but it does not lock/.test(n)), "an advance is not price protection");
  assert.match(reg.basis, /none of them is taken to establish another/);

  await f.job({ kg: 570, input: 600 });
  const profit = await cc("profit.by", { dimension: "profile" }, i.accounts);
  profitPageSchema.parse(profit);
  for (const dimension of ["order", "order_line", "customer", "salesperson", "die", "alloy", "press", "route", "segment", "customer_type", "business_unit"])
    profitPageSchema.parse(await cc("profit.by", { dimension }, i.accounts));
  settingsReadSchema.parse(await cc("settings", {}, i.accounts));
  assert.ok(profit.rows.length >= 1);
  const p = profit.rows[0];
  assert.equal(p.net, null, "no overhead rate set, so no net figure");
  assert.ok(p.unevidenced_jobs >= 1 && p.missing.length >= 1, "a job without invoicing is reported as missing evidence, not profit");
  await refused(cc("profit.by", { dimension: "colour" }, i.accounts), /Unknown dimension/);
  await refused(cc("settings.save", { approval_valid_days: 7, escalate_after_hours: 24, overhead_per_kg: 12, reason: "Overhead study" }, i.admin), /not permitted|role|denied/i);
  const s = await cc("settings.save", { approval_valid_days: 5, escalate_after_hours: 12, overhead_per_kg: 12.5, reason: "Overhead from FY26 study" }, i.owner);
  assert.equal(num(s.overhead_per_kg), 12.5);
});
