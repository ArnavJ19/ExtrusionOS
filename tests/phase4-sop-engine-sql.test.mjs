import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { planLoadSchema, runViewSchema } from "../lib/workflow/guided-sop.ts";
import { coverageSchema } from "../lib/workflow/sop-coverage.ts";

const parses = (schema, value) => { const r = schema.safeParse(value); if (!r.success) assert.fail(JSON.stringify(r.error.issues)); return r.data; };

// Phase 4 §13 (migration 20261213800000) on the full migration chain: new evidence kinds (photo, document, signature,
// scan), instrument-backed measurements, mandatory waiting periods, conditional and parallel steps, the plan's
// qualification gate, and the §13.1 department coverage register. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const sop = (command, payload, actor) => f.call("guided_sop_command", command, payload, actor);
const versions = (command, payload, actor) => f.call("procedure_version_command", command, payload, actor);
const coverage = (command, payload = {}, actor = i.owner) => f.call("sop_coverage_command", command, payload, actor);
const OWNER = () => i.productionManager, BACKUP = () => i.quality, OPERATOR = () => i.production;

async function procedure(texts, { area = null } = {}) {
  const id = f.next();
  await f.seed(`insert into operating_procedures(id,company_id,title,purpose,scope_label,owner_id,owner_name,backup_id,backup_name,routine_kind,prompts,created_by,request_payload,department_area)
    values($1,$2,$6,'Prepare the press safely','Press 2',$3,'Owner',$4,'Backup','none','[]'::jsonb,$3,'{}'::jsonb,$5)`, [id, i.company, OWNER(), BACKUP(), area, `Press preparation ${id.slice(-6)}`]);
  const draft = await versions("draft.save", { procedure_id: id, version_id: f.next(), steps: texts.map(text => ({ text })), change_summary: "First issue", expected_hash: null }, OWNER());
  const submitted = await versions("draft.submit", { version_id: draft.id, expected_hash: draft.content_hash }, OWNER());
  const today = (await one("select private.ist_today()::text d")).d;
  const released = await versions("review.release", { version_id: draft.id, expected_hash: submitted.content_hash, effective_from: today, in_flight_policy: "keep_current" }, BACKUP());
  return { id, version: released.id ?? draft.id };
}

async function planned(steps, extra = {}) {
  const p = await procedure(steps.map((_, n) => `Step ${n + 1} of the press preparation`));
  const kind = `p4_${p.id.slice(-6)}`;
  await f.seed("insert into procedure_task_kinds(company_id,task_kind,procedure_id,set_by) values($1,$2,$3,$4)", [i.company, `type:${kind}`, p.id, OWNER()]);
  const plan = await sop("plan.save", { id: f.next(), version_id: p.version, steps, normal_role: null, elevated_role: "quality", ...extra }, OWNER());
  await sop("plan.release", { version_id: p.version, expected_revision: plan.revision }, BACKUP());
  const task = (await one("insert into tasks(company_id,task_type,title,status,assigned_to) values($1,$2,'Prepare press 2','open',$3) returning id", [i.company, kind, OPERATOR()])).id;
  return { ...p, task };
}
const start = task => sop("run.start", { task_id: task }, OPERATOR());
const record = (task, view, step_no, extra = {}, actor = OPERATOR()) =>
  sop("step.record", { task_id: task, expected_revision: view.run.revision, id: f.next(), step_no, note: "Done at press 2", ...extra }, actor);

test("plan validation: new kinds and modifiers are checked; invalid combinations are refused", async () => {
  const p = await procedure(["Check the die", "Measure container", "Sign"]);
  const save = steps => sop("plan.save", { id: f.next(), version_id: p.version, steps, normal_role: null, elevated_role: "quality" }, OWNER());
  const bad = [
    [{ step_no: 1, kind: "check", wait_minutes: 5 }, { step_no: 2, kind: "check" }, { step_no: 3, kind: "signature" }],
    [{ step_no: 1, kind: "scan", scan_of: "pallet" }, { step_no: 2, kind: "check" }, { step_no: 3, kind: "check" }],
    [{ step_no: 1, kind: "check" }, { step_no: 2, kind: "check", when: { step_no: 1, op: "gt", value: 4 } }, { step_no: 3, kind: "check" }],
    [{ step_no: 1, kind: "check", group: "a" }, { step_no: 2, kind: "check" }, { step_no: 3, kind: "check", group: "a" }],
    [{ step_no: 1, kind: "check", instrument: true }, { step_no: 2, kind: "check" }, { step_no: 3, kind: "check" }],
    [{ step_no: 1, kind: "photo", unit: "mm" }, { step_no: 2, kind: "check" }, { step_no: 3, kind: "check" }]
  ];
  for (const steps of bad) await assert.rejects(save(steps), /./, JSON.stringify(steps));
  const ok = await save([{ step_no: 1, kind: "measurement", min: 400, max: 480, unit: "C", instrument: true },
    { step_no: 2, kind: "check", when: { step_no: 1, op: "gt", value: 460 }, wait_minutes: 10 }, { step_no: 3, kind: "signature" }]);
  assert.equal(ok.status, "draft");
  await assert.rejects(sop("plan.save", { id: f.next(), version_id: p.version, steps: [{ step_no: 1, kind: "check" }, { step_no: 2, kind: "check" }, { step_no: 3, kind: "check" }],
    normal_role: null, elevated_role: "quality", required_competency_id: f.next(), expected_revision: ok.revision }, OWNER()), /active qualification/);
});

test("qualification: the performer must hold the plan's current competency at start", async () => {
  const comp = f.next();
  await f.seed("insert into competencies(id,company_id,code,name,is_active,created_by) values($1,$2,'PRESS-PREP','Press preparation',true,$3)", [comp, i.company, OWNER()]);
  const { task } = await planned([{ step_no: 1, kind: "check" }], { required_competency_id: comp });
  await assert.rejects(start(task), e => e.code === "42501" && /Press preparation.*no qualification/.test(e.message));
  await f.seed("insert into employee_competencies(company_id,employee_id,competency_id,level,granted_by,granted_by_name,expires_at) values($1,$2,$3,'independent',$4,'Owner',now()-interval '1 day')",
    [i.company, OPERATOR(), comp, OWNER()]);
  await assert.rejects(start(task), /expired/, "an expired qualification does not count");
  await f.seed("update employee_competencies set expires_at=now()+interval '300 days' where employee_id=$1", [OPERATOR()]);
  const view = await start(task);
  assert.equal(view.required_competency.code, "PRESS-PREP");
  assert.equal(parses(runViewSchema, view).required_competency.code, "PRESS-PREP");
});

test("signature, scan and instrument evidence are verified against records", async () => {
  const die = (await one("select die_number from dies where id=$1", [i.die])).die_number;
  const inst = f.next();
  await f.seed("insert into measuring_instruments(id,company_id,code,name,unit,range_min,range_max,status,registered_by) values($1,$2,'TC-07','Thermocouple 7','mm',0,600,'active',$3)", [inst, i.company, OWNER()]);
  const { task } = await planned([{ step_no: 1, kind: "scan", scan_of: "die" }, { step_no: 2, kind: "measurement", min: 400, max: 480, unit: "C", instrument: true }, { step_no: 3, kind: "signature" }]);
  let view = await start(task);
  await assert.rejects(record(task, view, 1, { code: "NO-SUCH-DIE" }), /does not match a die/);
  await assert.rejects(record(task, view, 1, { scan_id: f.next() }), /does not match a die/, "an unknown label id");
  view = await record(task, view, 1, { code: ` ${die.toLowerCase()} ` });
  assert.equal(view.steps[0].evidence.source_id, i.die);
  assert.equal(view.steps[0].evidence.evidence_ref, die);

  assert.deepEqual(view.steps[1].options, [], "an uncalibrated instrument is not offered");
  await assert.rejects(record(task, view, 2, { value: 450, instrument_id: inst }), /no passed, current calibration/);
  await f.seed("insert into instrument_checks(company_id,instrument_id,checked_on,valid_until,result,certificate_ref,note,recorded_by) values($1,$2,current_date-1,current_date+30,'pass','CAL-1','Calibrated against reference',$3)", [i.company, inst, OWNER()]);
  assert.deepEqual((await sop("run.load", { task_id: task }, OPERATOR())).steps[1].options.map(o => o.id), [inst], "only calibrated instruments are offered");
  await assert.rejects(record(task, view, 2, { value: 700, instrument_id: inst }), /measuring range/);
  view = await record(task, view, 2, { value: 450, instrument_id: inst });
  assert.equal(view.steps[1].evidence.source_type, "measuring_instrument");

  await assert.rejects(record(task, view, 3, { signature: "Someone Else" }), /Type your full name/);
  const name = (await one("select full_name from app_users where id=$1", [OPERATOR()])).full_name;
  view = await record(task, view, 3, { signature: `  ${name.toUpperCase()} ` });
  assert.equal(view.next_step, null);
});

test("photo and document evidence must be stored in this run's folder", async () => {
  const { task } = await planned([{ step_no: 1, kind: "photo" }, { step_no: 2, kind: "document" }]);
  let view = await start(task);
  const photo = `${i.company}/sop_step/${view.run.id}/${crypto.randomUUID()}.jpg`;
  await assert.rejects(record(task, view, 1, { evidence_path: photo }), /Take or upload the photo/, "not uploaded yet");
  await f.seed("insert into storage.objects(bucket_id,name) values('floor-media',$1)", [photo]);
  const elsewhere = `${i.company}/sop_step/${f.next()}/${crypto.randomUUID()}.jpg`;
  await f.seed("insert into storage.objects(bucket_id,name) values('floor-media',$1)", [elsewhere]);
  await assert.rejects(record(task, view, 1, { evidence_path: elsewhere }), /Take or upload the photo/, "another run's photo");
  view = await record(task, view, 1, { evidence_path: photo });
  assert.equal(view.steps[0].evidence.outcome, "done");
  const doc = `${i.company}/sop-evidence/${view.run.id}/${crypto.randomUUID()}.pdf`;
  await f.seed("insert into storage.objects(bucket_id,name) values('documents',$1)", [doc]);
  view = await record(task, view, 2, { evidence_path: doc });
  assert.equal(view.next_step, null);
});

test("waiting period, conditional branch and parallel group change what can be recorded", async () => {
  const { task } = await planned([
    { step_no: 1, kind: "measurement", min: 400, max: 500, unit: "C" },
    { step_no: 2, kind: "check", when: { step_no: 1, op: "gt", value: 470 } },
    { step_no: 3, kind: "check", group: "pre" }, { step_no: 4, kind: "check", group: "pre" },
    { step_no: 5, kind: "check", wait_minutes: 30 }
  ]);
  let view = await start(task);
  assert.deepEqual(view.allowed_steps, [1]);
  await assert.rejects(record(task, view, 3), /current step/);
  view = await record(task, view, 1, { value: 450 });
  assert.equal(view.steps[1].skipped, true, "450 is not above 470, so step 2 does not apply");
  assert.deepEqual(view.allowed_steps, [3, 4], "parallel prerequisites in any order");
  view = await record(task, view, 4);
  assert.deepEqual(view.allowed_steps, [3]);
  view = await record(task, view, 3);
  assert.deepEqual(view.allowed_steps, [5]);
  assert.ok(view.steps[4].available_at);
  await assert.rejects(record(task, view, 5), /mandatory waiting period/);
  parses(runViewSchema, view);
  await f.seed("update sop_step_events set recorded_at=recorded_at-interval '31 minutes' where run_id=$1", [view.run.id]);
  view = await sop("run.load", { task_id: task }, OPERATOR());
  view = await record(task, view, 5);
  assert.equal(view.next_step, null);

  // A reading above the threshold makes step 2 apply.
  const second = await planned([{ step_no: 1, kind: "measurement", min: 400, max: 500, unit: "C" }, { step_no: 2, kind: "check", when: { step_no: 1, op: "gt", value: 470 } }]);
  let v2 = await start(second.task);
  v2 = await record(second.task, v2, 1, { value: 490 });
  assert.equal(v2.steps[1].skipped, false); assert.equal(v2.next_step, 2);
});

test("coverage register lists all 36 areas; only the process owner, backup or admin sets the area", async () => {
  let c = await coverage("coverage.list");
  assert.equal(c.areas.length, 36);
  assert.ok(c.areas.every(a => a.status === "missing"));
  const p = await procedure(["Fit the die", "Preheat the container"]);
  await assert.rejects(coverage("area.set", { procedure_id: p.id, area: "press_preparation" }, i.sales), e => e.code === "42501");
  await assert.rejects(coverage("area.set", { procedure_id: p.id, area: "tea_making" }, OWNER()), /listed departments/);
  c = await coverage("area.set", { procedure_id: p.id, area: "press_preparation" }, OWNER());
  assert.equal(c.areas.find(a => a.code === "press_preparation").status, "instructions_only");
  const plan = await sop("plan.save", { id: f.next(), version_id: p.version, steps: [{ step_no: 1, kind: "check" }, { step_no: 2, kind: "check" }], normal_role: null, elevated_role: "quality" }, OWNER());
  await sop("plan.release", { version_id: p.version, expected_revision: plan.revision }, BACKUP());
  c = await coverage("coverage.list", {}, i.viewer);
  assert.equal(c.areas.find(a => a.code === "press_preparation").status, "covered");
  assert.equal(c.can_manage, false);
  parses(coverageSchema, c);
  const load = parses(planLoadSchema, await sop("plan.load", { version_id: p.version }, OWNER()));
  assert.equal(load.plan.status, "released");
  assert.ok((await one("select 1 x from audit_logs where action='operating_procedure.area_set' and entity_id=$1", [p.id])).x);
  assert.equal((await one("select has_function_privilege('anon','public.sop_coverage_command(text,jsonb)','execute') v")).v, false);
});
