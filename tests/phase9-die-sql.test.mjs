import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture, ids } from "../scripts/lib/fs-phase4-fixture.mjs";

// Phase 9 (migration 20261215300000): die engineering passport, fitness, failures, maintenance work orders, condition
// rules and reliability through public.die_engineering_command. Synthetic data only.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = async (command, payload, actor) => (await f.asUser("select public.die_engineering_command($1,$2::jsonb) r", [command, JSON.stringify(payload ?? {})], actor))[0].r;
const press = async (name) => {
  const id = f.nextId();
  await f.seed("insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,$3,'extrusion_press','active',true)", [id, ids.company, name]);
  return id;
};
const trial = async (die, result) => {
  const id = f.nextId();
  await f.seed("insert into die_trials(id,company_id,die_id,trial_date,trial_result) values($1,$2,$3,current_date,$4)", [id, ids.company, die, result]);
  return id;
};
const plannedJob = async (die, machine) => {
  const id = f.nextId(); const o = await f.order({ kg: 500 });
  await f.seed(`insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,die_id,machine_id,status,planned_date,planned_quantity_kg,job_number)
    values($1,$2,$3,$4,$5,$6,$7,'planned',current_date+2,500,$8)`, [id, ids.company, o.order, o.line, ids.profile2, die, machine, `JOB-P9-${id.slice(-4)}`]);
  return id;
};
const codes = (list) => list.map((r) => r.code);

test("P9 approvals: evidence must be a passed trial of the die, presses and alloys not approved block the run", async () => {
  const die = await f.die({ number: "D-P9-A" }); const a = await press("Press A"); const b = await press("Press B");
  const passed = await trial(die, "pass"); const failed = await trial(die, "fail");
  await assert.rejects(cmd("approval.add", { die_id: die, approval_kind: "press", machine_id: a, note: "Ran clean" }, ids.production), { code: "42501" });
  await assert.rejects(cmd("approval.add", { die_id: die, approval_kind: "press", machine_id: a, evidence_trial_id: failed, note: "Ran clean" }, ids.quality), { code: "23514" });
  const approval = await cmd("approval.add", { die_id: die, approval_kind: "press", machine_id: a, evidence_trial_id: passed, note: "Trial passed on press A" }, ids.quality);
  await assert.rejects(cmd("approval.add", { die_id: die, approval_kind: "press", machine_id: a, note: "Second copy" }, ids.quality), { code: "23505" });
  await cmd("approval.add", { die_id: die, approval_kind: "alloy", alloy: "6063", note: "Standard alloy" }, ids.productionManager);

  const onA = await cmd("fitness", { die_id: die, machine_id: a, alloy: "6063" }, ids.sales);
  assert.equal(onA.fit, true); assert.equal(onA.enforced, false);
  const onB = await cmd("fitness", { die_id: die, machine_id: b, alloy: "6082" }, ids.sales);
  assert.equal(onB.fit, false);
  assert.deepEqual(codes(onB.blocking).sort(), ["alloy_not_approved", "press_not_approved"]);
  assert.match(onB.blocking.find((r) => r.code === "press_not_approved").reason, /Press B/);

  await assert.rejects(cmd("approval.revoke", { id: approval.id, reason: "Bearing re-cut" }, ids.production), { code: "42501" });
  await cmd("approval.revoke", { id: approval.id, reason: "Bearing re-cut, needs a new trial" }, ids.quality);
  const after = await cmd("fitness", { die_id: die, machine_id: b }, ids.sales);
  assert.equal(after.fit, true);
  assert.ok(codes(after.advisories).includes("press_unrecorded"));
  const { rows: [audit] } = await f.db.query("select count(*)::int n from audit_logs where entity_id=$1 and action like 'die_engineering.approval%'", [die]);
  assert.equal(audit.n, 3);
});

test("P9 an open die failure blocks fitness and puts planned jobs and open quotes at risk until it is closed", async () => {
  const die = await f.die({ number: "D-P9-F" }); const a = await press("Press F");
  await f.completedRun({ die, kg: 1200 });
  await f.raw("select private.fs_refresh_die_health($1)", [die]).catch(() => null);
  const job = await plannedJob(die, a);
  const quote = await f.quote({ status: "sent" });
  await f.seed("update quote_items set die_id=$2 where quote_id=$1", [quote, die]);

  await assert.rejects(cmd("failure.record", { die_id: die, occurred_at: new Date().toISOString(), failure_mode: "crack", description: "Crack at the bridge" }, ids.viewer), { code: "42501" });
  await assert.rejects(cmd("failure.record", { die_id: die, occurred_at: new Date(Date.now() + 86400e3).toISOString(), failure_mode: "crack", description: "Crack at the bridge" }, ids.production), { code: "23514" });
  const failure = await cmd("failure.record", { die_id: die, occurred_at: new Date(Date.now() - 3600e3).toISOString(), failure_mode: "bridge_failure",
    machine_id: a, description: "Bridge cracked on the third billet" }, ids.production);
  assert.ok(failure.pushes_at_failure === null || Number(failure.pushes_at_failure) >= 0);

  const fit = await cmd("fitness", { die_id: die }, ids.viewer);
  assert.equal(fit.fit, false); assert.deepEqual(codes(fit.blocking), ["die_failure"]);
  const risks = await cmd("risks", {}, ids.salesManager);
  assert.ok(risks.jobs.some((j) => j.job_id === job && j.blocking.some((r) => r.code === "die_failure")));
  assert.ok(risks.quotes.some((q) => q.quote_id === quote));

  await assert.rejects(cmd("failure.close", { id: failure.id, outcome: "corrected", note: "Welded" }, ids.production), { code: "42501" });
  const closed = await cmd("failure.close", { id: failure.id, outcome: "corrected", note: "Bridge welded and polished", repair_cost: 18000 }, ids.productionManager);
  assert.equal(closed.repair_cost, undefined, "a non-cost role does not get the repair cost back");
  await assert.rejects(cmd("failure.close", { id: failure.id, outcome: "corrected", note: "Again" }, ids.quality), { code: "23514" });
  assert.equal((await cmd("fitness", { die_id: die }, ids.viewer)).fit, true);
  assert.equal((await cmd("risks", {}, ids.salesManager)).jobs.some((j) => j.job_id === job), false);
});

test("P9 passport: cost, amortization and correction cost only for owner, admin and accounts; other companies refused", async () => {
  const die = await f.die({ number: "D-P9-C", cost: 500000, lifeTons: 100 });
  await f.completedRun({ die, kg: 25000 });
  await f.seed("update dies set total_production_kg=25000 where id=$1", [die]);
  await f.seed("insert into die_corrections(company_id,die_id,correction_date,correction_reason,cost,result_status) values($1,$2,current_date-5,'bearing_issue',20000,'success')", [ids.company, die]);
  await trial(die, "pass");

  const owner = await cmd("passport", { die_id: die }, ids.accounts);
  assert.equal(owner.can_see_cost, true);
  assert.equal(Number(owner.cost.die_cost), 500000);
  assert.equal(Number(owner.cost.development_cost), 520000, "die cost plus corrections up to the first passed trial");
  assert.equal(owner.cost.amortization.status, "amortizing");
  assert.ok(Number(owner.cost.amortization.amortized_amount) > 0);
  assert.ok(Number(owner.cost.cost_per_tonne) > 0);
  assert.equal(owner.corrections.rows[0].cost, 20000);

  const floor = await cmd("passport", { die_id: die }, ids.production);
  assert.equal(floor.can_see_cost, false); assert.equal(floor.cost, null);
  assert.equal(floor.corrections.rows[0].cost, undefined);
  assert.equal(floor.identity.die_number, "D-P9-C");
  assert.ok(floor.connections.fitness);
  await assert.rejects(cmd("passport", { die_id: die }, ids.foreign), { code: "42501" });

  const customer = await f.die({ number: "D-P9-CO", cost: 90000, lifeTons: 50, ownership: "customer_owned" });
  assert.equal((await cmd("passport", { die_id: customer }, ids.owner)).cost.amortization.status, "not_applicable");
});

test("P9 dimensional observations compute tolerance and feed fitness advisories", async () => {
  const die = await f.die({ number: "D-P9-O" }); const other = await f.die({ number: "D-P9-O2" });
  const otherJob = await f.completedRun({ die: other, kg: 100 });
  await assert.rejects(cmd("observation.add", { die_id: die, production_job_id: otherJob, characteristic: "Wall A", nominal_mm: 1.2, lower_tolerance_mm: 0.1,
    upper_tolerance_mm: 0.1, observed_mm: 1.2 }, ids.quality), { code: "23514" });
  const ok = await cmd("observation.add", { die_id: die, characteristic: "Wall A", nominal_mm: 1.2, lower_tolerance_mm: 0.1, upper_tolerance_mm: 0.1, observed_mm: 1.25 }, ids.production);
  assert.equal(ok.within_tolerance, true);
  const bad = await cmd("observation.add", { die_id: die, characteristic: "Wall B", nominal_mm: 1.2, lower_tolerance_mm: 0.1, upper_tolerance_mm: 0.1, observed_mm: 1.35 }, ids.quality);
  assert.equal(bad.within_tolerance, false);
  const fit = await cmd("fitness", { die_id: die }, ids.quality);
  assert.equal(fit.fit, true); assert.ok(codes(fit.advisories).includes("dimensional"));
  const passport = await cmd("passport", { die_id: die }, ids.viewer);
  assert.equal(passport.observations.total, 2); assert.equal(passport.observations.out_of_tolerance, 1);
});

test("P9 work orders: source checks, numbering, technician-only progress, labour cost and cost visibility", async () => {
  const a = await press("Press W"); const b = await press("Press X");
  const breakdown = f.nextId();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_type,machine_id,machine_ref_id,breakdown_date,start_time,end_time,issue_description,status,failure_category)
    values($1,$2,'extrusion_press',$3::text,$3::uuid,current_date,now()-interval '5 hours',now()-interval '2 hours','Hydraulic leak','resolved','hydraulic')`, [breakdown, ids.company, a]);
  const part = f.nextId();
  await f.seed("insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,is_active,is_critical) values($1,$2,'SP-P9','Seal kit','nos',1,true,true)", [part, ids.company]);

  await assert.rejects(cmd("work_order.create", { asset_kind: "machine", machine_id: b, source_kind: "breakdown", source_id: breakdown, title: "Replace seal", priority: "high" }, ids.productionManager), { code: "23514" });
  await assert.rejects(cmd("work_order.create", { asset_kind: "machine", machine_id: a, source_kind: "breakdown", source_id: breakdown, title: "Replace seal", priority: "high" }, ids.production), { code: "42501" });
  const wo = await cmd("work_order.create", { asset_kind: "machine", machine_id: a, source_kind: "breakdown", source_id: breakdown, title: "Replace main cylinder seal", priority: "high" }, ids.productionManager);
  assert.match(wo.work_order_number, /^MWO-\d{5}$/);
  assert.equal(wo.source.detail, "Hydraulic leak");
  await assert.rejects(cmd("work_order.create", { asset_kind: "machine", machine_id: a, source_kind: "breakdown", source_id: breakdown, title: "Duplicate seal job", priority: "normal" }, ids.productionManager), { code: "23505" });
  const manual = await cmd("work_order.create", { asset_kind: "machine", machine_id: b, source_kind: "manual", title: "Check puller alignment", priority: "normal" }, ids.quality);
  assert.notEqual(manual.work_order_number, wo.work_order_number);

  await assert.rejects(cmd("work_order.start", { id: wo.id }, ids.productionManager), { code: "23514" }, "assign before start");
  await assert.rejects(cmd("work_order.assign", { id: wo.id, technician_id: ids.foreign }, ids.productionManager), { code: "42501" });
  await cmd("work_order.assign", { id: wo.id, technician_id: ids.production }, ids.productionManager);
  await assert.rejects(cmd("work_order.start", { id: wo.id }, ids.inventory), { code: "42501" }, "only the technician or managers");
  await assert.rejects(cmd("settings.labour_rate", { labour_rate_per_hour: 400, reason: "Fitter rate" }, ids.quality), { code: "42501" });
  await cmd("settings.labour_rate", { labour_rate_per_hour: 400, reason: "Fitter rate for 2026" }, ids.owner);
  await assert.rejects(cmd("work_order.complete", { id: wo.id, labour_hours: 3, note: "Seal replaced" }, ids.production), { code: "23514" });
  const started = await cmd("work_order.start", { id: wo.id }, ids.production);
  assert.equal(started.status, "in_progress"); assert.equal(started.is_technician, true);
  assert.equal(started.cost, null, "the technician does not see cost");
  const withPart = await cmd("work_order.part", { id: wo.id, spare_part_id: part, quantity_required: 3 }, ids.production);
  assert.equal(Number(withPart.parts[0].shortage), 2);
  const { rows: [stock] } = await f.db.query("select current_stock from maintenance_spare_parts where id=$1", [part]);
  assert.equal(Number(stock.current_stock), 1, "a requirement does not move stock");
  await cmd("work_order.complete", { id: wo.id, labour_hours: 3, external_cost: 1500, note: "Seal replaced and pressure tested" }, ids.production);

  const seen = await cmd("work_order.get", { id: wo.id }, ids.factory);
  assert.equal(seen.status, "done");
  assert.equal(Number(seen.cost.labour_cost), 1200); assert.equal(Number(seen.cost.total), 2700);
  assert.equal((await cmd("work_order.get", { id: wo.id }, ids.viewer)).cost, null);
  await assert.rejects(cmd("work_order.cancel", { id: wo.id, reason: "Too late" }, ids.productionManager), { code: "23514" });
  const list = await cmd("work_order.list", { state: "all" }, ids.viewer);
  assert.equal(list.total, 2); assert.equal(list.rows[0].priority, "high");
  assert.equal((await cmd("work_order.list", { state: "mine" }, ids.production)).total, 0, "done work leaves the technician's list");
  await assert.rejects(f.asUser("select count(*) from maintenance_work_orders", [], ids.owner), { code: "42501" });
});

test("core pilot scenario 12: breakdown work order issues real spare stock once and holds return to service until closed", async () => {
  const machine = await press("Pilot maintenance press");
  const part = f.nextId();
  await f.raw("insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,average_rate,is_active,is_critical) " +
    "values($1,$2,'SP-PILOT','Pilot seal','nos',4,100,true,true)", [part, ids.company]);
  const incident = { machine_id: machine, machine_type: "extrusion_press", issue: "Synthetic hydraulic fault", root_cause: "",
    action_taken: "", cost: 0, vendor: "", bill_number: "", bill_path: null, spare_id: null, spare_quantity: 0 };
  const [reported] = await f.asUser("select public.save_maintenance_breakdown_category($1,$2,'hydraulic') id",
    [f.nextId(), incident], ids.productionManager);
  assert.equal((await f.one("select status from machines where id=$1", [machine])).status, "breakdown");
  const work = await cmd("work_order.create", { asset_kind: "machine", machine_id: machine, source_kind: "breakdown",
    source_id: reported.id, title: "Replace synthetic test seal", priority: "high" }, ids.productionManager);
  await cmd("work_order.assign", { id: work.id, technician_id: ids.production }, ids.productionManager);
  await cmd("work_order.start", { id: work.id }, ids.production);
  const required = await cmd("work_order.part", { id: work.id, spare_part_id: part, quantity_required: 3 }, ids.production);
  assert.equal(Number(required.parts[0].current_stock), 4, "requirement is not a stock posting");
  const request = { id: work.id, request_id: f.nextId(), spare_part_id: part, quantity_used: 2, note: "Stores issued two test seals" };
  await assert.rejects(cmd("work_order.issue", request, ids.production), { code: "42501" });
  const issued = await cmd("work_order.issue", request, ids.inventory);
  assert.deepEqual([Number(issued.parts[0].quantity_issued), Number(issued.parts[0].current_stock)], [2, 2]);
  await cmd("work_order.issue", request, ids.inventory);
  await assert.rejects(cmd("work_order.part", { id: work.id, spare_part_id: part, quantity_required: 1 }, ids.production),
    /below the quantity already issued/);
  await assert.rejects(cmd("work_order.issue", { ...request, quantity_used: 3 }, ids.inventory), /different observations/);
  await assert.rejects(cmd("work_order.issue", { ...request, request_id: f.nextId(), quantity_used: 2 }, ids.inventory), /remaining recorded requirement/);
  assert.equal(Number((await f.one("select count(*) n from maintenance_spare_stock_events where usage_id=$1", [request.request_id])).n), 1);
  assert.equal(Number((await f.one("select sum(m.quantity) kg from stock_movements m join maintenance_spare_stock_events s " +
    "on s.id=m.source_spare_event_id where s.usage_id=$1", [request.request_id])).kg), -2);

  const signoff = () => f.asUser("select public.return_machine_to_service_atomic($1,$2) id", [machine, "Synthetic repair independently checked"], ids.productionManager);
  await assert.rejects(signoff(), /open breakdown/);
  await f.asUser("select public.resolve_maintenance_breakdown($1)", [reported.id], ids.productionManager);
  await assert.rejects(signoff(), /open breakdown work order/);
  await cmd("work_order.complete", { id: work.id, labour_hours: 1.5, note: "Synthetic repair and inspection completed" }, ids.production);
  await signoff();
  assert.equal((await f.one("select status from machines where id=$1", [machine])).status, "active");
  assert.equal(Number((await f.one("select count(*) n from machine_service_signoffs where machine_id=$1 and signed_by=$2", [machine, ids.productionManager])).n), 1);

  // Historical correction returns the actual issued quantity through the same ledger.
  await f.asUser("select public.reverse_maintenance_spare_usage($1,$2)", [request.request_id, "Synthetic stock correction reviewed"], ids.owner);
  await cmd("work_order.issue", request, ids.inventory);
  assert.equal(Number((await f.one("select current_stock from maintenance_spare_parts where id=$1", [part])).current_stock), 4);
  assert.equal(Number((await f.one("select count(*) n from maintenance_spare_stock_events where usage_id=$1", [request.request_id])).n), 2);
});

test("P9 condition rules need a second person, list breaches, raise work orders and retire the previous rule", async () => {
  const a = await press("Press R");
  for (let n = 0; n < 3; n += 1) {
    await f.seed(`insert into breakdown_logs(company_id,machine_type,machine_id,machine_ref_id,breakdown_date,start_time,end_time,issue_description,status,failure_category)
      values($1,'extrusion_press',$2::text,$2::uuid,current_date-$3::int,now()-make_interval(days=>$3::int)-interval '4 hours',now()-make_interval(days=>$3::int)-interval '1 hour','Pump trip','resolved','electrical')`, [ids.company, a, n * 10 + 1]);
  }
  const rule = await cmd("rule.propose", { metric: "machine_repeat_faults_90d", threshold: 3, rationale: "Three trips of one kind need a planned fix" }, ids.quality);
  assert.deepEqual((await cmd("conditions", {}, ids.viewer)).breaches, [], "a proposed rule does not apply");
  await assert.rejects(cmd("rule.approve", { id: rule.id, note: "Agreed" }, ids.quality), { code: "42501" });
  await cmd("rule.approve", { id: rule.id, note: "Agreed with maintenance" }, ids.productionManager);
  const [breach] = (await cmd("conditions", {}, ids.viewer)).breaches;
  assert.equal(breach.asset_id, a); assert.equal(Number(breach.observed), 3); assert.equal(breach.open_work_order, null);
  await assert.rejects(cmd("work_order.create", { asset_kind: "die", die_id: await f.die({}), source_kind: "condition", source_id: rule.id, title: "Wrong asset kind", priority: "high" }, ids.productionManager), { code: "23514" });
  const wo = await cmd("work_order.create", { asset_kind: "machine", machine_id: a, source_kind: "condition", source_id: rule.id, title: "Fix repeated pump trips", priority: "high" }, ids.productionManager);
  assert.equal((await cmd("conditions", {}, ids.viewer)).breaches[0].open_work_order.id, wo.id);

  const tighter = await cmd("rule.propose", { metric: "machine_repeat_faults_90d", threshold: 2, rationale: "Tighter after review of trips" }, ids.productionManager);
  await cmd("rule.approve", { id: tighter.id, note: "Tighter rule agreed" }, ids.quality);
  const rules = await cmd("rule.list", {}, ids.viewer);
  assert.equal(rules.find((r) => r.id === rule.id).status, "retired");
  assert.equal(rules.find((r) => r.id === tighter.id).status, "approved");
});

test("P9 reliability: MTBF and MTTR with evidence flags, cost by role, and nitriding recommendations need five services", async () => {
  const a = await press("Press M");
  for (let n = 0; n < 3; n += 1) {
    await f.seed(`insert into breakdown_logs(company_id,machine_type,machine_id,machine_ref_id,breakdown_date,start_time,end_time,downtime_minutes,issue_description,status,failure_category,cost,bill_number)
      values($1,'extrusion_press',$2::text,$2::uuid,current_date-$3::int,now()-make_interval(days=>$3::int)-interval '2 hours',now()-make_interval(days=>$3::int),120,'Trip','resolved','mechanical',1000,'BILL-P9')`, [ids.company, a, n * 5 + 1]);
  }
  const owner = await cmd("reliability", { days: 90 }, ids.owner);
  const m = owner.machines.find((x) => x.machine_id === a);
  assert.equal(m.incidents, 3); assert.equal(Number(m.mttr_hours), 2); assert.equal(m.confidence, "low");
  assert.equal(Number(m.mtbf_hours), Math.round(((90 * 24 - 6) / 3) * 10) / 10);
  assert.equal(Number(m.maintenance_cost), 3000);
  assert.ok(owner.recurring.machines.some((x) => x.machine_id === a && x.category === "mechanical"));
  assert.equal((await cmd("reliability", { days: 90 }, ids.production)).machines.find((x) => x.machine_id === a).maintenance_cost, null);
  await assert.rejects(cmd("reliability", {}, ids.sales), { code: "42501" });

  // Phase 20 fix (20261216600000): a breakdown with start and end but no minutes typed (the column defaults to 0)
  // counts its recorded time, not zero.
  const c = await press("Press Untyped");
  await f.seed(`insert into breakdown_logs(company_id,machine_type,machine_id,machine_ref_id,breakdown_date,start_time,end_time,issue_description,status,failure_category)
    values($1,'extrusion_press',$2::text,$2::uuid,current_date-2,now()-interval '2 days'-interval '3 hours',now()-interval '2 days','Seal leak','resolved','hydraulic')`, [ids.company, c]);
  const untyped = (await cmd("reliability", { days: 90 }, ids.owner)).machines.find((x) => x.machine_id === c);
  assert.equal(Number(untyped.downtime_hours), 3);
  assert.equal(Number(untyped.mtbf_hours), Math.round((90 * 24 - 3) * 10) / 10);

  const hollow = []; for (let n = 0; n < 5; n += 1) hollow.push(await f.die({ type: "porthole" }));
  const tons = [8, 9, 10, 11, 12];
  for (let n = 0; n < 5; n += 1) {
    await f.seed("insert into die_nitriding_history(company_id,die_id,nitriding_cycle_number,nitriding_date,tons_since_last_nitriding,status) values($1,$2,1,current_date-$3::int,$4,'completed')",
      [ids.company, hollow[n], n + 1, tons[n]]);
  }
  const solid = await f.die({ type: "flat" });
  await f.seed("insert into die_nitriding_history(company_id,die_id,nitriding_cycle_number,nitriding_date,tons_since_last_nitriding,status) values($1,$2,1,current_date,7,'completed')", [ids.company, solid]);
  const intervals = (await cmd("reliability", {}, ids.quality)).intervals;
  const porthole = intervals.find((x) => x.die_type === "porthole");
  assert.equal(porthole.observations, 5); assert.equal(porthole.confidence, "low");
  assert.equal(Number(porthole.recommended_warn_at_kg), 9000);
  const flat = intervals.find((x) => x.die_type === "flat");
  assert.equal(flat.recommended_warn_at_kg, null); assert.equal(flat.confidence, "insufficient");
});

test("P9 the command is the only path: tables closed, anon refused, unknown commands rejected", async () => {
  for (const table of ["die_engineering_approvals", "die_dimensional_observations", "die_failures", "maintenance_cost_settings", "maintenance_condition_rules",
    "maintenance_work_orders", "maintenance_work_order_parts"]) {
    const { rows } = await f.db.query(`select relrowsecurity rls, has_table_privilege('authenticated','public.${table}','select') auth,
      has_table_privilege('anon','public.${table}','select') anon from pg_class where oid='public.${table}'::regclass`);
    assert.deepEqual(rows[0], { rls: true, auth: false, anon: false }, table);
  }
  const { rows } = await f.db.query("select has_function_privilege('anon','public.die_engineering_command(text,jsonb)','execute') anon, has_function_privilege('authenticated','public.die_engineering_command(text,jsonb)','execute') auth");
  assert.deepEqual(rows[0], { anon: false, auth: true });
  await assert.rejects(cmd("die.retire", {}, ids.owner), { code: "22023" });
  await assert.rejects(cmd("passport", { die_id: await f.die({}) }, ids.dealer ?? ids.foreign), { code: "42501" });
});
