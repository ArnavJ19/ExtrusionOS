import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Phase 3 §12 (migration 20261213500000): correlation, causation and versioning on domain events, and reconciliation
// of events whose emit failed. The whole test runs in one database transaction, so a new "business transaction" is
// simulated by clearing the transaction-local correlation setting.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => {
  await f.start();
  await f.raw("delete from domain_events");
});
test.afterEach(async () => { await f.rollback(); });

const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const newTransaction = () => f.raw("select set_config('extrusionos.correlation_id','',true), set_config('extrusionos.causation_event_id','',true)");
const tick = async () => (await f.asService("select public.fs_comms_worker('tick','{}'::jsonb) data"))[0].data;

async function dispatchFor(order, number) {
  const id = f.next();
  await f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,vehicle_number,lr_number,transporter_name)
    values($1,$2,$3,$4,current_date,'pending',570,'MH12AB1234','LR-77','VRL')`, [id, i.company, order, number]);
  return id;
}

test("events of one business transaction share a correlation; a new transaction starts a new one; all are version 1", async () => {
  await newTransaction();
  const o = await f.order({ kg: 570 });
  const d = await dispatchFor(o.order, "DC-P3-1");
  await f.gateOut(d);
  const inv = f.next();
  await f.raw(`insert into invoices(id,company_id,customer_id,order_id,invoice_number,invoice_date,due_date,status,subtotal,grand_total,amount_paid,issued_at,place_of_supply_state_code)
    values($1,$2,$3,$4,'OMX/P3/1',current_date,current_date+30,'sent',10000,11800,0,now(),'27')`, [inv, i.company, i.customer2, o.order]);
  const first = await rows("select id, event_type, correlation_id, causation_id, event_version from domain_events order by occurred_at, id");
  assert.ok(first.length >= 2);
  assert.equal(new Set(first.map(e => e.correlation_id)).size, 1, "one business transaction, one correlation");
  assert.equal(first[0].correlation_id, first[0].id, "the first event roots the correlation");
  assert.ok(first.every(e => e.event_version === 1 && e.causation_id === null));

  await newTransaction();
  await f.raw("insert into payments(id,company_id,invoice_id,amount,payment_method,payment_type,payment_status,reference_number) values($1,$2,$3,5000,'bank_transfer','RECEIPT','PAID','UTR-P3')",
    [f.next(), i.company, inv]);
  const payment = await one("select id, correlation_id from domain_events where event_type='payment.received'");
  assert.equal(payment.correlation_id, payment.id);
  assert.notEqual(payment.correlation_id, first[0].correlation_id);
});

test("an event emitted while a subscriber handles another records it as cause and joins its correlation", async () => {
  // Test-only subscriber (rolled back with the test transaction): analytics emits a follow-up event.
  await f.raw(`create or replace function private.fs_sub_analytics(e public.domain_events) returns jsonb language plpgsql
    security definer set search_path = public, private as $$
    begin
      perform private.fs_emit(e.company_id, 'invoice.overdue', 'test', e.id, 'Caused', 'Caused by ' || e.event_type, '{}'::jsonb, 'p3-caused:' || e.id);
      return jsonb_build_object('state', 'done');
    end $$`);
  await newTransaction();
  const o = await f.order({ kg: 100 });
  const root = await one("select id, correlation_id from domain_events where event_type='order.confirmed' and entity_id=$1", [o.order]);
  await newTransaction();
  await f.raw("select private.fs_events_dispatch(200)");
  const caused = await one("select causation_id, correlation_id from domain_events where dedupe_key=$1", [`p3-caused:${root.id}`]);
  assert.equal(caused.causation_id, root.id);
  assert.equal(caused.correlation_id, root.correlation_id);
  assert.equal((await one("select current_setting('extrusionos.causation_event_id', true) v")).v, "", "the dispatcher clears its context");
});

test("a failed emit is reconciled once by the scheduled scan, with the same dedupe key; unsupported or no-longer-qualifying sources close safely", async () => {
  const o = await f.order({ kg: 570 });
  const d = await dispatchFor(o.order, "DC-P3-2");
  await f.raw("alter table domain_events add constraint p3_block check (event_type <> 'dispatch.gated_out')");
  await f.gateOut(d);
  assert.equal((await rows("select 1 from domain_events where event_type='dispatch.gated_out'")).length, 0);
  const error = await one("select id, reconciled_at from domain_event_emit_errors where source_id=$1", [d]);
  assert.ok(error && error.reconciled_at === null, "the failure is recorded and the gate-out still committed");
  assert.ok((await one("select actual_dispatched_at from dispatches where id=$1", [d])).actual_dispatched_at);

  // While the cause persists the error stays open and counts the attempt.
  await tick();
  const stillOpen = await one("select reconciled_at, reconcile_attempts from domain_event_emit_errors where id=$1", [error.id]);
  assert.equal(stillOpen.reconciled_at, null); assert.equal(stillOpen.reconcile_attempts, 1);

  await f.raw("alter table domain_events drop constraint p3_block");
  await tick();
  const events = await rows("select id, dedupe_key, payload from domain_events where event_type='dispatch.gated_out'");
  assert.equal(events.length, 1);
  assert.equal(events[0].dedupe_key, `dispatch.gated_out:${d}`);
  assert.equal(events[0].payload.reconciled, true);
  assert.equal(events[0].payload.vehicle, "MH12AB1234");
  const closed = await one("select reconciled_at, reconciled_event_id from domain_event_emit_errors where id=$1", [error.id]);
  assert.ok(closed.reconciled_at); assert.equal(closed.reconciled_event_id, events[0].id);
  assert.ok((await rows("select 1 from domain_event_deliveries where event_id=$1", [events[0].id])).length > 0, "subscribers get deliveries");

  await tick();
  assert.equal((await rows("select 1 from domain_events where event_type='dispatch.gated_out'")).length, 1, "no duplicate on later scans");

  // An order error whose order was cancelled closes without an event; a breakdown error is not reconciled here.
  const cancelled = await f.order({ kg: 50 });
  await f.seed("delete from domain_events where entity_id=$1", [cancelled.order]);
  await f.seed("update orders set current_stage='cancelled' where id=$1", [cancelled.order]);
  await f.seed("insert into domain_event_emit_errors(company_id,source_table,source_id,error) values($1,'orders',$2,'synthetic'),($1,'breakdown_logs',$3,'synthetic')",
    [i.company, cancelled.order, f.next()]);
  assert.equal((await one("select private.fs_events_reconcile($1) n", [i.company])).n, 0);
  assert.ok((await one("select reconciled_at from domain_event_emit_errors where source_id=$1", [cancelled.order])).reconciled_at);
  assert.equal((await rows("select 1 from domain_events where event_type='order.confirmed' and entity_id=$1", [cancelled.order])).length, 0);
  assert.equal((await one("select reconciled_at from domain_event_emit_errors where source_table='breakdown_logs'")).reconciled_at, null);
});
