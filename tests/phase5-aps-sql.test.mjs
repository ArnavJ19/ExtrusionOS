import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Phase 5 §14–16 (migration 20261213900000) on the full migration chain: frozen schedule with manager-approved
// rescheduling, capacity forecast with bottleneck, and the die-failure, billet-shortage and delivery-date scenario kinds.
// Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const PRESS = "0fe50000-0000-4000-8000-000000000051", OVEN = "0fe50000-0000-4000-8000-000000000052";
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const aps = (command, payload = {}, actor = i.productionManager) => f.call("aps_command", command, payload, actor);
/** Runs a statement with production triggers on, as a signed-in employee. */
async function asEmployee(actor, sql, params = []) {
  await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
  try { return await f.raw(sql, params); } finally { await f.db.query("select set_config('request.jwt.claim.sub','',true)"); }
}

async function scheduledSlot(hoursAhead, kg = 600) {
  await f.seed("insert into machines(id,company_id,machine_name,machine_type,press_capacity_ton,status,is_active) values($1,$2,'Press 5 (1500 T)','extrusion_press',1500,'active',true),($3,$2,'Ageing oven 1','aging_oven',null,'active',true) on conflict do nothing", [PRESS, i.company, OVEN]);
  const job = await f.job({ kg, die: i.die, status: "planned" });
  await f.seed("update production_jobs set machine_id=$2, actual_quantity_kg=0 where id=$1", [job, PRESS]);
  const slot = f.next();
  await f.seed(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,status)
    values($1,$2,$3,$4,now()+make_interval(hours=>$5::int),now()+make_interval(hours=>$5::int + 3),$6,'scheduled')`, [slot, i.company, job, PRESS, hoursAhead, kg]);
  return { job, slot };
}

test("frozen horizon: unset by default; only owner/admin set it; planners need a request inside the fence", async () => {
  const { slot } = await scheduledSlot(5);
  const before = await aps("forecast.load", { weeks: 1 }, i.sales);
  assert.equal(before.frozen_horizon_hours, null, "no fence is invented");
  await asEmployee(i.production, "update production_plan_slots set status='draft' where id=$1", [slot]);
  await f.seed("update production_plan_slots set status='scheduled' where id=$1", [slot]);

  await assert.rejects(aps("policy.set", { frozen_horizon_hours: 24 }, i.productionManager), e => e.code === "42501");
  await assert.rejects(aps("policy.set", { frozen_horizon_hours: 1.5 }, i.owner), /whole hours/);
  const set = await aps("policy.set", { frozen_horizon_hours: 24 }, i.owner);
  assert.equal(set.frozen_horizon_hours, 24);
  assert.ok((await one("select 1 x from audit_logs where action='planning_policy.frozen_horizon_set'")).x);

  await assert.rejects(asEmployee(i.production, "update production_plan_slots set planned_start_at=planned_start_at+interval '1 hour', planned_end_at=planned_end_at+interval '1 hour' where id=$1", [slot]),
    /frozen schedule/);
  await assert.rejects(asEmployee(i.production, "update production_plan_slots set status='cancelled' where id=$1", [slot]), /frozen schedule/);
  // Releasing for execution is not a reschedule: whatever the release checks say, the frozen guard does not refuse it.
  await asEmployee(i.production, "update production_plan_slots set status='released' where id=$1", [slot]).catch(e => assert.doesNotMatch(e.message, /frozen schedule/));

  // Outside the fence nothing changes for planners.
  const far = await scheduledSlot(72);
  await asEmployee(i.production, "update production_plan_slots set status='draft' where id=$1", [far.slot]);
  await assert.rejects(asEmployee(i.production, "insert into production_plan_slots(company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,status) select company_id,production_job_id,machine_id,now()+interval '2 hours',now()+interval '3 hours',100,'scheduled' from production_plan_slots where id=$1", [far.slot]),
    /frozen schedule/, "adding work inside the fence needs a manager");
  // PR #25 review: a draft cannot be scheduled into the fence by a planner either (20261214200000).
  const near = await scheduledSlot(6);
  await f.seed("update production_plan_slots set status='draft' where id=$1", [near.slot]);
  await assert.rejects(asEmployee(i.production, "update production_plan_slots set status='scheduled' where id=$1", [near.slot]),
    /Only a manager can schedule new work there/, "scheduling a draft inside the fence needs a manager");
  await asEmployee(i.productionManager, "update production_plan_slots set status='scheduled' where id=$1", [near.slot])
    .catch(e => assert.doesNotMatch(e.message, /frozen schedule/));
});

test("a manager may change a frozen slot directly; it is recorded", async () => {
  const { slot } = await scheduledSlot(4);
  await aps("policy.set", { frozen_horizon_hours: 12 }, i.owner);
  await asEmployee(i.productionManager, "update production_plan_slots set status='cancelled' where id=$1", [slot]);
  const r = await one("select kind,status,requested_by,decided_by from schedule_change_requests where slot_id=$1", [slot]);
  assert.deepEqual([r.kind, r.status, r.decided_by], ["cancel", "applied_by_manager", i.productionManager]);
});

test("reschedule requests: a different manager decides; stale requests never apply", async () => {
  const { slot } = await scheduledSlot(3);
  await aps("policy.set", { frozen_horizon_hours: 48 }, i.owner);
  await assert.rejects(aps("request.create", { slot_id: slot, kind: "cancel", reason: "no" }, i.production), /reason/);
  const req = await aps("request.create", { slot_id: slot, kind: "cancel", reason: "Customer put the order on hold" }, i.production);
  assert.equal(req.status, "pending");
  await assert.rejects(aps("request.create", { slot_id: slot, kind: "cancel", reason: "Second request for the slot" }, i.production), /duplicate|unique/i);
  await assert.rejects(aps("request.approve", { id: req.id, note: "ok" }, i.production), e => e.code === "42501", "a planner cannot approve");
  await assert.rejects(aps("request.approve", { id: req.id }, i.productionManager), /decision note/);
  const done = await aps("request.approve", { id: req.id, note: "Hold confirmed with sales" }, i.productionManager);
  assert.equal(done.status, "approved");
  assert.equal((await one("select status from production_plan_slots where id=$1", [slot])).status, "cancelled");
  assert.ok((await one("select 1 x from audit_logs where action='schedule_change_request.approved' and entity_id=$1", [slot])).x);

  const second = await scheduledSlot(6);
  const mine = await aps("request.create", { slot_id: second.slot, kind: "cancel", reason: "Billet not received yet" }, i.productionManager);
  await assert.rejects(aps("request.approve", { id: mine.id, note: "self" }, i.productionManager), /different manager/);
  await f.seed("update production_plan_slots set capacity_kg=capacity_kg where id=$1", [second.slot]);
  await f.seed("update production_plan_slots set planned_end_at=planned_end_at+interval '30 minutes' where id=$1", [second.slot]);
  const stale = await aps("request.approve", { id: mine.id, note: "Approved" }, i.owner);
  assert.equal(stale.status, "stale");
  assert.equal((await one("select status from production_plan_slots where id=$1", [second.slot])).status, "scheduled");
  const list = await aps("requests.list", {}, i.sales);
  assert.equal(list.rows.length, 2);
  assert.equal((await one("select has_function_privilege('anon','public.aps_command(text,jsonb)','execute') v")).v, false);
});

test("capacity forecast: measured resources show utilisation and the bottleneck; unmeasured ones say so", async () => {
  await scheduledSlot(30, 900);
  for (let d = 1; d <= 7; d++) {
    await f.seed("insert into factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by) values($1,$2,$3,'A','06:00','14:00',1000,$4)", [i.company, PRESS, d, i.owner]);
  }
  const res = await aps("forecast.load", { weeks: 2 }, i.viewer);
  const press = res.rows.filter(r => r.machine_id === PRESS);
  const oven = res.rows.filter(r => r.machine_id === OVEN);
  assert.equal(press.length, 2);
  assert.ok(press.every(r => r.measured));
  assert.ok(oven.every(r => !r.measured && r.utilisation === null), "no recorded oven capacity is reported, not assumed");
  const loaded = press.find(r => Number(r.scheduled_kg) === 900);
  assert.ok(loaded, "the 900 kg slot falls in one of the two weeks");
  assert.ok(Number(loaded.capacity_kg) > 0 && Number(loaded.capacity_kg) <= 7000);
  assert.equal(loaded.bottleneck, true);
  await assert.rejects(aps("forecast.load", { weeks: 13 }, i.viewer), /1 to 12/);
});

test("scenarios: die failure and billet shortage delay matching jobs; a delivery-date change can make a job late", async () => {
  const { job } = await scheduledSlot(30, 500);
  for (let d = 1; d <= 7; d++) {
    await f.seed("insert into factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by) values($1,$2,$3,'A','06:00','14:00',1000,$4)", [i.company, PRESS, d, i.owner]);
  }
  await f.seed("update production_jobs set planned_date=private.ist_today() where id=$1", [job]);
  const snap = (await one("select private.scenario_snapshot($1, private.ist_today(), 7) s", [i.company])).s;
  const mine = snap.jobs.find(j => j.id === job);
  assert.equal(mine.die_id, i.die);
  assert.ok("alloy" in mine);
  const today = (await one("select private.ist_today()::text d")).d;
  const run = async changes => {
    await f.raw("select private.scenario_validate_changes($1,$2)", [snap, JSON.stringify(changes)]);
    return (await f.raw("select private.scenario_evaluate($1,$2) r", [snap, JSON.stringify(changes)])).rows[0].r;
  };
  const dieDown = await run([{ type: "die_failure", job_id: job, from_date: today, days: 3 }]);
  const delayed = dieDown.scenario.find(j => j.id === job), base = dieDown.baseline.find(j => j.id === job);
  assert.ok(delayed.finish_date > base.finish_date, "the job waits for the die");
  assert.ok(dieDown.summary.jobs_delayed >= 1);
  await assert.rejects(run([{ type: "die_failure", job_id: f.next(), from_date: today, days: 3 }]), /not in the horizon or has no die/);
  // PR #25 review: an outage that starts after the job could finish does not delay it (20261214200000).
  const later = (await one("select (private.ist_today()+3)::text d")).d;
  const dieLater = await run([{ type: "die_failure", job_id: job, from_date: later, days: 2 }]);
  assert.equal(dieLater.scenario.find(j => j.id === job).finish_date, base.finish_date, "work before the outage runs");
  assert.equal("blocked" in dieLater.scenario.find(j => j.id === job), false);
  if (mine.alloy) {
    const short = await run([{ type: "billet_shortage", alloy: mine.alloy, from_date: today, days: 2 }]);
    assert.ok(short.scenario.find(j => j.id === job).finish_date > base.finish_date);
  }
  const yesterday = (await one("select (private.ist_today()-1)::text d")).d;
  const due = await run([{ type: "due_date_change", job_id: job, due_date: yesterday }]);
  assert.equal(due.scenario.find(j => j.id === job).late, true);
  await assert.rejects(run([{ type: "due_date_change", job_id: job, due_date: "2026-02-30" }]), /invalid date/);
});
