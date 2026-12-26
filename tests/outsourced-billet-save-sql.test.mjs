// The outsourced billet edit form, from its real server action to the database: what is saved, who may save it, and
// what stays fixed.
import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { createNov7ActionsFixture } from "../scripts/lib/nov-batch7-actions-fixture.mjs";

const { actions, state } = createNov7ActionsFixture("../../lib/actions/operational-records.ts");
const id = n => `0b110000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [lot, vendor, otherVendor, foreign] = [id(1), id(2), id(3), id(4)];
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.afterEach(async () => { await f.rollback(); });

const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const record = { vendor_id: vendor, received_date: "2026-12-01", alloy: "6063", temper: "T6", billet_count: 4, billet_diameter_inch: 6, billet_diameter_mm: 152.4, billet_length_mm: 500, weight_kg: 100,
  weighbridge_reference: "", unit: "kg", price_per_kg: 200, base_amount: 20000, tax_amount: 3600, freight_amount: 0, discount_amount: 0, total_price: 23600, invoice_number: "", invoice_date: "", due_date: "",
  payment_method: "", status: "received", notes: "" };
const version = async () => (await one("select to_char(updated_at at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') v from outsourced_billet_batches where id=$1", [lot])).v;
const batch = () => one("select weight_kg::float kg, billet_count n, total_price::float total, vendor_id, payment_status, notes from outsourced_billet_batches where id=$1", [lot]);
const billets = async () => (await f.db.query("select weight_kg::float kg, status from foundry_billets where outsourced_batch_id=$1 order by billet_number", [lot])).rows;

async function as(role, user = i[role]) {
  const person = await one("select company_id, role from app_users where id=$1", [user]);
  state.context = { companyId: person.company_id, userId: user, role: person.role, dealerId: null };
  state.rpcHandler = async (name, args) => {
    assert.equal(name, "save_foundry_record");
    try { return { data: (await f.asUser("select public.save_foundry_record($1,$2,$3,$4,$5) id", [args.p_kind, args.p_request, args.p_id, args.p_expected_updated_at, args.p_record], user))[0].id, error: null }; }
    catch (error) { return { data: null, error: { message: error.message, code: error.code } }; }
  };
}
const save = async (change = {}, options = {}) => actions.saveOperationalRecordAction({ module: "outsourced_billets", recordId: lot, requestId: f.next(), expectedUpdatedAt: await version(), record: { ...record, ...change }, ...options });
const refused = async (work, text) => { const result = await work; assert.equal(result.success, false); assert.match(result.error, text); };

test.beforeEach(async () => {
  await f.start();
  state.calls.length = 0;
  const other = (await one("select id from companies where id<>$1 limit 1", [i.company])).id;
  await f.seed("insert into vendors(id,company_id,vendor_name,vendor_type) values ($1,$4,'Billet house','other'),($2,$4,'Second billet house','other'),($3,$5,'Other company vendor','other')", [vendor, otherVendor, foreign, i.company, other]);
  // Entered by hand before incoming receipts existed; its triggers build the billets, the stock and the payable.
  await f.db.query(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,unit,price_per_kg,base_amount,tax_amount,total_price)
    values ($1,$2,'OBB-TEST',$3,'2026-12-01','6063','T6',4,6,152.4,500,100,'kg',200,20000,3600,23600)`, [lot, i.company, vendor]);
  await as("owner");
});

test("a correction reaches the batch, its billets, the payable and the audit trail", async () => {
  assert.deepEqual((await billets()).map(row => row.kg), [25, 25, 25, 25]);
  const result = await save({ weight_kg: 120, vendor_id: otherVendor, notes: "Reweighed" });
  assert.deepEqual(result, { success: true, data: { id: lot } });
  assert.equal(state.calls.filter(call => call.table).length, 0, "the action writes no table itself");
  // 120 kg x 200 + 3,600 tax.
  assert.deepEqual(await batch(), { kg: 120, n: 4, total: 27600, vendor_id: otherVendor, payment_status: "unpaid", notes: "Reweighed" });
  assert.deepEqual((await billets()).map(row => row.kg), [30, 30, 30, 30]);
  assert.equal((await one("select total_amount::float t from expense_ledger where source_record_id=$1", [lot])).t, 27600);
  const audit = await one("select actor_id, entity_type from audit_logs where action='foundry_record_updated' and entity_id=$1", [lot]);
  assert.deepEqual(audit, { actor_id: i.owner, entity_type: "outsourced_billet_batch" });
});

test("a repeated request saves once and an outdated form is refused", async () => {
  const requestId = f.next(), expectedUpdatedAt = await version();
  assert.equal((await save({ weight_kg: 110 }, { requestId, expectedUpdatedAt })).success, true);
  assert.equal((await save({ weight_kg: 110 }, { requestId, expectedUpdatedAt })).success, true);
  assert.equal((await one("select count(*)::int n from audit_logs where action='foundry_record_updated' and entity_id=$1", [lot])).n, 1);
  await f.seed("update outsourced_billet_batches set updated_at=updated_at + interval '1 minute' where id=$1", [lot]);
  await refused(save({ weight_kg: 130 }, { expectedUpdatedAt }), /changed\. Reload/);
  assert.equal((await batch()).kg, 110);
});

test("payment status, new batches, other companies' vendors and bad values are refused", async () => {
  assert.equal((await save({ payment_status: "paid" })).success, true);
  assert.equal((await batch()).payment_status, "unpaid");
  await assert.rejects(f.asUser("select public.save_foundry_record('outsourced_billet',$1,$2,$3,$4)", [f.next(), lot, await version(), { payment_status: "paid" }], i.owner), /editable fields/);
  await refused(save({}, { recordId: undefined }), /incoming receipt/);
  await assert.rejects(f.asUser("select public.save_foundry_record('outsourced_billet',$1,null,null,$2)", [f.next(), record], i.owner), /incoming receipt/);
  await refused(save({ vendor_id: foreign }), /no longer available/);
  await refused(save({ weight_kg: 0 }), /weight is required/);
  await refused(save({ billet_count: 2.5 }), /whole number/);
});

test("only foundry staff of the company may save, and nobody writes the table directly", async () => {
  await as("production");
  assert.equal((await save({ notes: "Shift correction" })).success, true);
  await as("accounts");
  await refused(save({ notes: "x" }), /permission/);
  await assert.rejects(f.asUser("select public.save_foundry_record('outsourced_billet',$1,$2,$3,$4)", [f.next(), lot, await version(), { notes: "x" }], i.accounts), error => error.code === "42501");
  await assert.rejects(f.asUser("update public.outsourced_billet_batches set notes='x' where id=$1", [lot], i.owner), error => error.code === "42501");
});

test("committed billets and batches released from an incoming receipt stay fixed", async () => {
  await f.seed("update foundry_billets set status='consumed' where outsourced_batch_id=$1 and billet_number=1", [lot]);
  await refused(save({ weight_kg: 140 }), /committed billet/);
  assert.equal((await save({ notes: "Paper only" })).success, true);
  await f.seed("update outsourced_billet_batches set purchase_receipt_line_id=$2, receipt_lot_label='LOT-1', supplier_heat_number='HEAT-1' where id=$1", [lot, id(9)]);
  await refused(save({ notes: "Changed" }), /fixed after release/);
});
