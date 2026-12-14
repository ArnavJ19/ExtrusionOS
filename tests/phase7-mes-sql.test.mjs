import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture } from "../scripts/lib/fs-phase4-fixture.mjs";
import { approveRecipe, ids, recipePayload, recipeSettings } from "../scripts/lib/fs-planning-fixture.mjs";
import { assessJobRecord, jobRecordSchema } from "../lib/production/job-record.ts";
import { analyseDeviations, deviationDataSchema } from "../lib/production/recipe-deviation.ts";
import { deviceListSchema } from "../lib/workflow/mes.ts";

// Phase 7 §21–23 (migration 20261214100000) on the full migration chain: the job execution record, recipe scope and
// approved limits with deviation data, and device kinds, simulated mode, health and rejection logging. Synthetic data only.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const mes = (command, payload = {}, actor = ids.productionManager) => f.ap("mes_command", command, payload, actor);
const press = (command, payload, actor = ids.productionManager) => f.ap("fs_press_planning", command, payload, actor);
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });

/** Runs SQL as a signed-in person with the API role, inside a savepoint. */
async function asPerson(sql, params, actor) {
  await f.db.exec("savepoint p7_person");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)", [actor]);
    await f.db.exec("set local role authenticated");
    const rows = (await f.db.query(sql, params)).rows;
    await f.db.exec("reset role");
    await f.db.exec("release savepoint p7_person");
    return rows[0] ? Object.values(rows[0])[0] : undefined;
  } catch (error) {
    await f.db.exec("rollback to savepoint p7_person; reset role; release savepoint p7_person");
    throw error;
  }
}
/** Runs SQL as the instrument API does: the anonymous role with the device token. */
async function asDevice(sql, params) {
  await f.db.exec("savepoint p7_device");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','anon',true)");
    await f.db.exec("set local role anon");
    const rows = (await f.db.query(sql, params)).rows;
    await f.db.exec("reset role");
    await f.db.exec("release savepoint p7_device");
    return rows[0] ? Object.values(rows[0])[0] : undefined;
  } catch (error) {
    await f.db.exec("rollback to savepoint p7_device; reset role; release savepoint p7_device");
    throw error;
  }
}

async function device(kind, { machine = null, calibration = "2099-01-01", code = `${kind}-${f.next().slice(-5)}` } = {}) {
  const made = await asPerson("select public.configure_foundry_instrument($1,$2,$3,$4,$5)", [code, `Synthetic ${kind}`, kind, machine, calibration], ids.owner);
  return { id: made.id, token: made.token, code };
}
const ingest = (d, packet, kind, subject, values, at = new Date().toISOString()) =>
  asDevice("select public.ingest_foundry_instrument_packet($1,$2,$3,$4,$5,$6,$7)", [d.id, d.token, packet, at, kind, subject, JSON.stringify(values)]);

test("recipe scope and limits: a draft takes them with a source; the setpoint must sit inside; approval freezes them", async () => {
  const machine = await f.press({ name: "Scope press" });
  const draft = (await press("recipe.draft", recipePayload(machine))).draft;
  const scope = { revision_id: draft.id, applies_alloy: "6063", applies_temper: "T5", applies_billet_diameter_mm: 177.8,
    quench_requirement: "Forced air to below 200 °C at the press exit" };
  await refused(mes("recipe.scope", { ...scope, limits: { ram_speed_mm_s: { min: 4, max: 6 } } }), /limits/i);
  await refused(mes("recipe.scope", { ...scope, limits: { ram_speed_mm_s: { min: 6, max: 8 } }, limits_source: "Die trial report DT-0912 rev B" }),
    /setpoint 5.2 is outside its own limits/);
  await refused(mes("recipe.scope", { ...scope, limits: { quench_type: { min: 1, max: 2 } }, limits_source: "Die trial report DT-0912 rev B" }),
    /not a numeric recipe setting/);
  await refused(mes("recipe.scope", scope, ids.production), /not permitted for your role/);
  await mes("recipe.scope", { ...scope, limits: { ram_speed_mm_s: { min: 4.5, max: 6 }, exit_temperature_c: { min: 500, max: 530 } },
    limits_source: "Die trial report DT-0912 rev B" });
  const row = await one("select limits, limits_source, applies_alloy, scope_set_by from press_recipe_revisions where id=$1", [draft.id]);
  assert.deepEqual(row.limits.ram_speed_mm_s, { min: 4.5, max: 6 });
  assert.equal(row.scope_set_by, ids.productionManager);
  assert.equal(Number((await one("select count(*) n from audit_logs where entity_id=$1 and action='press_recipe.scope_set'", [draft.id])).n), 1);

  await press("recipe.approve", { id: draft.id });
  await refused(mes("recipe.scope", scope), /Only a draft revision/);
  await refused(f.raw("update press_recipe_revisions set limits='{}' where id=$1", [draft.id]), /keeps its scope and limits/);
});

test("recipe deviations: runs carry actuals, recovery and rate; analysis keeps to recorded limits and needs evidence", async () => {
  const machine = await f.press({ name: "Deviation press" });
  const draft = (await press("recipe.draft", recipePayload(machine))).draft;
  await mes("recipe.scope", { revision_id: draft.id, limits: { ram_speed_mm_s: { min: 4.5, max: 6 } }, limits_source: "Die trial report DT-0912 rev B" });
  const revision = (await press("recipe.approve", { id: draft.id })).standard;
  const speeds = [5.0, 5.4, 5.8, 6.4, 6.6, 6.8];
  for (const [index, speed] of speeds.entries()) {
    const j = await f.job({ machine, kg: 500, status: "ready", plannedIn: 0 });
    await f.seed(`insert into press_recipe_runs(job_id,company_id,profile_id,machine_id,revision_id,started_at,actuals,recorded_at,recorded_by)
      values($1,$2,$3,$4,$5,now()-interval '3 hours',$6,now()-make_interval(mins=>$7::int),$8)`,
    [j.job, ids.company, ids.profile2, machine, revision.id, JSON.stringify({ ...recipeSettings, ram_speed_mm_s: speed }), index, ids.production]);
    await f.seed("update production_jobs set status='completed',completed_at=now()-interval '1 hour',input_billet_weight=600,actual_quantity_kg=$2 where id=$1",
      [j.job, speed > 6 ? 450 : 500]);
  }
  await refused(mes("recipe.deviations", { profile_id: ids.profile2, machine_id: machine }, ids.foreign), /this company|authorised/i);
  const data = await mes("recipe.deviations", { profile_id: ids.profile2, machine_id: machine }, ids.production);
  const parsed = deviationDataSchema.safeParse(data);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  assert.equal(parsed.data.runs.length, 6);
  assert.equal(parsed.data.runs.find((r) => r.recovery_percent === 75)?.kg_per_hour, 225);
  const analysis = analyseDeviations(parsed.data);
  const speed = analysis.settings.find((s) => s.key === "ram_speed_mm_s");
  assert.equal(speed.outside, 3);
  assert.equal(analysis.inside.mean_recovery, 83.33);
  assert.equal(analysis.outside.mean_recovery, 75);
  assert.ok(analysis.findings.some((x) => /worth about 8.33 points/.test(x)));
  // No limits on other settings: none of them is called out of limits.
  assert.equal(analysis.settings.find((s) => s.key === "exit_temperature_c").outside, 0);
});

test("job record: one call assembles order, billets, pushes, recipe, downtime, scrap, quality and handoffs; gaps are named", async () => {
  const machine = await f.press({ name: "Record press" });
  await approveRecipe(f, machine);
  const j = await f.job({ machine, kg: 480, status: "ready", plannedIn: 0 });
  const empty = jobRecordSchema.safeParse(await mes("job.record", { job_id: j.job }, ids.viewer));
  assert.ok(empty.success, JSON.stringify(empty.error?.issues));
  assert.equal(empty.data.job.id, j.job);
  assert.ok(empty.data.order && empty.data.machine);

  await f.seed("update production_jobs set status='completed',completed_at=now(),input_billet_weight=520,actual_quantity_kg=480,rejected_weight=10,actual_pieces=80,actual_meters=480 where id=$1", [j.job]);
  const stop = f.next();
  await f.seed(`insert into press_stops(id,company_id,machine_id,production_job_id,reason,starts_at,ends_at,opened_by)
    values($1,$2,$3,$4,'die_change',now()-interval '50 minutes',now()-interval '20 minutes',$5)`, [stop, ids.company, machine, j.job, ids.production]);
  const record = jobRecordSchema.parse(await mes("job.record", { job_id: j.job }, ids.production));
  assert.equal(record.downtime.minutes, 30);
  assert.equal(record.downtime.by_reason.die_change, 30);
  assert.equal(record.output.actual_kg, 480);
  const { gaps, unexplained_kg } = assessJobRecord(record);
  for (const element of ["Billets", "Pushes", "Scrap", "Quality", "Handoff", "Process conditions"]) {
    assert.ok(gaps.some((g) => g.element === element), `expected gap ${element}: ${JSON.stringify(gaps)}`);
  }
  assert.equal(unexplained_kg, 40);
  await refused(mes("job.record", { job_id: j.job }, ids.foreign), /this company|authorised/i);
});

test("devices: new kinds need calibration; simulated packets post no evidence; health counts accepted, duplicate and rejected", async () => {
  await refused(asPerson("select public.configure_foundry_instrument($1,$2,$3,$4,$5)", ["TT-NOCAL", "Tensile tester", "tensile_tester", null, null], ids.owner),
    /calibrat|check constraint/i);
  const job = (await f.job({ machine: await f.press({ name: "Device press" }), kg: 300, status: "in_progress", plannedIn: 0 })).job;
  const tester = await device("tensile_tester");
  await refused(ingest(tester, "tt-1", "production_job", job, { uts_mpa: 150, yield_mpa: 190, elongation_percent: 8 }), /Yield strength cannot exceed/);
  const at = new Date().toISOString();
  await ingest(tester, "tt-2", "production_job", job, { uts_mpa: 205, yield_mpa: 170, elongation_percent: 9 }, at);
  await ingest(tester, "tt-2", "production_job", job, { uts_mpa: 205, yield_mpa: 170, elongation_percent: 9 }, at);
  await asDevice("select public.record_instrument_rejection($1,$2,$3,$4)", [tester.id, tester.token, "tt-1", "Yield strength cannot exceed tensile strength"]);
  await refused(asDevice("select public.record_instrument_rejection($1,$2,$3,$4)", [tester.id, "0".repeat(64), "tt-9", "x"]), /Invalid instrument credential/);

  const scale = await device("packaging_scale");
  const packing = f.next();
  await f.seed(`insert into packaging_jobs(id,company_id,packaging_number,production_job_id,order_id,status) select $1,$2,'PK-P7-'||$3,$4,order_id,'scheduled' from production_jobs where id=$4`,
    [packing, ids.company, packing.slice(-5), job]);
  await refused(ingest(scale, "ps-0", "packaging_job", packing, { weight_kg: 412.5, stable: false }), /must be stable/);
  await f.raw("update private.foundry_edge_devices set mode='simulated',mode_reference='Bench simulator' where id=$1", [scale.id]);
  await ingest(scale, "ps-1", "packaging_job", packing, { weight_kg: 412.5, stable: true });
  assert.equal((await one("select simulated from foundry_instrument_events where instrument_id=$1 and packet_id='ps-1'", [scale.id])).simulated, true);

  await refused(mes("device.mode", { device_id: tester.id, mode: "commissioned", reference: "COMM-2026-014 signed" }, ids.production), /not permitted for your role/);
  await refused(mes("device.mode", { device_id: tester.id, mode: "commissioned", reference: "x" }, ids.owner), /commissioning record/);
  await mes("device.mode", { device_id: tester.id, mode: "commissioned", reference: "COMM-2026-014 signed" }, ids.owner);
  const list = deviceListSchema.parse(await mes("devices.list", {}, ids.quality));
  assert.equal(list.can_manage, false);
  const t = list.devices.find((d) => d.id === tester.id);
  assert.deepEqual([t.mode, t.accepted_count, t.duplicate_count, t.rejected_count], ["commissioned", 1, 1, 1]);
  assert.match(t.last_rejection, /tt-1: Yield strength/);
  assert.ok(t.seconds_since_accepted >= 0 && t.seconds_since_accepted < 3600, "connection age comes from the database clock");
  assert.equal(list.devices.find((d) => d.id === scale.id).mode, "simulated");
  assert.equal(Number(await asPerson("select count(*) from edge_device_health", [], ids.viewer)), 0, "viewers do not read device health");
  assert.ok(Number(await asPerson("select count(*) from edge_device_health", [], ids.quality)) >= 2);
});
