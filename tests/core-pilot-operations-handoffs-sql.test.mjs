import assert from "node:assert/strict";
import test from "node:test";
import { createPressFixture, pIds as ids, istDay, nid } from "../scripts/lib/autopilot-batch2-fixture.mjs";

// Upstream press inventory and identities are synthetic opening fixtures.
// Once a scenario starts, staff commands run with production triggers and ACLs.
let f;
test.before(async () => { f = await createPressFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const call = async (sql, args = [], actor = ids.productionManager) => (await f.asUser(sql, args, actor))[0];
const command = (rpc, name, payload, actor = ids.productionManager) => f.call(rpc, name, payload, actor);
const hold = (name, payload, actor) => command("production_hold_command", name, payload, actor);
const handover = (name, payload, actor) => command("shift_handover_command", name, payload, actor);
const aps = (name, payload, actor) => command("aps_command", name, payload, actor);
const containment = (name, payload, actor = ids.quality) => command("quality_containment_command", name, payload, actor);
const ncr = (name, payload, actor = ids.quality) => command("ap_ncr", name, payload, actor);

async function seed(statement, args = []) {
  await f.db.exec("savepoint pilot_seed; set local session_replication_role = replica");
  try {
    await f.db.query(statement, args);
    await f.db.exec("set local session_replication_role = origin; release savepoint pilot_seed");
  } catch (error) {
    await f.db.exec("rollback to savepoint pilot_seed; release savepoint pilot_seed");
    throw error;
  }
}

const inHours = hours => new Date(Date.now() + hours * 3600000).toISOString();

test("core pilot scenario 4: press fault and hold, acknowledged handover, approved slot revision and resumed push", async () => {
  const slot = nid(8500);
  await seed("insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,status,locked_by,locked_at,shift) values($1,$2,$3,$4,now()-interval '2 hours',now()+interval '2 hours',228,'released',$5,now()-interval '2 hours','Synthetic shift')",
    [slot, ids.company, ids.jobA, ids.press, ids.productionManager]);
  await seed("insert into factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by) select $1,$2,n,'Synthetic shift','00:00','23:59',500,$3 from generate_series(1,7) n",
    [ids.company, ids.press, ids.owner]);
  const originalSlot = await f.one("select * from production_plan_slots where id=$1", [slot]);
  const revision = { slot_id: slot, kind: "move", planned_start_at: `${istDay(1)}T09:00:00+05:30`,
    planned_end_at: `${istDay(1)}T11:00:00+05:30`, reason: "Lost press time after recorded puller breakdown" };
  await assert.rejects(aps("request.create", revision, ids.production));
  await f.push(-120);
  const incident = { machine_id: ids.press, machine_type: "extrusion_press", issue: "Synthetic puller fault",
    root_cause: "", action_taken: "", cost: 0, vendor: "", bill_number: "", bill_path: null, spare_id: null, spare_quantity: 0 };
  const { id: breakdown } = await call("select public.save_maintenance_breakdown_category($1,$2,'mechanical') id", [nid(8501), incident]);
  const { hold_id: holdId } = await f.one("select hold_id from press_breakdown_jobs where breakdown_id=$1 and production_job_id=$2", [breakdown, ids.jobA]);
  assert.equal(Number((await f.one("select count(*) n from press_breakdown_jobs where breakdown_id=$1 and production_job_id=$2", [breakdown, ids.jobA])).n), 1);
  assert.equal((await f.one("select status from production_jobs where id=$1", [ids.jobA])).status, "on_hold");
  const resumePayload = { request_id: nid(8503), job_id: ids.jobA, hold_id: holdId, note: "Synthetic repair and schedule reviewed" };
  await assert.rejects(hold("holds.resume", resumePayload, ids.productionManager), /cannot resume/i);

  const window = { period_start: inHours(-1), period_end: inHours(0.25), shift_label: "Synthetic handover",
    request_id: nid(8504), note: "Job on hold pending puller repair and schedule approval" };
  await assert.rejects(handover("handover.submit", window, ids.production), { code: "42501" });
  const submitted = await handover("handover.submit", window, ids.productionManager);
  assert.equal((await handover("handover.submit", window, ids.productionManager)).id, submitted.id);
  const stored = await f.one("select summary from shift_handovers where id=$1", [submitted.id]);
  assert.ok(stored.summary.jobs.some(job => job.id === ids.jobA && job.hold_reason === "machine_breakdown"));
  assert.ok(stored.summary.downtime.some(row => row.id === breakdown && row.unresolved));
  await assert.rejects(handover("handover.acknowledge", { handover_id: submitted.id, note: "Own handover" }, ids.productionManager), /incoming supervisor/i);
  await handover("handover.acknowledge", { handover_id: submitted.id, note: "Received; repair to clear before restart" }, ids.factory);
  assert.equal((await f.one("select acknowledged_by from shift_handovers where id=$1", [submitted.id])).acknowledged_by, ids.factory);

  await call("select public.resolve_maintenance_breakdown($1)", [breakdown]);
  await call("select public.return_machine_to_service_atomic($1,$2)", [ids.press, "Synthetic puller safely returned to service"]);
  const unfrozen = await aps("forecast.load", { weeks: 1 }, ids.productionManager);
  assert.ok(unfrozen.frozen_slots.some(row => row.id === slot && row.held_released));
  await aps("policy.set", { frozen_horizon_hours: 24 }, ids.owner);
  await assert.rejects(aps("request.create", { ...revision, machine_id: ids.press2 }, ids.production), /original press/i);
  await assert.rejects(aps("request.create", revision, ids.foreign), /slot was not found/i);
  await assert.rejects(call("update production_plan_slots set planned_start_at=$2,planned_end_at=$3 where id=$1", [slot, revision.planned_start_at, revision.planned_end_at], ids.owner), /fresh independently approved|permission denied/i);
  const request = await aps("request.create", revision, ids.production);
  await assert.rejects(hold("holds.resume", resumePayload, ids.productionManager), /pending released-slot schedule request/i);
  await assert.rejects(aps("request.approve", { id: request.id, note: "Planner cannot approve" }, ids.production), { code: "42501" });
  const reviewed = await aps("request.approve", { id: request.id, note: "Verified repair and handover" }, ids.productionManager);
  assert.equal(reviewed.status, "approved");
  assert.ok(reviewed.released_move_applied_at);
  assert.equal(reviewed.proposed.hold_id, holdId);
  const revisedSlot = await f.one("select * from production_plan_slots where id=$1", [slot]);
  assert.equal(revisedSlot.status, "released");
  assert.equal(revisedSlot.locked_by, originalSlot.locked_by);
  assert.deepEqual(revisedSlot.locked_at, originalSlot.locked_at);
  assert.equal(revisedSlot.capacity_kg, originalSlot.capacity_kg);
  assert.equal(new Date(revisedSlot.planned_start_at).getTime(), new Date(revision.planned_start_at).getTime());
  await assert.rejects(aps("request.approve", { id: request.id, note: "Duplicate approval" }, ids.productionManager), /already approved/i);
  await hold("holds.resume", resumePayload, ids.productionManager);
  await hold("holds.resume", resumePayload, ids.productionManager);
  assert.equal((await f.one("select status from production_jobs where id=$1", [ids.jobA])).status, "in_progress");
  const push = { id: nid(8505), session_id: ids.session, job_id: ids.jobA, client_at: new Date().toISOString() };
  assert.equal((await f.press("push", push, ids.production)).state, "recorded");
  assert.equal((await f.press("push", push, ids.production)).state, "replayed");
  assert.equal(Number((await f.one("select count(*) n from production_push_events where production_job_id=$1 and kind='push'", [ids.jobA])).n), 2);
  assert.equal(Number((await f.one("select sum(billet_kg) kg from production_push_events where production_job_id=$1 and kind='push'", [ids.jobA])).kg), 120);
  assert.deepEqual((await f.one("select summary from shift_handovers where id=$1", [submitted.id])).summary, stored.summary);
});

async function prepareCompletedJob({ finishing = false } = {}) {
  const job = finishing ? nid(8510) : nid(8520);
  const order = finishing ? nid(8511) : nid(8521);
  const line = finishing ? nid(8512) : nid(8522);
  const kg = finishing ? 95 : 100;
  await seed("insert into orders(id,company_id,order_number,customer_id,order_date,expected_dispatch_date,priority,current_stage,manufacturing_weight_kg,requested_weight_kg,production_quantity_kg) values($1,$2,$3,$4,current_date,current_date+10,'normal','order_confirmed',1000,1000,1000)",
    [order, ids.company, finishing ? "SO-PILOT-FIN" : "SO-PILOT-QC", ids.customer2]);
  await seed("insert into order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg,section_weight_kg_per_m) values($1,$2,$3,$4,$5,'Synthetic section',20,6,$6,0.95)",
    [line, ids.company, order, ids.profile, ids.die, kg]);
  await seed("insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,machine_id,status,planned_date,planned_quantity_kg,actual_quantity_kg,completed_at,job_number,finishing_type) values($1,$2,$3,$4,$5,$6,'completed',current_date,$7,$7,now(),$8,$9)",
    [job, ids.company, order, line, ids.profile, ids.press, kg, finishing ? "PJ-PILOT-FIN" : "PJ-PILOT-QC", finishing ? "powder_coating" : "mill_finish"]);
  return { job, order, kg };
}

test("core pilot scenario 5: external custody, partial rejection, linked corrective retry and exact accepted stock", async () => {
  const a = await prepareCompletedJob({ finishing: true });
  const original = nid(8513), vendor = nid(8514);
  await seed("insert into vendors(id,company_id,vendor_name,vendor_type) values($1,$2,'Synthetic finishing vendor','powder_coating')", [vendor, ids.company]);
  await seed("insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,input_weight_kg,status) values($1,$2,$3,$4,'powder_coating',95,'planned')",
    [original, ids.company, a.order, a.job]);
  const transition = async (id, status, values = {}, actor = ids.production) => {
    const { version } = await f.one("select updated_at::text version from finishing_jobs where id=$1", [id]);
    return call("select public.record_finishing_transition($1,$2,$3,$4,$5,$6,$7,$8,$9) id",
      [id, version, status, values.vendor ?? null, values.sent ?? null, values.received ?? null,
        values.accepted ?? null, values.rejected ?? null, values.remarks ?? null], actor);
  };
  const custody = async id => (await call("select public.get_finishing_custody($1) data", [id], ids.inventory)).data;
  const quantities = data => [data.vendor_kg, data.accepted_kg, data.rejected_in_custody_kg].map(Number);
  const outward = { vendor, sent: istDay(-1) };
  await assert.rejects(transition(original, "sent_to_vendor", outward, ids.sales), { code: "42501" });
  await transition(original, "sent_to_vendor", outward);
  assert.deepEqual(quantities(await custody(original)), [95, 0, 0]);
  const receipt = { received: istDay(0), accepted: 40, rejected: 50, remarks: "40 kg passed; 50 kg for rework; 5 kg not yet returned" };
  await transition(original, "received", receipt);
  assert.deepEqual(quantities(await custody(original)), [5, 40, 50]);
  await transition(original, "received", receipt);
  await assert.rejects(transition(original, "received", { ...receipt, accepted: 41 }), /receipt already recorded/i);
  await transition(original, "rejected", receipt);
  const { id: retry } = await call("select public.retry_rejected_finishing_job_atomic($1,$2,$3) id",
    [original, istDay(0), "Corrective finishing of rejected measured portion"], ids.production);
  assert.equal(Number((await f.one("select input_weight_kg from finishing_jobs where id=$1 and retry_of_finishing_job_id=$2", [retry, original])).input_weight_kg), 50);
  await assert.rejects(call("select public.retry_rejected_finishing_job_atomic($1,$2,$3)", [original, istDay(0), "Duplicate retry"], ids.production), /already exists/i);
  assert.deepEqual(quantities(await custody(original)), [5, 40, 0]);
  await transition(retry, "in_process");
  await transition(retry, "completed", { received: istDay(0), accepted: 45, rejected: 5, remarks: "Corrective return measured" });
  assert.deepEqual(quantities(await custody(retry)), [0, 45, 5]);
  const acceptable = await f.asUser("select id, output_weight_kg from finishing_accepted_outputs where production_job_id=$1 order by output_weight_kg", [a.job], ids.productionManager);
  assert.deepEqual(acceptable.map(row => [row.id, Number(row.output_weight_kg)]), [[original, 40], [retry, 45]]);
  for (const [finishing, quantity] of [[original, 40], [retry, 45]]) {
    await call("select public.save_quality_inspection($1,null,null,$2)", [f.nextId(), {
      production_job_id: a.job, profile_id: ids.profile, finishing_job_id: finishing, quantity_checked_kg: quantity,
      status: "approved", surface_finish_ok: true, inspection_date: new Date().toISOString(),
    }], ids.quality);
  }
  const packaging = await f.db.query("select finishing_job_id, profile_weight_kg from packaging_jobs where production_job_id=$1 order by profile_weight_kg", [a.job]);
  assert.deepEqual(packaging.rows.map(row => [row.finishing_job_id, Number(row.profile_weight_kg)]), [[original, 40], [retry, 45]]);
  assert.equal(Number((await f.one("select sum(quantity_checked_kg) kg from quality_inspections where production_job_id=$1 and status='approved'", [a.job])).kg), 85);
  assert.equal(85 + 5 + 5, a.kg);
});

test("core pilot scenario 6: the NCR opened by containment follows independent reinspection and exact released sublots", async () => {
  const a = await prepareCompletedJob();
  const opened = await containment("open", { job_id: a.job, stage: "final", scope_kg: a.kg,
    defect: "Synthetic final inspection measurement below drawing minimum", defect_kind: "non_destructive" });
  const linked = await f.one("select status,production_job_id,order_id from quality_ncrs where id=$1", [opened.ncr_id]);
  assert.deepEqual(linked, { status: "open", production_job_id: a.job, order_id: a.order });
  await assert.rejects(ncr("close", { id: opened.ncr_id }), /cause and the corrective action/i);
  await assert.rejects(containment("result", { id: opened.id, reference: "PILOT-QC-A", result: "accepted", quantity_kg: 90, method: "Measured individually" }, ids.production), { code: "42501" });
  await containment("result", { id: opened.id, reference: "PILOT-QC-A", result: "accepted", quantity_kg: 90, method: "Measured individually" }, ids.owner);
  await containment("result", { id: opened.id, reference: "PILOT-QC-B", result: "rejected", quantity_kg: 10, method: "Measured individually" }, ids.owner);
  await assert.rejects(containment("result", { id: opened.id, reference: "PILOT-QC-B", result: "rejected", quantity_kg: 10, method: "Measured individually" }));
  const release = await containment("release", { id: opened.id, note: "Independent full measurement; 90 passed and 10 rejected" }, ids.owner);
  assert.deepEqual([release.status, Number(release.accepted_kg), Number(release.rejected_kg), Number(release.held_kg)], ["resolved", 90, 10, 0]);
  const lots = await f.db.query("select kind,status,quantity_kg from material_lots where containment_id=$1 and parent_lot_id is not null order by kind", [opened.id]);
  assert.deepEqual(lots.rows.map(row => [row.kind, row.status, Number(row.quantity_kg)]), [["accepted", "released", 90], ["rejected", "rejected", 10]]);
  await ncr("update", { id: opened.ncr_id, cause: "Synthetic setup variation", action: "Inspect each sublot; retain rejected material for disposition" });
  await assert.rejects(ncr("close", { id: opened.ncr_id }, ids.sales), { code: "42501" });
  assert.equal((await ncr("close", { id: opened.ncr_id }, ids.owner)).status, "closed");
  const result = await f.one("select n.status,n.closed_by,c.released_accepted_kg,c.released_rejected_kg from quality_ncrs n join quality_containments c on c.ncr_id=n.id where n.id=$1", [opened.ncr_id]);
  assert.deepEqual([result.status, result.closed_by, Number(result.released_accepted_kg), Number(result.released_rejected_kg)], ["closed", ids.owner, 90, 10]);
  await assert.rejects(containment("release", { id: opened.id, note: "Cannot issue the same lot again" }, ids.owner));
});
