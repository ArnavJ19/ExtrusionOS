// FS-24 automatic GST submission and monthly returns; FS-75 the remaining approval paths.
import test from "node:test";
import assert from "node:assert/strict";
import { createBatch6Fixture, ids as i, istDay, seedPackedGoodsLine } from "../scripts/lib/autopilot-batch6-fixture.mjs";
import { submitQueuedGstDocuments } from "../lib/compliance/gst-submission.ts";

let f;
test.before(async () => { f = await createBatch6Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const gst = (command, payload = {}, actor = i.accounts) => f.call("gst_compliance_command", command, payload, actor);
const seller = { legal_name: "Omalco Extrusion Pvt Ltd", gst_number: "07AAACX1234A1ZZ", billing_address: "Plot 7 Industrial Area", city: "Delhi", pincode: "110020" };
const buyer = { company_name: "Sharma Fabricators", gst_number: "27ABCDE1234F1Z0", billing_address: "Gate 3 Chakan MIDC", city: "Pune", pincode: "411001" };
// The issuing guards are not under test: the invoice is prepared with them off, then its status changes with the queue trigger on.
async function issue(id = i.inv1, snapshot = buyer) {
  await f.seed("update invoices set issued_at=null, status='draft', invoice_date=$4, subtotal=10000, tax_total=1800, grand_total=11800, igst_amount=1800, supplier_snapshot=$2, customer_snapshot=$3 where id=$1", [id, seller, snapshot, istDay()]);
  await seedPackedGoodsLine(f, id);
  await f.db.exec("alter table invoices disable trigger user; alter table invoices enable trigger zz_fs24_gst_queue");
  // The queue is filled when the transaction ends, still as the person who issued the invoice.
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [i.accounts]);
    await f.db.query("update invoices set issued_at=now(), status='generated' where id=$1", [id]); await f.immediate();
    await f.db.query("select set_config('request.jwt.claim.sub','',true)");
  } finally { await f.db.exec("alter table invoices enable trigger user"); }
}
const applicable = () => f.call("ap_einvoice", "save_settings", { applicable: true, applicable_from: istDay(-90), reason: "Synthetic accounts applicability confirmation" }, i.accounts);
const automate = (einvoice, eway) => gst("save_settings", { einvoice_auto: einvoice, eway_auto: eway, reason: "Provider contract signed in December" }, i.owner);
const queue = (actor = i.accounts, payload = {}) => gst("queue", payload, actor);

/** The provider and the service connection the scheduled route uses. */
const env = { GST_PROVIDER_MODE: "production", GST_PROVIDER_TOKEN: "test-token", GST_PROVIDER_COMPANY_ID: i.company, GST_PROVIDER_PRODUCTION_URL: "https://gst.invalid/v1" };
const service = { rpc: async (name, payload) => {
  const keys = Object.keys(payload);
  try { return { data: (await f.raw(`select public.${name}(${keys.map((key, n) => `${key} => $${n + 1}`).join(", ")}) r`, Object.values(payload))).rows[0].r, error: null }; }
  catch (error) { return { data: null, error: { message: error.message } }; }
} };
const provider = (answer, seen = []) => async (url, init) => {
  const body = JSON.parse(init.body); seen.push(body);
  const { status = 200, ...extra } = answer(body);
  return new Response(JSON.stringify({ mode: body.mode, operation: body.operation, request_id: body.request_id, document_number: body.document_number, ...extra }), { status });
};
const irn = body => ({ irn: { Irn: "a".repeat(64), AckNo: "112410001234567", AckDt: `${istDay()} 10:15:00`, SignedQRCode: "eyJhbGciOiJSUzI1NiJ9.eyJkYXRhIjoic3ludGhldGljIn0.c2lnbmF0dXJl", DocNo: body.document_number, DocDtls: { No: body.document_number } } });

test("nothing is queued until the owner switches it on, and accounts must first confirm e-invoicing", async () => {
  await issue();
  assert.equal((await queue()).total, 0);
  await assert.rejects(automate(true, false), /confirm that e-invoicing applies/);
  await applicable();
  await assert.rejects(gst("save_settings", { einvoice_auto: true, eway_auto: false, reason: "Accounts would like this" }, i.accounts), /Only the owner/);
  await automate(true, false);
  await issue(i.inv2);
  const rows = (await queue()).rows;
  assert.deepEqual(rows.map(row => [row.kind, row.record_id, row.status]), [["einvoice", i.inv2, "queued"]]);
  assert.equal((await queue(i.dispatchUser)).total, 0, "dispatch follows e-way bills only");
  await assert.rejects(gst("queue", {}, i.sales), error => error.code === "42501");
  assert.equal((await queue(i.foreign)).total, 0);
});

test("an unregistered buyer and an already submitted invoice are not queued; one invoice is queued once", async () => {
  await applicable(); await automate(true, false);
  await issue(i.inv1, { ...buyer, gst_number: null });
  assert.equal((await queue()).total, 0);
  await issue(i.inv2);
  await f.db.exec("alter table invoices disable trigger user; alter table invoices enable trigger zz_fs24_gst_queue");
  await f.asOwnerFor("update invoices set status='sent' where id=$1", [i.inv2], i.accounts); await f.immediate();
  await f.db.exec("alter table invoices enable trigger user");
  assert.equal((await queue()).total, 1);
});

test("the worker sends the e-invoice and saves its number through the same command as the screen", async () => {
  await applicable(); await automate(true, false); await issue();
  assert.equal(await submitQueuedGstDocuments(service, {}), null, "without a provider the document waits");
  assert.equal((await queue()).rows[0].attempts, 0);
  const seen = [];
  const summary = await submitQueuedGstDocuments(service, env, provider(irn, seen));
  const [row] = (await queue()).rows;
  assert.deepEqual([summary.accepted, row.status], [1, "accepted"], row.message);
  assert.equal(seen[0].details.DocDtls.No, "OMX/26-27/0101");
  assert.deepEqual(await f.one("select irn, imported_by from invoice_irns where invoice_id=$1", [i.inv1]), { irn: "a".repeat(64), imported_by: i.accounts });
  assert.equal((await submitQueuedGstDocuments(service, env, provider(irn))).accepted, 0, "nothing is left to send");
});

test("test mode never counts as filed", async () => {
  await applicable(); await automate(true, false); await issue();
  await submitQueuedGstDocuments(service, { ...env, GST_PROVIDER_MODE: "sandbox", GST_PROVIDER_SANDBOX_URL: "https://sandbox.invalid" }, provider(irn));
  assert.equal((await queue()).rows[0].status, "tested");
  assert.equal(await f.one("select 1 from invoice_irns where invoice_id=$1", [i.inv1]), undefined);
});

test("a network failure is tried again, five times, then a person is told; a bad document goes straight to a person", async () => {
  await applicable(); await automate(true, false); await issue();
  const failing = provider(() => ({ status: 503 }));
  for (let attempt = 1; attempt <= 5; attempt++) {
    await submitQueuedGstDocuments(service, env, failing);
    const [row] = (await queue()).rows;
    assert.deepEqual([row.attempts, row.status], [attempt, attempt < 5 ? "queued" : "needs_attention"]);
    assert.match(row.message, /HTTP 503/);
    assert.equal((await submitQueuedGstDocuments(service, env, failing)).waiting, 0, "it waits before the next try");
    await f.seed("update gst_submission_queue set next_attempt_at=now() - interval '1 minute' where status='queued'");
  }
  const notice = await f.one("select count(*)::int n from notifications where condition_key like 'gst-submission:%' and resolved_at is null");
  assert.equal(notice.n, 2);
  const [row] = (await queue()).rows;
  await gst("retry", { id: row.id });
  await submitQueuedGstDocuments(service, env, provider(irn));
  assert.equal((await queue()).rows[0].status, "accepted");

  await issue(i.inv2, { ...buyer, pincode: null });
  await submitQueuedGstDocuments(service, env, provider(irn));
  const bad = (await queue()).rows.find(item => item.record_id === i.inv2);
  assert.deepEqual([bad.status, bad.attempts], ["needs_attention", 1]);
  await gst("withdraw", { id: bad.id, reason: "Submitted on the portal by hand" });
  assert.equal((await queue(i.accounts, { status: "withdrawn" })).total, 1);
});

test("a released vehicle queues its e-way bill above the threshold, and the number reaches the dispatch", async () => {
  await automate(false, true);
  const order = f.next(), dispatch = f.next();
  await f.seed("update customers set pincode='411001', city='Pune', billing_address='Gate 3 Chakan MIDC' where id=$1", [i.customer2]);
  await f.seed("update companies set gst_number='07AAACX1234A1ZZ', billing_address='Plot 7', city='Delhi', pincode='110020' where id=$1", [i.company]);
  await f.seed("insert into orders(id,company_id,order_number,customer_id,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg) values($1,$2,'SO-GST',$3,current_date,'packing',800,800)", [order, i.company, i.customer2]);
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,vehicle_number,transporter_name) values($1,$2,$3,'DC-GST',current_date,'pending','MH12AB1234','Shree Transport')", [dispatch, i.company, order]);
  await f.seed("insert into dispatch_eway_inputs(dispatch_id,company_id,distance_km,transport_mode,vehicle_type,updated_by) values($1,$2,1400,'road','regular',$3)", [dispatch, i.company, i.dispatchUser]);
  await f.seed("update invoices set issued_at=now(), status='generated', dispatch_id=$2, order_id=$3, invoice_date=$6, subtotal=60000, tax_total=10800, grand_total=70800, igst_amount=10800, supplier_snapshot=$4, customer_snapshot=$5 where id=$1", [i.inv1, dispatch, order, seller, buyer, istDay()]);
  await seedPackedGoodsLine(f, i.inv1);
  await f.seed("update invoice_items set line_total=60000, quantity_kg=200, quantity=200, hsn_code='76042100', gst_percent=18 where invoice_id=$1", [i.inv1]);
  await f.gateOut(dispatch, i.dispatchUser);
  assert.deepEqual((await queue(i.dispatchUser)).rows.map(row => [row.kind, row.record_id]), [["eway_bill", dispatch]]);
  const until = new Date(Date.now() + 7 * 86400000).toISOString();
  await submitQueuedGstDocuments(service, env, provider(() => ({ eway: { number: "331000000001", issued_at: new Date().toISOString(), valid_until: until, state: "active", vehicle: "MH12AB1234" } })));
  const [row] = (await queue()).rows;
  assert.equal(row.status, "accepted", row.message);
  assert.equal((await f.one("select eway_bill_number from dispatches where id=$1", [dispatch])).eway_bill_number, "331000000001");
});

test("the month's return is compared with the register, explained when it differs, and agreed by a second person", async () => {
  await f.seed("update invoices set status='cancelled' where company_id=$1", [i.company]);
  await issue();
  const month = `${istDay().slice(0, 7)}-01`;
  const view = await gst("month", { month });
  assert.deepEqual([view.register.b2b_count, view.register.b2b_taxable, view.register.igst, view.register.b2c_taxable], [1, 10000, 1800, 0]);
  const entry = { request_id: f.next(), month, acknowledgement: "AA0712260000001", filed_on: istDay(), filed: { ...view.register } };
  await assert.rejects(gst("prepare_review", { ...entry, filed: { ...view.register, igst: 1700 } }), /Explain the difference/);
  await assert.rejects(gst("prepare_review", { ...entry, filed: { igst: 1800 } }), /every figure/);
  const { id } = await gst("prepare_review", { ...entry, filed: { ...view.register, igst: 1700 }, explanation: "One invoice was filed with last month's return" });
  assert.equal((await gst("prepare_review", { ...entry, filed: { ...view.register, igst: 1700 }, explanation: "One invoice was filed with last month's return" })).id, id);
  await assert.rejects(gst("decide_review", { id, decision: "agreed" }), /second person/);
  await f.seed("update invoices set igst_amount=1900, tax_total=1900 where id=$1", [i.inv1]);
  await assert.rejects(gst("decide_review", { id, decision: "agreed" }, i.owner), /register changed/);
  await f.seed("update invoices set igst_amount=1800, tax_total=1800 where id=$1", [i.inv1]);
  await gst("decide_review", { id, decision: "agreed" }, i.owner);
  assert.equal((await gst("month", { month })).reviews[0].status, "agreed");
  await assert.rejects(gst("prepare_review", { ...entry, request_id: f.next() }), /already agreed/);
  await assert.rejects(gst("month", { month }, i.dispatchUser), error => error.code === "42501");
});

const rule = (type, roles, extra = {}) => f.call("fs_authority", "save_rule", { transaction_type: type, min_amount: 0, max_amount: null, approver_roles: roles, second_approver_from: null, second_approver_roles: null, reason: "Approved by the board", ...extra }, i.owner);

test("an expense rule can let accounts approve above the built-in limit, inside its band only", async () => {
  const expense = async amount => { const id = f.next();
    await f.seed(`insert into expense_ledger(id,company_id,expense_number,expense_category,base_amount,total_amount,balance_amount,approval_status,payment_status,created_by)
      values($1,$2,$3,'miscellaneous',$4,$4,$4,'pending_approval','unpaid',$5)`, [id, i.company, `EXP-${id.slice(-4)}`, amount, i.owner]); return id; };
  const approve = id => f.asUser("select public.transition_expense_approval($1,'approve',null)", [id], i.accounts);
  const large = await expense(60000), larger = await expense(200000);
  await assert.rejects(approve(large), /25,000/);
  await rule("expense", ["accounts"], { max_amount: 100000 });
  await rule("expense", ["owner"], { min_amount: 100000 });
  await approve(large);
  assert.equal((await f.one("select approval_status from expense_ledger where id=$1", [large])).approval_status, "approved");
  await assert.rejects(approve(larger), error => /25,000|approve/.test(error.message));
});

test("a spare count correction follows the stock rule: value, role and a second approver", async () => {
  const spare = f.next(), count = f.next();
  await f.asOwnerFor("insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,average_rate) values($1,$2,'SEAL-9','Seal','pcs',0,1500)", [spare, i.company], i.owner);
  await f.asUser("select public.submit_maintenance_spare_count($1,$2,10,'Counted on the shelf after stock take')", [count, spare], i.productionManager);
  await rule("stock_adjustment", ["owner", "admin"], { second_approver_from: 10000, second_approver_roles: ["owner", "admin"] });
  const decide = actor => f.asUser("select public.decide_maintenance_spare_count($1,'approved','Checked against the shelf and the ledger')", [count], actor);
  await decide(i.owner);
  assert.equal(Number((await f.one("select current_stock from maintenance_spare_parts where id=$1", [spare])).current_stock), 0, "15,000 needs a second person");
  await assert.rejects(decide(i.owner), /second, different person/);
  await decide(i.admin);
  assert.equal(Number((await f.one("select current_stock from maintenance_spare_parts where id=$1", [spare])).current_stock), 10);
  assert.deepEqual((await f.db.query("select step, completes, amount::float from authority_approvals where source_id=$1 order by step", [count])).rows, [{ step: 1, completes: false, amount: 15000 }, { step: 2, completes: true, amount: 15000 }]);
});

test("an order or invoice line carries the quotation's discount and never adds one", async () => {
  const order = f.next(), line = f.next();
  await f.confirmOrder({ id: order, lines: [{ id: line, kg: 500 }] });
  await assert.rejects(f.asOwnerFor("update order_items set discount=500 where id=$1", [line], i.owner), /Give this discount on the quotation/);
  const quote = f.next(), item = f.next();
  await f.seed("insert into quotes(id,company_id,quote_number,customer_id,quote_date,status) values($1,$2,'QT-DISC',$3,current_date,'customer_approved')", [quote, i.company, i.customer2]);
  await f.seed("insert into quote_items(id,company_id,quote_id,profile_id,item_description,discount,quantity_pieces,length_per_piece_m,section_weight_kg_per_m) values($1,$2,$3,$4,'Sliding track',400,100,5,1)", [item, i.company, quote, i.profile2]);
  await f.seed("update order_items set quote_item_id=$2 where id=$1", [line, item]);
  await assert.rejects(f.asOwnerFor("update order_items set discount=401 where id=$1", [line], i.owner), /at most INR 400.00/);
  const trigger = "zz_fs75_carried_discount";
  await f.db.exec(`alter table order_items disable trigger user; alter table order_items enable trigger ${trigger}`);
  await f.asOwnerFor("update order_items set discount=400 where id=$1", [line], i.owner);
  await f.db.exec("alter table order_items enable trigger user");
});
