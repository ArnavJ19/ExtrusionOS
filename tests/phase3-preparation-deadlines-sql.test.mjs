import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Phase 3 §10 (migration 20261213600000): preparation deadline = planned press start - preparation duration - risk
// buffer, for billets and the die, re-evaluated from the live schedule. Durations start unset and are never invented.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const PRESS = "0fe50000-0000-4000-8000-000000000031";
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const plan = (command, payload = {}, actor = i.productionManager) => f.call("preparation_planning", command, payload, actor);
const deadlines = async () => (await plan("deadlines.list", {}, i.sales)).rows;
const alerts = () => rows("select condition_key, severity, resolved_at from notifications where condition_key like 'prep-%' order by condition_key, created_at");

async function scheduledJob(hoursAhead) {
  await f.seed("insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,'Press 2 (1800 T)','extrusion_press','active',true) on conflict do nothing", [PRESS, i.company]);
  const job = await f.job({ kg: 600, die: i.die, status: "planned" });
  await f.seed("update production_jobs set required_billet_count=5, machine_id=$2 where id=$1", [job, PRESS]);
  await f.seed("update dies set die_status='active' where id=$1", [i.die]);
  await f.seed("delete from die_preheat_standards where company_id=$1", [i.company]);
  const slot = f.next();
  await f.seed(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,status)
    values($1,$2,$3,$4,now()+make_interval(hours=>$5::int),now()+make_interval(hours=>$5::int + 3),600,'scheduled')`, [slot, i.company, job, PRESS, hoursAhead]);
  return { job, slot };
}

test("unset lead times are reported, not invented; set lead times give deadlines, alerts and resolve on reschedule", async () => {
  const { job, slot } = await scheduledJob(10);
  let [row] = (await deadlines()).filter(r => r.production_job_id === job);
  assert.equal(row.billet.status, "lead_time_not_set"); assert.equal(row.billet.route, "cast_or_purchase"); assert.equal(row.billet.short, 5);
  assert.equal(row.die.status, "lead_time_not_set"); assert.equal(row.die.route, "preheat");
  assert.equal(row.overall, "lead_time_not_set");
  await f.raw("select private.preparation_alerts($1)", [i.company]);
  assert.equal((await alerts()).length, 0, "no alert without a basis");

  // Lead times set by the production manager; preheat soak (2 h) comes from the approved standard.
  await f.seed(`insert into die_preheat_standards(company_id,name,min_temperature_c,max_temperature_c,min_soak_minutes,max_hold_minutes,sop_reference,approved_by)
    values($1,'Synthetic preheat',420,460,120,240,'SYN-SOP',$2)`, [i.company, i.productionManager]);
  const result = await plan("lead_times.set", { risk_buffer_hours: 2, billet_allocation_hours: 1, billet_casting_hours: 6, billet_homogenization_hours: 4, billet_purchase_lead_days: 5 });
  assert.equal(result.can_edit, true);
  [row] = result.rows.filter(r => r.production_job_id === job);
  // Billets: cast (6 + 4 + 1 = 11 h) + 2 h buffer = 13 h before a start 10 h away: late.
  assert.equal(row.billet.route, "cast"); assert.equal(Number(row.billet.hours), 11); assert.equal(row.billet.status, "late");
  // Die: preheat 2 h + 2 h buffer: deadline 6 h from now, within 24 h.
  assert.equal(Number(row.die.hours), 2); assert.equal(row.die.status, "due_within_24h");
  assert.equal(row.overall, "late");
  const start = new Date(row.planned_start_at).getTime();
  assert.equal(start - new Date(row.billet.deadline).getTime(), 13 * 3600e3);
  assert.equal(start - new Date(row.die.deadline).getTime(), 4 * 3600e3);

  let raised = await alerts();
  assert.deepEqual(raised.map(a => [a.condition_key.split(":")[0], a.severity]).filter((v, n, all) => all.findIndex(x => x[0] === v[0]) === n),
    [["prep-billet", "critical"], ["prep-die", "warning"]]);
  const count = raised.length;
  await f.raw("select private.olo_run_all($1,'scheduled_check')", [i.company]);
  assert.equal((await alerts()).length, count, "a repeated run does not duplicate open alerts");

  // The audit trail records the change with its before values.
  const audit = await one("select metadata_json from audit_logs where action='preparation_lead_times.updated' order by created_at desc limit 1");
  assert.equal(audit.metadata_json.changes.billet_casting_hours, 6);

  // Rescheduled three days out: both on track, alerts resolve.
  await f.seed("update production_plan_slots set planned_start_at=now()+interval '72 hours', planned_end_at=now()+interval '75 hours' where id=$1", [slot]);
  [row] = (await deadlines()).filter(r => r.production_job_id === job);
  assert.equal(row.billet.status, "on_track"); assert.equal(row.die.status, "on_track"); assert.equal(row.overall, "on_track");
  await f.raw("select private.olo_run_all($1,'scheduled_check')", [i.company]);
  raised = await alerts();
  assert.ok(raised.length > 0 && raised.every(a => a.resolved_at), "alerts resolve once preparation is on time");
});

test("free compatible billets switch the route to allocation; a prepared die and a held job are not chased", async () => {
  const { job } = await scheduledJob(10);
  await plan("lead_times.set", { risk_buffer_hours: 1, billet_allocation_hours: 2 });
  for (let n = 0; n < 5; n++) {
    await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,source_type)
      values($1,$2,$3,$4,$5,7,177.8,800,'6063','T5',100,'cast','in_house')`, [f.next(), i.company, f.next(), `BL-P3-${n}`, n + 1]);
  }
  let [row] = (await deadlines()).filter(r => r.production_job_id === job);
  assert.equal(row.billet.route, "allocate_from_stock"); assert.equal(Number(row.billet.hours), 2); assert.equal(row.billet.status, "due_within_24h");

  await f.seed(`insert into die_preparations(id,company_id,production_job_id,die_id,machine_id,status,checked_at,prepared_at)
    values($1,$2,$3,$4,$5,'prepared',now(),now())`, [f.next(), i.company, job, i.die, PRESS]);
  [row] = (await deadlines()).filter(r => r.production_job_id === job);
  assert.equal(row.die.route, "ready"); assert.equal(row.die.status, "ready");

  await f.seed("update production_jobs set status='on_hold' where id=$1", [job]);
  [row] = (await deadlines()).filter(r => r.production_job_id === job);
  assert.equal(row.overall, "on_hold");
  await f.raw("select private.preparation_alerts($1)", [i.company]);
  assert.equal((await alerts()).filter(a => !a.resolved_at).length, 0);
});

test("only orchestration managers change lead times; values are validated; other companies see nothing", async () => {
  await assert.rejects(plan("lead_times.set", { risk_buffer_hours: 1 }, i.sales), e => e.code === "42501");
  await assert.rejects(plan("lead_times.set", { press_speed: 1 }), e => e.code === "22023");
  await assert.rejects(plan("lead_times.set", { risk_buffer_hours: "two" }), e => e.code === "22023");
  await assert.rejects(plan("lead_times.set", { risk_buffer_hours: -1 }), e => e.code === "23514");
  await plan("lead_times.set", { risk_buffer_hours: 3 });
  await plan("lead_times.set", { die_correction_hours: 8 });
  const saved = await one("select risk_buffer_hours, die_correction_hours from preparation_lead_times where company_id=$1", [i.company]);
  assert.equal(Number(saved.risk_buffer_hours), 3, "a partial update keeps other values"); assert.equal(Number(saved.die_correction_hours), 8);
  assert.equal((await one("select has_function_privilege('anon','public.preparation_planning(text,jsonb)','execute') v")).v, false);
  assert.ok(i.foreign, "fixture has a user of another company");
  assert.equal((await f.asUser("select count(*)::int n from preparation_lead_times", [], i.foreign))[0].n, 0, "another company sees no lead times");
});
