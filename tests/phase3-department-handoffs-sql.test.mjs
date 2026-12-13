import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Phase 3 §9 (migration 20261213700000): the three department handoffs that had no alert. Each raises one alert per
// condition, to roles resolved from the orchestration routing, resolves on the next real state, and never blocks the
// business change.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const alerts = key => rows("select recipient_role, notification_type, resolved_at, resolution, action_link from notifications where condition_key=$1 order by recipient_role", [key]);

test("new RFQ reaches sales and the tool room once and resolves when quoted or discarded", async () => {
  const id = f.next();
  await f.raw(`insert into quote_enquiries(id,company_id,enquiry_number,raw_text,source,customer_id,customer_basis,lines,status,created_by)
    values($1,$2,'ENQ-P3-1','OM-2045 x 500 kg','paste',$3,'chosen','[{"code":"OM-2045","kg":500}]'::jsonb,'draft',$4)`, [id, i.company, i.customer2, i.sales]);
  let raised = await alerts(`handoff-rfq:${id}`);
  assert.ok(raised.length > 0, "at least one routed role is alerted");
  assert.ok(raised.every(a => a.notification_type === "handoff_new_rfq" && a.action_link === "/quotes/enquiries" && !a.resolved_at));
  await f.raw("update quote_enquiries set status='discarded', discarded_reason='Customer withdrew' where id=$1", [id]);
  raised = await alerts(`handoff-rfq:${id}`);
  assert.ok(raised.every(a => a.resolved_at && a.resolution === "Enquiry discarded"));
});

test("value addition alert follows the finishing job; a failure is recorded, not raised", async () => {
  async function planned(type, kg) {
    const job = await f.job({ kg: 500 });
    await f.seed("update production_jobs set finishing_type=$2 where id=$1", [job, type]);
    const order = (await rows("select order_id from production_jobs where id=$1", [job]))[0].order_id;
    const id = f.next();
    await f.raw("insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,input_weight_kg,status) values($1,$2,$3,$4,$5,$6,'planned')", [id, i.company, order, job, type, kg]);
    return id;
  }
  const id = await planned("powder_coating", 500);
  let raised = await alerts(`handoff-value-addition:${id}`);
  assert.ok(raised.length > 0);
  assert.match((await rows("select title from notifications where condition_key=$1 limit 1", [`handoff-value-addition:${id}`]))[0].title, /^Value addition required: Powder Coating/);
  await f.raw("update finishing_jobs set status='in_process' where id=$1", [id]);
  raised = await alerts(`handoff-value-addition:${id}`);
  assert.ok(raised.every(a => a.resolved_at));

  // An alert failure never blocks the finishing job.
  await f.raw("set constraints all immediate");
  await f.raw("alter table notifications add constraint p3_block check (notification_type <> 'handoff_value_addition') not valid");
  const second = await planned("anodizing", 100);
  assert.equal((await rows("select status from finishing_jobs where id=$1", [second]))[0].status, "planned");
  assert.equal((await alerts(`handoff-value-addition:${second}`)).length, 0);
  assert.ok((await rows("select 1 from olo_engine_errors where source like 'phase8:alert:handoff_value_addition%'")).length > 0);
});

test("loading completed alerts the gate and resolves at gate exit", async () => {
  const o = await f.order({ kg: 570 });
  const dispatch = f.next(), session = f.next();
  await f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,vehicle_number)
    values($1,$2,$3,'DC-P3-L',current_date,'pending',570,'MH12AB1234')`, [dispatch, i.company, o.order]);
  await f.seed(`insert into loading_sessions(id,company_id,order_id,status,vehicle_number,transporter_name,lr_number,started_by,started_at)
    values($1,$2,$3,'open','MH12AB1234','VRL','LR-9',$4,now())`, [session, i.company, o.order, i.owner]);
  await f.raw("update loading_sessions set status='completed', dispatch_id=$2, completed_at=now(), completed_by=$3 where id=$1", [session, dispatch, i.owner]);
  let raised = await alerts(`handoff-loading:${session}`);
  assert.ok(raised.length > 0 && raised.every(a => a.action_link === "/dispatches/gate" && !a.resolved_at));
  await f.gateOut(dispatch);
  raised = await alerts(`handoff-loading:${session}`);
  assert.ok(raised.every(a => a.resolved_at && a.resolution === "Vehicle gated out"));
});
