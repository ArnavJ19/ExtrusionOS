import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture, istDay } from "../scripts/lib/fs-phase4-fixture.mjs";
import { loadPressSpecs } from "../lib/production/press-recommendation.ts";
import { approveRecipe, ids, istAt } from "../scripts/lib/fs-planning-fixture.mjs";

// The 1450 t press takes a 6 inch billet and the 750 t press a 5 inch one. The billet size follows the press.
let f, big, small;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => {
  await f.start();
  big = await f.press({ name: "1450 T Press" });
  small = await f.press({ name: "750 T Press" });
  await f.seed("update machines set billet_diameter_inch=6, press_capacity_ton=1450 where id=$1", [big]);
  await f.seed("update machines set billet_diameter_inch=5, press_capacity_ton=750 where id=$1", [small]);
  await f.shifts(big, 900);
  await f.shifts(small, 900);
  await f.seed("update aluminium_profiles set billet_diameter_required_inch=6 where id=$1", [ids.profile2]);
  await f.seed("update dies set billet_diameter_required_inch=null where id=$1", [ids.die]);
});
test.afterEach(async () => { await f.rollback(); });

const one = async (sql, values) => (await f.db.query(sql, values)).rows[0];
const suggest = (job, press) => f.ap("fs_press_planning", "schedule.suggest", { job_id: job, machine_id: press, day: istDay(1) }, ids.productionManager);
async function slot(job, press, from = "08:00", to = "12:00") {
  const id = f.next();
  await f.raw(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,capacity_kg,shift,status)
    values($1,$2,$3,$4,$5,$6,400,'A','scheduled')`, [id, ids.company, job, press, istAt(1, from), istAt(1, to)]);
  return id;
}
const need = order => one("select billet_diameter_inch::float d, billets_required n from order_billet_requirements where order_id=$1 and status<>'cancelled'", [order]);

test("a job can be scheduled on either press and its billet requirement follows the press", async () => {
  const work = await f.job({ kg: 400, plannedIn: 1, due: 4 });
  await f.raw("update orders set production_profile_id=$2, production_die_id=$3, production_quantity_kg=400 where id=$1", [work.order, ids.profile2, ids.die]);
  await f.raw("select public.rebuild_order_billet_requirements($1)", [work.order]);
  assert.equal((await need(work.order)).d, 6);
  const id = await slot(work.job, small);
  assert.equal((await need(work.order)).d, 5);
  await f.raw("update production_plan_slots set machine_id=$2 where id=$1", [id, big]);
  assert.equal((await need(work.order)).d, 6);
  await f.raw("update production_plan_slots set machine_id=$2 where id=$1", [id, small]);
  await f.raw("update production_plan_slots set status='cancelled' where id=$1", [id]);
  assert.equal((await need(work.order)).d, 6);
});

test("each press is checked against billets of its own size", async () => {
  await approveRecipe(f, big);
  await approveRecipe(f, small);
  await f.billets({ kg: 900, diameterMm: 127 });
  const work = await f.job({ kg: 400, plannedIn: 1, due: 4 });
  assert.equal((await suggest(work.job, small)).kg, 400);
  await assert.rejects(() => suggest(work.job, big), /Compatible billet stock is insufficient/);
  // The first job commits 500 kg of 5 inch billet, so a second one no longer fits the 900 kg in stock.
  await slot(work.job, small);
  const other = await f.job({ kg: 400, plannedIn: 1, due: 5 });
  await assert.rejects(() => suggest(other.job, small), /Compatible billet stock is insufficient/);
});

test("jobs of one order on both presses each use up billets of their own press's size", async () => {
  await approveRecipe(f, big);
  await approveRecipe(f, small);
  await f.billets({ kg: 900, diameterMm: 127 });
  await f.billets({ kg: 900, diameterMm: 152.4 });
  const first = await f.job({ kg: 400, plannedIn: 1, due: 4 }), second = await f.job({ kg: 400, plannedIn: 1, due: 4 });
  await f.seed("update production_jobs set order_id=$2, source_line_id=null where id=$1", [second.job, first.order]);
  await slot(first.job, small, "06:00", "10:00");
  await slot(second.job, big, "10:00", "14:00");
  const left = diameter => one("select private.fs_press_uncommitted_billet($1,'6063',$2,null)::float kg", [ids.company, diameter]);
  assert.deepEqual([(await left(5)).kg, (await left(6)).kg], [400, 400]);
  // Another 400 kg needs 500 kg of billet, which neither size has left.
  const other = await f.job({ kg: 400, plannedIn: 1, due: 5 });
  for (const press of [small, big]) await assert.rejects(() => suggest(other.job, press), /Compatible billet stock is insufficient/);
  const demand = (await f.db.query("select d.diameter::float from production_jobs j join private.fs4_mrp_demand($1) d on d.reference=j.job_number where j.id=any($2) order by 1", [ids.company, [first.job, second.job]])).rows;
  assert.deepEqual(demand.map(d => d.diameter), [5, 6]);
});

test("a die made for another billet size is refused with the reason", async () => {
  await f.seed("update dies set billet_diameter_required_inch=6 where id=$1", [ids.die]);
  const work = await f.job({ kg: 400, plannedIn: 1, due: 4 });
  await assert.rejects(() => slot(work.job, small), /takes 5 inch billets/);
  await slot(work.job, big);
});

test("the automatic plan places work on the smaller press when only that press has a shift", async () => {
  await f.seed("delete from factory_shift_capacities where machine_id<>$1", [small]);
  const work = await f.job({ kg: 400, plannedIn: 1, due: 1 });
  await one("select private.ap6_plan_build($1,$2::date,$3,null) id", [ids.company, istDay(1), ids.productionManager]);
  const line = await one("select machine_id from press_plan_draft_lines where production_job_id=$1", [work.job]);
  assert.equal(line?.machine_id, small);
});

test("a press with no size recorded behaves as before", async () => {
  await f.seed("update machines set billet_diameter_inch=null", []);
  const spec = await one("select * from private.fs_press_billet_spec($1,$2,$3,null,$4)", [ids.company, ids.profile2, ids.die, big]);
  assert.equal(Number(spec.diameter), 6);
  await assert.rejects(() => f.raw("update machines set billet_diameter_inch=60 where id=$1", [big]), /billet_diameter_inch_check/);
});

test("the recommendation reads every press with its size, and its recorded limits once they are entered", async () => {
  // The two reads run against the real database, so a fault in the database function shows here.
  const query = { select: () => query, eq: () => query, order: async () => ({ data: (await f.db.query("select id, machine_name, press_capacity_ton, billet_diameter_inch from machines where machine_type='extrusion_press' and is_active order by machine_name")).rows, error: null }) };
  const db = { from: () => query, rpc: async (name, args) => ({ data: await f.ap(name, args.p_command, args.p_payload, ids.productionManager), error: null }) };
  const before = await loadPressSpecs(db, ids.company);
  const spec = (list, id) => list.find(s => s.machine_id === id);
  assert.deepEqual([spec(before, big).billet_diameter_mm, spec(before, small).billet_diameter_mm], [152.4, 127]);
  assert.equal(spec(before, big).container_diameter_mm, null);
  await f.ap("ap_billet_length", "save_press", { machine_id: big, min_billet_mm: 300, max_billet_mm: 700, container_diameter_mm: 160, butt_mm: 25, runout_m: 32 }, ids.productionManager);
  const after = await loadPressSpecs(db, ids.company);
  assert.deepEqual([spec(after, big).container_diameter_mm, spec(after, big).runout_m, spec(after, small).container_diameter_mm], [160, 32, null]);
});
