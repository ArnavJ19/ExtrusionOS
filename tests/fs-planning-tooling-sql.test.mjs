import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture, istDay } from "../scripts/lib/fs-phase4-fixture.mjs";
import { approveRecipe, ids, istAt, ovenFixture, recipePayload, recipeSettings, setBilletSize } from "../scripts/lib/fs-planning-fixture.mjs";

let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const pressRpc = (command, payload, actor = ids.productionManager) => f.ap("fs_press_planning", command, payload, actor);
const ovenRpc = (command, payload, actor = ids.production) => f.ap("fs_die_oven", command, payload, actor);

async function saveSlot(job, press, proposal, id = f.next()) {
  await f.raw(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,shift,status)
    values($1,$2,$3,$4,$5,$6,$7,$8,'scheduled')`,
  [id, ids.company, job, press, proposal.starts_at, proposal.ends_at, proposal.kg, proposal.shift]);
  return id;
}

test("FS-26 uses measured duration, compatible stock and maintenance, then proposes a replacement when a press stops", async () => {
  const east = await f.press({ name: "Press East" });
  const west = await f.press({ name: "Press West" });
  await f.shifts(east, 900);
  await f.shifts(west, 900);
  await setBilletSize(f);
  await f.billets({ kg: 900 });
  await f.billets({ kg: 5000, alloy: "6061" });
  await approveRecipe(f, east);
  await approveRecipe(f, west);
  const job = await f.job({ machine: east, kg: 480, plannedIn: 1, due: 2 });
  const other = await f.job({ machine: west, kg: 480, plannedIn: 1, due: 5 });
  await f.seed(`insert into factory_maintenance_blocks(company_id,machine_id,starts_at,ends_at,reason,created_by)
    values($1,$2,$3,$4,'Inspect press seals',$5)`, [ids.company, east, istAt(1, "07:00"), istAt(1, "10:00"), ids.owner]);
  const candidate = await pressRpc("schedule.suggest", { job_id: job.job, machine_id: east, day: istDay(1) });
  assert.equal(candidate.minutes, 116);
  assert.equal(+new Date(candidate.starts_at), +new Date(istAt(1, "10:00")));
  await assert.rejects(() => saveSlot(job.job, east, { ...candidate, ends_at: istAt(1, "10:05") }), /shorter than the approved/);
  await saveSlot(job.job, east, candidate);
  await assert.rejects(() => pressRpc("schedule.suggest", { job_id: other.job, machine_id: west, day: istDay(1) }), /Compatible billet stock is insufficient/);
  await f.seed(`insert into breakdown_logs(company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status)
    values($1,$2::uuid::text,$2::uuid,'extrusion_press',private.ist_today(),now()-interval '1 hour','Hydraulic fault','open')`, [ids.company, east]);
  const { breakdowns } = await f.ap("fs_promise", "reflow", {}, ids.productionManager);
  const affected = breakdowns.flatMap(b => b.work).find(w => w.job_id === job.job);
  assert.equal(affected.alternative.machine_id, west);
  await assert.rejects(() => pressRpc("schedule.suggest", { job_id: job.job, machine_id: east, day: istDay(1) }), /No feasible shift/);
});

test("FS-26 promise stays blank for unverified resources and spans configured shifts when needed", async () => {
  const press = await f.press({ name: "Press North" });
  await f.shifts(press, 500);
  await setBilletSize(f);
  const payload = { profile_id: ids.profile2, quantity_kg: 1200, finishing_type: "mill_finish" };
  const { tomorrow } = (await f.db.query("select (private.ist_today()+1)::text tomorrow")).rows[0];
  const estimate = () => f.ap("fs_promise", "estimate", payload, ids.sales);
  assert.ok((await estimate()).constraints.some(x => x.kind === "recipe" && x.blocking));
  await approveRecipe(f, press);
  await f.billets({ kg: 5000, diameterMm: 152.4 });
  assert.ok((await estimate()).constraints.some(x => x.kind === "billet" && x.blocking));
  await f.billets({ kg: 2500 });
  const answer = await estimate();
  assert.equal(answer.machine_id, press);
  assert.ok(answer.production_by >= tomorrow, JSON.stringify(answer));
  assert.ok(answer.earliest_dispatch > answer.production_by);
  await f.seed(`insert into die_availability_windows(company_id,die_id,reason,starts_on,status,set_by)
    values($1,$2,'nitriding',private.ist_today(),'open',$3)`, [ids.company, ids.die, ids.productionManager]);
  assert.equal((await estimate()).earliest_dispatch, null);
});

test("FS-26 and FS-27 both exclude a measured billet lot once it goes on laboratory hold", async () => {
  const press = await f.press({ name: "Press with inspected supply" });
  await f.shifts(press, 1000);
  await setBilletSize(f);
  await approveRecipe(f, press);
  await f.legacyBilletStock({ kg: 3000 });
  await f.billets({ kg: 1000, diameterMm: 152.4 });
  const lot = await f.billets({ kg: 900, diameterMm: 178.2 });
  const job = await f.job({ machine: press, kg: 480, plannedIn: 1 });
  const suggest = () => pressRpc("schedule.suggest", { job_id: job.job, machine_id: press, day: istDay(1) });
  const compatibleSupply = async () => {
    const plan = await f.ap("fs_mrp", "plan", {}, ids.inventory);
    return Number(plan.billet.find(x => x.alloy === "6063" && Number(x.diameter_inch) === 7).free_kg);
  };
  const proposed = await suggest();
  assert.equal(await compatibleSupply(), 900, "the measured diameter is within tolerance");

  await f.holdBilletLot(lot);
  await assert.rejects(suggest, /Compatible billet stock is insufficient/);
  await assert.rejects(() => saveSlot(job.job, press, proposed), /Compatible billet stock is insufficient/);
  assert.equal(await compatibleSupply(), 0, "historical and incompatible stock cannot cover the shortage");
});

test("FS-53 approved revisions are captured at start and reviewed actuals stay with their job", async () => {
  const press = await f.press({ name: "Recipe press" });
  const draftPayload = recipePayload(press);
  await assert.rejects(() => pressRpc("recipe.draft", draftPayload, ids.production), /recipe standard/);
  await assert.rejects(() => pressRpc("recipe.get", { profile_id: ids.profile2, machine_id: press }, ids.foreign), /this company/);
  const first = await approveRecipe(f, press);
  const jobs = [];
  for (let index = 0; index < 3; index++) {
    const j = await f.job({ machine: press, kg: 480, status: "ready", plannedIn: 0 });
    await f.seed(`insert into production_plan_slots(company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,shift,status,locked_at)
      values($1,$2,$3,$4,$5,480,'A','released',now())`, [ids.company, j.job, press, istAt(index - 3, "08:00"), istAt(index - 3, "13:00")]);
    await f.raw("update production_jobs set status='in_progress' where id=$1", [j.job]);
    const current = await pressRpc("recipe.job", { job_id: j.job }, ids.production);
    assert.equal(current.started_recipe.id, first.id);
    await f.raw("update press_recipe_runs set started_at=now()-interval '2 hours' where job_id=$1", [j.job]);
    await f.seed("update production_jobs set status='completed',completed_at=now(),actual_quantity_kg=$2,input_billet_weight=600 where id=$1",
      [j.job, 480 + index * 20]);
    await pressRpc("recipe.actuals", { job_id: j.job, settings: { ...recipeSettings, ram_speed_mm_s: 5.3 + index * 0.1 } }, ids.production);
    jobs.push(j.job);
  }
  const read = await pressRpc("recipe.get", { profile_id: ids.profile2, machine_id: press });
  assert.equal(read.best_recovery.job_id, jobs[2]);
  assert.equal(read.best_speed.job_id, jobs[2]);
  assert.equal(read.suggested.job_id, jobs[2]);
  const newer = await approveRecipe(f, press, ids.profile2, { source_job_id: jobs[2] });
  const historical = await pressRpc("recipe.job", { job_id: jobs[0] }, ids.production);
  assert.equal(historical.standard.id, newer.id);
  assert.equal(historical.started_recipe.id, first.id);
  assert.equal(historical.job_actuals.job_id, jobs[0]);
});

test("FS-55 tooling uses accepted push events and tasks follow inspections, replacement and voids", async () => {
  const press = await f.press({ name: "Tool Room press" });
  const j = await f.job({ machine: press, kg: 480, status: "ready" });
  const installed = await pressRpc("tools.install", {
    machine_id: press, kind: "liner", code: "LINER-02", installed_at: istAt(-2, "08:00"),
    inspection_pushes: 1, replacement_pushes: 2, note: "New liner installed"
  });
  const read = async () => (await pressRpc("tools.list", { machine_id: press, history: true })).rows[0];
  assert.equal(Number((await read()).total), 0);
  const push = async (id, seq) => f.raw(`insert into production_push_events(id,company_id,production_job_id,machine_id,die_id,kind,source,seq,operator_id,event_at)
    values($1,$2,$3,$4,$5,'push','tap',$6,$7,clock_timestamp())`, [id, ids.company, j.job, press, ids.die, seq, ids.production]);
  await push(f.next(), 1);
  const inspection = await read();
  assert.equal(inspection.due, "inspect");
  await pressRpc("tools.inspect", { id: installed.id, note: "Bore within measurement limit" });
  assert.equal((await read()).due, null);
  const second = f.next();
  await push(second, 2);
  const replacement = await read();
  assert.equal(replacement.due, "replace");
  assert.notEqual(replacement.due_task_id, inspection.due_task_id);
  await f.raw(`insert into production_push_events(id,company_id,production_job_id,machine_id,die_id,kind,source,voids_event_id,operator_id,event_at,reason)
    values($1,$2,$3,$4,$5,'void','undo',$6,$7,clock_timestamp(),'Duplicate tap')`, [f.next(), ids.company, j.job, press, ids.die, second, ids.production]);
  assert.equal(Number((await read()).total), 1);
  assert.equal((await read()).due, null);
  await pressRpc("tools.remove", { id: installed.id, note: "Removed for scheduled changeover" });
  const retired = await read();
  assert.ok(retired.removed_at);
  assert.equal(retired.events.length, 3);
});

test("FS-56 scheduled load-by, scanned die identity, dwell and failed unloads are tracked in die history", async () => {
  const q = await ovenFixture(f);
  await assert.rejects(() => ovenRpc("limit", { standard_id: q.standard, max_oven_minutes: 35, reason: "Approved dwell" }), /production manager/);
  await ovenRpc("limit", { standard_id: q.standard, max_oven_minutes: 35, reason: "Approved synthetic die standard" }, ids.productionManager);
  let row = (await ovenRpc("queue", {})).rows.find(r => r.job_id === q.job);
  assert.equal(+new Date(row.load_by), +new Date(istAt(1, "09:40")));
  await assert.rejects(() => ovenRpc("load", { preparation_id: q.preparation, die_scan: "WRONG-DIE", oven: q.kiln }), /does not match/);
  await ovenRpc("load", { preparation_id: q.preparation, die_scan: q.die, oven: q.kiln });
  const failed = await ovenRpc("unload", { preparation_id: q.preparation, die_scan: ids.die, temperature_c: 400 });
  assert.equal(failed.status, "prepared");
  assert.equal(failed.passed, false);
  await ovenRpc("load", { preparation_id: q.preparation, die_scan: ids.die, oven: q.kiln });
  await f.seed("update die_preparations set preheat_started_at=now()-interval '45 minutes' where id=$1", [q.preparation]);
  row = (await ovenRpc("queue", {})).rows.find(r => r.job_id === q.job);
  assert.equal(row.max_oven_minutes, 35);
  assert.ok(row.in_oven);
  const unloaded = await ovenRpc("unload", { preparation_id: q.preparation, die_scan: q.die, temperature_c: 443 });
  assert.deepEqual([unloaded.status, unloaded.over_limit, unloaded.passed], ["ready", true, true]);
  const history = await ovenRpc("history", { die_id: ids.die });
  assert.deepEqual(history.map(x => [x.over_limit, x.passed]), [[true, true], [false, false]]);
  assert.equal(Number(history[0].dwell_minutes), 45);
});

test("FS-27 buying creates one requisition from an approved shortfall and closes its linked task when a PO is recorded", async () => {
  const press = await f.press({ name: "MRP press" });
  await setBilletSize(f);
  await approveRecipe(f, press);
  await f.job({ machine: press, kg: 400 });
  const plan = await f.ap("fs_mrp", "plan", { weeks: 8 }, ids.inventory);
  const line = plan.lines.find(x => x.kind === "billet" && x.action === "buy");
  assert.ok(line, JSON.stringify(plan));
  const approved = await f.ap("fs_mrp", "approve", { fingerprint: plan.fingerprint, weeks: 8 }, ids.owner);
  const payload = { plan_id: approved.id, line_key: line.line_key };
  const handoff = await f.ap("fs_mrp", "raise", payload, ids.inventory);
  assert.ok(handoff.requisition_id);
  assert.equal((await f.ap("fs_mrp", "raise", payload, ids.inventory)).task_id, handoff.task_id);
  await assert.rejects(() => f.ap("fs_mrp", "raise", payload, ids.foreign), /approved material plan line/);
  await assert.rejects(() => f.ap("fs_mrp","action",{ ...payload,action:"po_raised",reference:"PO-DOES-NOT-EXIST" },ids.inventory), /issued purchase order/);
  const receipt = await f.receiptLine({ kg:500 });
  await f.seed("update purchase_orders set po_number='PO-PLANNING-005' where id=$1", [receipt.po]);
  await f.ap("fs_mrp", "action", { ...payload, action: "po_raised", reference: "PO-PLANNING-005" }, ids.inventory);
  const result = (await f.db.query(`select r.status requisition,t.status task,r.reference from purchase_requisitions r
    join tasks t on t.id=r.task_id where r.id=$1`, [handoff.requisition_id])).rows[0];
  assert.deepEqual(result, { requisition: "ordered", task: "completed", reference: "PO-PLANNING-005" });
});

test("FS-68 a truck leaving early never counts as delivery, and the final confirmed split determines OTIF", async () => {
  const dates = (await f.db.query(`select (private.business_today()-5)::text first_promise,
    (private.ist_today()-10)::text range_start, private.ist_today()::text range_end,
    (private.ist_today()-3)::text delivered_on`)).rows[0];
  const j = await f.order({ kg: 450 });
  await f.promise(j.order, -5);
  await f.dispatchLine({ order: j.order, line: j.line, kg: 250, daysAgo: 8, deliveredDaysAgo: 6 });
  const pending = await f.dispatchLine({ order: j.order, line: j.line, kg: 200, daysAgo: 7 });
  const get = async () => (await f.ap("fs_otif", "lines", { from: dates.range_start, to: dates.range_end, outcome: "all" }, ids.owner)).rows.find(x => x.order_item_id === j.line);
  const incomplete = await get();
  assert.deepEqual([incomplete.outcome, Number(incomplete.dispatched_kg)], ["open_late", 250]);
  await f.promise(j.order, -1);
  await f.seed("update dispatches set delivery_status='delivered',proof_of_delivery_url='synthetic-pod.pdf',delivered_at=now()-interval '3 days' where id=$1", [pending]);
  const line = await get();
  assert.deepEqual([line.outcome,line.first_promised_date,line.complete_on,Number(line.dispatched_kg)], ["late",dates.first_promise,dates.delivered_on,450]);
});
