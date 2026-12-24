import test from "node:test";
import assert from "node:assert/strict";
import { createDispatchFixture, dIds as i } from "../scripts/lib/autopilot-batch4-fixture.mjs";
import { gateOutDispatch, shipVerified } from "../scripts/lib/fs-dispatch-fixture.mjs";

// Order lifecycle orchestration Phase 8 (migration 20261127100000): the exception register for the thirty exception
// workflows of directive section 37, the alert-matrix rows of section 41 no module raised yet, and the acceptance
// scenarios of section 45 that earlier phases left without a test. Every exception type is raised from its own source
// records and closed only by its own resolution. Synthetic data only.
let f;
const q = async (sql, p = []) => (await f.db.query(sql, p)).rows;
const one = async (sql, p = []) => (await q(sql, p))[0];
const xc = (command, payload = {}, actor = i.owner) => f.call("exception_register_command", command, payload, actor);
const ev = async (codes = null) => (await one("select private.olo_evaluate_exceptions($1,$2) n", [i.company, codes])).n;
const ex = (code, source) => one("select * from olo_exceptions where company_id=$1 and code=$2 and source_id=$3 order by cycle desc limit 1", [i.company, code, source]);
const state = async (code, source) => (await ex(code, source))?.status;
const denied = e => e.code === "42501";
const roles = async condition => (await q("select distinct recipient_role r from notifications where condition_key=$1 order by 1", [condition])).map(x => x.r);
const P1 = "0e800000-0000-4000-8000-000000000001", FB = "0e800000-0000-4000-8000-000000000002", RECIPE = "0e800000-0000-4000-8000-000000000003",
  OVEN = "0e800000-0000-4000-8000-000000000004", ITEM = "0e800000-0000-4000-8000-000000000005";

test.before(async () => {
  f = await createDispatchFixture();
  await f.db.exec("begin");
  await f.seed(`insert into machines(id,company_id,machine_name,machine_type,status,is_active,press_capacity_ton) values
    ($1,$3,'Press A (1500 T)','extrusion_press','active',true,1500),($2,$3,'Ageing oven 1','aging_oven','active',true,null)`, [P1, OVEN, i.company]);
  await f.seed("update aluminium_profiles set billet_diameter_required_inch=7, drawing_approval_status='approved' where id=$1", [i.profile2]);
  await f.seed(`insert into foundry_batches(id,company_id,batch_number,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,batch_sequence,furnace_number,status,production_date,billet_diameter_inch,billet_weight_density_kg)
    values($1,$2,'FB-P8','6061','T5',800,178,40,1,'F-1','issued',private.business_today(),7,60)`, [FB, i.company]);
  await f.seed(`insert into treatment_recipes(id,company_id,recipe_code,revision,name,process,alloys,target_temper,temp_min_c,temp_max_c,soak_min_minutes,soak_max_minutes,min_readings,status,created_by,approved_by,approved_at)
    values($1,$2,'t5_6063_p8',1,'6063 T5 artificial ageing','artificial_ageing','{6063}','T5',180,200,240,300,2,'approved',$3,$4,now())`, [RECIPE, i.company, i.productionManager, i.quality]);
  await f.seed("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit) values($1,$2,'HW-01','Window handle set','hardware','piece')", [ITEM, i.company]);
  await f.db.exec("commit");
});
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
// The engine logs its own failures instead of blocking the business change, so each scenario also proves it logged none.
test.afterEach(async () => {
  let errors = [];
  try { errors = await q("select source, message from olo_engine_errors"); } catch { /* the scenario failed mid-statement; its own error is reported */ }
  await f.rollback();
  assert.deepEqual(errors, [], "the orchestration engine logged no errors");
});

/** A planned job of `kg` for a new order, optionally with a press slot `[startHours, endHours]` from now. */
async function plannedJob({ kg = 800, slot = null, status = "planned", die = i.die, order } = {}) {
  const o = order ?? await f.order({ kg });
  const job = f.next();
  await f.seed(`insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,die_id,machine_id,status,planned_date,planned_quantity_kg,job_number)
    values($1,$2,$3,$4,$5,$6,$7,$8,private.business_today(),$9,$10)`, [job, i.company, o.order, o.line, i.profile2, die, P1, status, kg, `JOB-P8-${job.slice(-4)}`]);
  let slotId = null;
  if (slot) {
    slotId = f.next();
    await f.seed(`insert into production_plan_slots(id,company_id,production_job_id,machine_id,planned_start_at,planned_end_at,sequence_number,status)
      values($1,$2,$3,$4,now()+make_interval(hours=>$5),now()+make_interval(hours=>$6),1,'scheduled')`, [slotId, i.company, job, P1, slot[0], slot[1]]);
  }
  return { ...o, job, slot: slotId };
}
async function packed({ tags = [], kg = 570 } = {}) {
  const o = await f.order({ kg });
  const job = await f.readyJob({ order: o.order, line: o.line, kg, approvedKg: kg, packagedKg: kg });
  for (const tag of tags) await f.bundle({ order: o.order, job, tag });
  return { ...o, job };
}
async function ship(order, tags, vehicle = "MH12AB1234", gate = {}) {
  const s = await f.call("ap_dispatch", "start", { order_id: order, vehicle_number: vehicle, transporter_id: i.transporter }, i.dispatchUser);
  for (const tag of tags) await f.call("ap_dispatch", "scan", { session_id: s.id, tag }, i.dispatchUser);
  const d = await shipVerified(f, s.id, tags, { plate: vehicle });
  await f.call("ap_dispatch", "complete", { id: s.id, dispatch_id: d }, i.dispatchUser);
  await gateOutDispatch(f, d, vehicle, gate);
  return d;
}
async function deliver(d) {
  const pod = `${i.company}/dispatches/${d}/proof-of-delivery/pod.jpg`;
  await f.seed("insert into technical_documents(company_id,document_type,linked_entity_type,linked_entity_id,file_name,file_url,storage_bucket,storage_path,approval_status,uploaded_by) values($1,'proof_of_delivery','dispatch',$2,'pod.jpg',$3,'documents',$3,'approved',$4)", [i.company, d, pod, i.owner]);
  await f.db.query("update dispatches set delivery_status='delivered', delivered_at=now(), proof_of_delivery_url=$2 where id=$1", [d, pod]);
}
const lines = d => q("select id, bundle_number from packing_list_items where dispatch_id=$1 order by bundle_number", [d]);

test("catalogue: thirty exception workflows in the directive's order, each with owner, severity, affected records, action plan, due time, approval, resolution and escalation", async () => {
  const c = await xc("catalogue", {}, i.viewer);
  assert.deepEqual(c.types.map(t => t.code), ["po_mismatch", "advance_payment_delay", "credit_hold", "billet_shortage", "incorrect_billet_alloy", "billet_qa_rejection",
    "external_billet_supplier_delay", "queue_reprioritization", "die_not_available", "die_maintenance_required", "custom_die_trial_failure", "press_breakdown", "production_delay",
    "first_qc_failure", "partial_qc_acceptance", "ageing_cycle_deviation", "final_qc_failure", "rework_reinspection", "remelt_approval", "packaging_shortage", "inventory_discrepancy",
    "dispatch_documentation_issue", "transport_delay", "transit_damage", "partial_customer_delivery", "customer_material_rejection", "customer_cancellation",
    "drawing_quantity_revision", "overdue_customer_payment", "order_short_closure"]);
  for (const t of c.types) {
    for (const k of ["title", "owner_department", "severity", "action_plan", "approval", "escalation", "resolution", "detection"]) assert.ok(String(t[k] ?? "").length > 3, `${t.code} has ${k}`);
    assert.ok(t.due_hours > 0, `${t.code} has a due time`);
  }
  // Every type is detected by a classifier (a scan for that code alone runs without error on an empty factory).
  for (const t of c.types) assert.ok(Array.isArray(await q("select * from private.olo_exception_scan($1,$2)", [i.company, [t.code]])));
  await assert.rejects(() => xc("catalogue", {}, i.dealer), denied);
  await assert.rejects(() => f.asUser("update olo_exception_types set severity='low' where code='press_breakdown'", [], i.owner), denied);
});

test("register: a press breakdown opens one record with jobs and kilograms named; reruns never duplicate; advancing other statuses does not close it; the breakdown's resolution does", async () => {
  const a = await plannedJob({ kg: 800 });
  const b = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status)
    values($1,$2,$3::text,$3::uuid,'extrusion_press',private.business_today(),now()-interval '30 minutes','Main cylinder seal leaking, ram cannot hold pressure','open')`, [b, i.company, P1]);
  assert.equal(await ev(), 1);
  let e = await ex("press_breakdown", b);
  assert.deepEqual([e.status, e.owner_department, e.severity, e.affected_count, Number(e.affected_kg), e.affected_unit, e.approval_status, e.cycle],
    ["open", "production", "critical", 1, 800, "job(s) on the machine", "pending", 1]);
  assert.match(e.exception_number, /^EX-\d{4}-0001$/);
  assert.match(e.summary, /Press A \(1500 T\) broke down .*: Main cylinder seal leaking/);
  assert.match(e.action_plan, /Repair the press line/);
  assert.equal(e.approval, "Production manager closes the breakdown");
  const hours = (new Date(e.due_at) - new Date(e.opened_at)) / 3600000;
  assert.ok(Math.abs(hours - 8) < 0.01, "due in the catalogue's 8 hours");
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["factory_manager", "production", "production_manager"], "production, planning and factory management are told");
  assert.equal(await ev(), 0, "a rerun changes nothing");
  assert.equal((await one("select count(*)::int n from olo_exceptions where source_id=$1", [b])).n, 1);
  assert.equal((await one("select count(*)::int n from notifications where condition_key=$1", [`olo-ex:${e.id}`])).n, 3, "no second alert");
  // Somebody marks the press active and moves the order on by hand: the breakdown is still open, so is the exception.
  await f.seed("update machines set status='active' where id=$1", [P1]);
  await f.seed("update orders set current_stage='billet_ready' where id=$1", [a.order]);
  await ev();
  assert.equal(await state("press_breakdown", b), "open", "an exception never disappears because another status was advanced");
  await f.seed("update breakdown_logs set status='resolved', end_time=now(), resolved_at=now(), root_cause='Worn main seal', action_taken='Seal kit replaced, pressure tested' where id=$1", [b]);
  assert.equal(await ev(), 1);
  e = await ex("press_breakdown", b);
  assert.deepEqual([e.status, e.approval_status], ["resolved", "approved"]);
  assert.equal(e.resolution, "Resolved: cause Worn main seal; action Seal kit replaced, pressure tested");
  assert.deepEqual((await q("select resolved_at is not null r from notifications where condition_key=$1", [`olo-ex:${e.id}`])).map(x => x.r), [true, true, true], "its alerts resolve");
  const g = await xc("get", { id: e.id }, i.viewer);
  assert.deepEqual(g.events.map(x => x.action).reverse(), ["opened", "resolved"]);
  assert.deepEqual([g.events[0].actor_name, g.source_link], ["Order lifecycle engine", "/maintenance"], "engine transitions are attributed to the engine");
  // The same breakdown re-opening is a new occurrence; a closed record is never reopened.
  await f.seed("update breakdown_logs set status='recurring', end_time=null, resolved_at=null where id=$1", [b]);
  await ev();
  assert.deepEqual((await q("select cycle, status from olo_exceptions where source_id=$1 order by cycle", [b])).map(x => [x.cycle, x.status]), [[1, "resolved"], [2, "open"]]);
  await assert.rejects(() => f.raw(`do $$ begin perform set_config('olo.exceptions','on',true); update olo_exceptions set status='open' where id='${e.id}'; end $$`), /not reopened/);
});

test("register: only the owning department acknowledges and records actions; nobody writes or deletes records directly; escalation follows the agreed stages", async () => {
  const b = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status)
    values($1,$2,$3::text,$3::uuid,'puller','2026-11-01',now()-interval '2 hours','Puller gripper jaw cracked','open')`, [b, i.company, P1]);
  await ev();
  const e = await ex("press_breakdown", b);
  await assert.rejects(() => xc("acknowledge", { id: e.id }, i.viewer), denied);
  await assert.rejects(() => xc("acknowledge", { id: e.id }, i.quality), /Only the owning department/);
  let g = await xc("acknowledge", { id: e.id, note: "Fitter on the way" }, i.production);
  assert.deepEqual([g.status, g.acknowledged_by_name], ["acknowledged", "Fixture production"]);
  assert.equal((await xc("acknowledge", { id: e.id }, i.production)).replayed, true);
  await assert.rejects(() => xc("note", { id: e.id, note: "ok" }, i.production), /Note must be 5 to 1000 characters/);
  await xc("note", { id: e.id, note: "Spare jaw found in stores; fitting now" }, i.productionManager);
  g = await xc("get", { id: e.id }, i.sales);
  assert.deepEqual(g.events.map(x => [x.action, x.actor_name]).reverse(),
    [["opened", "Order lifecycle engine"], ["acknowledged", "Fixture production"], ["note", "Fixture productionManager"]], "every action is traceable to a person or the engine");
  assert.deepEqual([g.can_acknowledge, g.can_note, g.can_close_unverified], [false, false, false]);
  await assert.rejects(() => f.raw("update olo_exceptions set status='resolved' where id=$1", [e.id]), denied);
  await assert.rejects(() => f.raw("delete from olo_exceptions where id=$1", [e.id]), denied);
  await assert.rejects(() => f.raw("update olo_exception_events set note='edited' where exception_id=$1", [e.id]));
  await assert.rejects(() => f.asUser("insert into olo_exceptions(company_id,exception_number,code,source_type,source_id,cycle,severity,owner_department,title,summary,action_plan,approval,due_at) values($1,'EX-2611-9999','press_breakdown','breakdown_log',$2,9,'low','production','Forged','Forged','x','x',now())",
    [i.company, f.next()], i.owner), denied);
  // Escalation: overdue goes to the factory manager, overdue beyond the action time to the owner.
  await f.seed("update olo_exceptions set due_at=now()-interval '1 hour' where id=$1", [e.id]);
  await ev(["press_breakdown"]);
  let r = await ex("press_breakdown", b);
  assert.equal(r.escalation_level, 2);
  assert.deepEqual(await roles(`olo-ex-esc:${e.id}:2`), ["factory_manager"]);
  await f.seed("update olo_exceptions set due_at=now()-interval '30 hours' where id=$1", [e.id]);
  await ev(["press_breakdown"]);
  assert.equal((await ex("press_breakdown", b)).escalation_level, 3);
  assert.deepEqual(await roles(`olo-ex-esc:${e.id}:3`), ["owner"]);
  // Not acknowledged within the acknowledgement time: the department supervisor.
  const b2 = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status)
    values($1,$2,$3::text,$3::uuid,'billet_heater',private.business_today(),now()-interval '6 hours','Heater zone 2 thermocouple failed','in_progress')`, [b2, i.company, P1]);
  await ev(["press_breakdown"]);
  const e2 = await ex("press_breakdown", b2);
  await f.seed("update olo_exceptions set opened_at=now()-interval '5 hours' where id=$1", [e2.id]);
  await ev(["press_breakdown"]);
  assert.equal((await ex("press_breakdown", b2)).escalation_level, 1);
  assert.deepEqual(await roles(`olo-ex-esc:${e2.id}:1`), ["production_manager"]);
  // Machines other than the press line are not press breakdowns.
  const b3 = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_type,breakdown_date,issue_description,status) values($1,$2,'C-1','compressor',private.business_today(),'Compressor tripped','open')`, [b3, i.company]);
  await ev(["press_breakdown"]);
  assert.equal(await ex("press_breakdown", b3), undefined);
});

test("register: when the source stops showing an exception without a recorded resolution, it stays open and flagged until factory management closes it with a reason", async () => {
  const b = f.next();
  await f.seed(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status)
    values($1,$2,$3::text,$3::uuid,'extrusion_press',private.business_today(),now(),'Container liner cracked','open')`, [b, i.company, P1]);
  await ev();
  const e = await ex("press_breakdown", b);
  await f.seed("delete from breakdown_logs where id=$1", [b]);
  await ev();
  let r = await ex("press_breakdown", b);
  assert.deepEqual([r.status, r.source_missing_at !== null], ["open", true], "a vanished source never closes the exception");
  assert.deepEqual(await roles(`olo-ex-missing:${e.id}`), ["production", "production_manager"]);
  assert.equal((await xc("board", {}, i.viewer)).counts.needs_check, 1);
  assert.equal((await xc("get", { id: e.id }, i.production)).can_close_unverified, false);
  assert.equal((await xc("get", { id: e.id }, i.factory)).can_close_unverified, true);
  await assert.rejects(() => xc("close_unverified", { id: e.id, note: "Checked with the fitter on the floor" }, i.productionManager), /Only the factory manager, an admin or the owner/);
  await assert.rejects(() => xc("close_unverified", { id: e.id, note: "Fixed" }, i.factory), /Note must be 20 to 1000 characters/);
  r = await xc("close_unverified", { id: e.id, note: "Liner replaced on 25 Nov; press ran two shifts since, log entry was deleted by mistake" }, i.factory);
  assert.deepEqual([r.status, r.resolved_by_name, r.approval_status], ["resolved", "Fixture factory", "approved"]);
  assert.match(r.resolution, /^Closed after a check: Liner replaced/);
  assert.equal((await one("select resolved_at is not null r from notifications where condition_key=$1", [`olo-ex-missing:${e.id}`])).r, true);
  await assert.rejects(() => xc("note", { id: e.id, note: "Late note on a closed record" }, i.production), /already resolved/);
});

test("commercial: PO mismatch with the quotation, credit hold and a customer drawing or quantity revision each close on their own decision", async () => {
  const quote = f.next(), intake = f.next();
  await f.seed("insert into quotes(id,company_id,quote_number,customer_id,quote_date,valid_until,status) values($1,$2,'QT-P8-01',$3,private.business_today(),private.business_today()+30,'customer_approved')", [quote, i.company, i.customer2]);
  await f.seed("insert into quote_items(company_id,quote_id,profile_id,quantity_pieces,length_per_piece_m,section_weight_kg_per_m,total_weight_kg) values($1,$2,$3,100,6,0.95,570)", [i.company, quote, i.profile2]);
  await f.seed(`insert into po_intakes(id,company_id,intake_number,customer_id,customer_po_ref,source_text,source_checksum,created_by,quote_id,status) values($1,$2,'POI-P8-01',$3,'SF/PO/2211','Pasted customer PO text','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',$4,$5,'review')`,
    [intake, i.company, i.customer2, i.sales, quote]);
  await f.seed(`insert into po_intake_lines(company_id,intake_id,seq,source_line,raw_text,state,extracted,profile_id,quantity,quantity_unit,issues) values
    ($1,$2,1,1,'OM-2045 sliding track 700 kg','matched','{}',$3,700,'kg','[]'),($1,$2,2,2,'Handle set ?? pcs','unresolved','{}',null,null,null,'["No quantity with a unit was found. Enter the quantity."]')`, [i.company, intake, i.profile2]);
  await ev();
  let e = await ex("po_mismatch", intake);
  assert.deepEqual([e.status, e.owner_department, e.affected_count, e.approval_status], ["open", "sales", 2, "pending"]);
  assert.deepEqual(e.affected.quote_differences.map(x => [Number(x.po_quantity), Number(x.quote_quantity)]), [[700, 570]], "PO quantity differs from the quotation");
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["accounts", "sales", "sales_manager"], "sales and finance resolve the discrepancy");
  await f.seed("update po_intake_lines set state='not_a_line' where intake_id=$1 and seq=2", [intake]);
  await ev();
  assert.equal((await ex("po_mismatch", intake)).affected_count, 1, "the quantity difference still stands");
  const o = await f.order({ kg: 700 });
  await f.seed("update po_intakes set status='linked', order_id=$2 where id=$1", [intake, o.order]);
  await ev();
  e = await ex("po_mismatch", intake);
  assert.deepEqual([e.status, e.order_id, e.approval_status], ["resolved", o.order, "approved"]);
  assert.match(e.resolution, /linked to the order by sales/);

  // Credit hold: open while held, closed by the approval of the exposure.
  const hold = f.next();
  await f.seed("insert into order_credit_holds(id,company_id,order_id,customer_id,status,reasons,exposure,credit_limit,overdue_beyond_grace) values($1,$2,$3,$4,'held','{over_limit}',900000,500000,0)",
    [hold, i.company, o.order, i.customer2]);
  await ev();
  e = await ex("credit_hold", hold);
  assert.deepEqual([e.status, e.owner_department, e.severity, e.approval_status, e.order_id], ["open", "finance", "high", "pending", o.order]);
  assert.doesNotMatch(e.summary, /900|500/, "no amounts in the register (staff-wide)");
  await f.seed("update order_credit_holds set status='approved', decided_by=$2, decided_at=now(), decision_note='Approved for this order against PDC', expires_at=now()+interval '7 days', approved_exposure=900000 where id=$1",
    [hold, i.owner]);
  await ev();
  e = await ex("credit_hold", hold);
  assert.deepEqual([e.status, e.approval_status], ["resolved", "approved"]);
  assert.match(e.resolution, /exposure approved by Fixture owner — Approved for this order against PDC/);

  // Change proposal: open while assessed and while approved but not applied; closed when completed.
  const ch = f.next();
  await f.seed("insert into order_change_proposals(id,company_id,order_id,order_item_id,changes,reason,line_fingerprint,proposed_by,status) values($1,$2,$3,$4,'{\"quantity_kg\":800}','Customer revised the quantity on PO amendment 1','fp',$5,'assessed')",
    [ch, i.company, o.order, o.line, i.sales]);
  await ev();
  assert.deepEqual([(await ex("drawing_quantity_revision", ch)).status, (await ex("drawing_quantity_revision", ch)).approval_status], ["open", "pending"]);
  await f.seed("update order_change_proposals set status='approved', decided_by=$2, decided_at=now(), decision_note='Approved: billets available' where id=$1", [ch, i.salesManager]);
  await ev();
  assert.deepEqual([(await ex("drawing_quantity_revision", ch)).status, (await ex("drawing_quantity_revision", ch)).approval_status], ["open", "approved"]);
  await f.seed("update order_change_proposals set status='completed' where id=$1", [ch]);
  await ev();
  assert.equal(await state("drawing_quantity_revision", ch), "resolved");
});

test("order: a cancelled order with open work stays an exception until it is unwound; an order dispatched short asks for a decision until a short closure is recorded", async () => {
  const a = await plannedJob({ kg: 800, slot: [24, 30] });
  const billet = f.next();
  await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,source_type,order_id)
    values($1,$2,$3,'FB-P8-1',1,7,178,800,'6063','O',60,'allocated','in_house',$4)`, [billet, i.company, FB, a.order]);
  await f.seed("update orders set current_stage='cancelled' where id=$1", [a.order]);
  await ev();
  let e = await ex("customer_cancellation", a.order);
  assert.deepEqual([e.status, e.owner_department, e.affected.jobs, e.affected.slots, e.affected.allocated_billets], ["open", "sales", 1, 1, 1]);
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["accounts", "inventory_manager", "production_manager", "sales", "sales_manager"]);
  await f.seed("update production_jobs set status='cancelled' where id=$1", [a.job]);
  await ev();
  assert.equal(await state("customer_cancellation", a.order), "open", "the allocated billet and the slot are still open");
  await f.seed("update production_plan_slots set status='cancelled' where id=$1", [a.slot]);
  await f.seed("update foundry_billets set status='cast', order_id=null where id=$1", [billet]);
  await ev();
  e = await ex("customer_cancellation", a.order);
  assert.deepEqual([e.status, e.resolution], ["resolved", "Resolved: nothing of the cancelled order remains open"]);

  // Short closure.
  const s = await packed({ tags: ["P8-S1", "P8-S2", "P8-S3"] });
  const d = await ship(s.order, ["P8-S1", "P8-S2"]);
  await ev(["order_short_closure"]);
  assert.equal(await ex("order_short_closure", s.order), undefined, "a day's grace after the last dispatch");
  await f.seed("update dispatches set actual_dispatched_at=now()-interval '2 days' where id=$1", [d]);
  await ev(["order_short_closure"]);
  assert.equal(await ex("order_short_closure", s.order), undefined, "a packed bundle still waiting to leave is not a short closure");
  await f.seed("delete from prepared_physical_bundles where order_id=$1 and dispatch_id is null", [s.order]);
  await ev(["order_short_closure"]);
  e = await ex("order_short_closure", s.order);
  assert.deepEqual([e.status, Number(e.affected_kg), e.approval_status], ["open", 342, "pending"]);
  await f.seed("insert into order_delivery_short_closures(company_id,order_id,delivered_weight_kg,required_weight_kg,reason,closed_by,closed_by_role) values($1,$2,228,570,'Customer accepted 228 kg; balance cancelled on their PO amendment 2',$3,'sales_manager')",
    [i.company, s.order, i.salesManager]);
  await ev(["order_short_closure"]);
  e = await ex("order_short_closure", s.order);
  assert.equal(e.status, "resolved");
  assert.match(e.resolution, /short closure recorded by Fixture salesManager \(sales_manager\) — Customer accepted 228 kg/);
});

test("material: incorrect billet alloy, billet QA rejection, supplier delay, packaging shortage and inventory discrepancies", async () => {
  // Wrong alloy allocated to a 6063 requirement.
  const o = await f.order({ kg: 800 });
  const req = f.next(), billet = f.next();
  await f.seed(`insert into order_billet_requirements(id,company_id,order_id,profile_id,alloy,temper,billet_diameter_inch,billet_length_mm,required_weight_kg,billet_weight_kg,billets_required,billets_allocated,billets_short,status)
    values($1,$2,$3,$4,'6063','T5',7,800,800,60,14,1,13,'partial')`, [req, i.company, o.order, i.profile2]);
  await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,source_type,order_id,allocation_requirement_id)
    values($1,$2,$3,'FB-P8-2',2,7,178,800,'6061','O',60,'allocated','in_house',$4,$5)`, [billet, i.company, FB, o.order, req]);
  await ev();
  let e = await ex("incorrect_billet_alloy", req);
  assert.deepEqual([e.status, e.source_type, e.affected.billet_alloys, e.affected.specified_alloy, e.order_id], ["open", "billet_requirement", "6061", "6063", o.order]);
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["inventory_manager", "production_manager", "quality"]);
  await f.seed("update foundry_billets set status='cast', allocation_requirement_id=null, order_id=null where id=$1", [billet]);
  await ev();
  assert.equal(await state("incorrect_billet_alloy", req), "resolved");

  // Billet purchase: QA rejection at receipt and a late supplier.
  const po = f.next(), pol = f.next(), rc = f.next(), rl = f.next(), po2 = f.next(), pol2 = f.next();
  for (const [id, line, number] of [[po, pol, "PO-P8-01"], [po2, pol2, "PO-P8-02"]]) {
    await f.seed(`insert into purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,status,idempotency_key,request_hash,created_by,updated_by) values($1,$2,$3,'Jindal Billets',$4,private.business_today()-10,'open',$1,'h',$5,$5)`,
      [id, i.company, i.vendor, number, i.owner]);
    await f.seed(`insert into purchase_order_lines(id,company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent) values($1,$2,$3,1,'6063 billet 7 inch','7 x 800 mm','kg',5000,240,18)`,
      [line, i.company, id]);
  }
  await f.seed("insert into purchase_receipts(id,company_id,purchase_order_id,receipt_date,idempotency_key,request_hash,created_by) values($1,$2,$3,private.business_today(),$1,'h',$4)", [rc, i.company, po, i.inventory]);
  await f.seed("insert into purchase_receipt_lines(id,company_id,receipt_id,purchase_order_id,purchase_order_line_id,received_quantity,accepted_quantity,rejected_quantity,held_quantity) values($1,$2,$3,$4,$5,5000,4000,1000,0)",
    [rl, i.company, rc, po, pol]);
  await f.seed("insert into incoming_dispositions(company_id,receipt_line_id,disposition,quantity,evidence,decided_by,decided_role) values($1,$2,'reject',1000,'Surface segregation on 17 billets, Mg low on spectro',$3,'quality')", [i.company, rl, i.quality]);
  await f.seed("insert into supplier_commitments(company_id,purchase_order_id,original_date,current_date_promised,recorded_by) values($1,$2,private.business_today()-5,private.business_today()-2,$3)", [i.company, po2, i.inventory]);
  await ev();
  e = await ex("billet_qa_rejection", rl);
  assert.deepEqual([e.status, e.owner_department, Number(e.affected_kg), e.approval_status], ["open", "billet_inventory", 1000, "pending"]);
  e = await ex("external_billet_supplier_delay", po2);
  assert.deepEqual([e.status, e.owner_department, e.affected_count, e.affected_unit, Number(e.affected_kg)], ["open", "procurement", 2, "day(s) late", 5000]);
  await f.seed("update supplier_commitments set current_date_promised=private.business_today()+3, revision_count=1 where purchase_order_id=$1", [po2]);
  await ev();
  assert.equal(await state("external_billet_supplier_delay", po2), "open", "a revised promise does not close a delay");
  await f.seed("insert into incoming_dispositions(company_id,receipt_line_id,disposition,quantity,evidence,decided_by,decided_role) values($1,$2,'returned',1000,'Returned on vehicle MH04 with debit note DN-118',$3,'inventory_manager')", [i.company, rl, i.inventory]);
  const rc2 = f.next();
  await f.seed("insert into purchase_receipts(id,company_id,purchase_order_id,receipt_date,idempotency_key,request_hash,created_by) values($1,$2,$3,private.business_today(),$1,'h',$4)", [rc2, i.company, po2, i.inventory]);
  await f.seed("insert into purchase_receipt_lines(company_id,receipt_id,purchase_order_id,purchase_order_line_id,received_quantity,accepted_quantity,rejected_quantity,held_quantity) values($1,$2,$3,$4,5000,5000,0,0)",
    [i.company, rc2, po2, pol2]);
  await ev();
  assert.deepEqual([await state("billet_qa_rejection", rl), await state("external_billet_supplier_delay", po2)], ["resolved", "resolved"]);

  // Packaging material short for a scheduled packaging job.
  const pk = f.next();
  await f.seed("update packaging_materials set current_stock=100 where id=$1", [i.film]);
  await f.seed("insert into packaging_jobs(id,company_id,packaging_number,order_id,status,pieces,profile_weight_kg) values($1,$2,'PK-P8-1',$3,'scheduled',100,570)", [pk, i.company, o.order]);
  await f.seed("insert into packaging_job_materials(company_id,job_id,material_id,quantity_required) values($1,$2,$3,720)", [i.company, pk, i.film]);
  await ev();
  e = await ex("packaging_shortage", i.film);
  assert.deepEqual([e.status, e.owner_department, e.affected_count], ["open", "procurement", 1]);
  assert.match(e.summary, /720 meter needed by 1 scheduled or running packaging job\(s\), 100 meter in stock/);
  await f.seed("update packaging_materials set current_stock=5000 where id=$1", [i.film]);
  await ev();
  assert.equal(await state("packaging_shortage", i.film), "resolved");

  // Count difference and an adjustment request.
  const cnt = f.next(), line = f.next(), adj = f.next();
  await f.seed("insert into cycle_counts(id,company_id,location,blind,opened_by,cutoff_at) values($1,$2,'FG bay 2',true,$3,now())", [cnt, i.company, i.inventory]);
  await f.seed("insert into cycle_count_lines(id,company_id,count_id,unlisted_label,expected_pieces,expected_kg,status) values($1,$2,$3,'Rack 4 bundle',40,228,'difference')", [line, i.company, cnt]);
  await f.seed("insert into stock_adjustment_requests(id,company_id,item_id,direction,quantity,expected_stock,reason,status,requested_by,fingerprint) values($1,$2,$3,'out',4,20,'Four handle sets found damaged in the rack','requested',$4,'fp')",
    [adj, i.company, ITEM, i.inventory]);
  await ev();
  assert.deepEqual([await state("inventory_discrepancy", line), await state("inventory_discrepancy", adj), (await ex("inventory_discrepancy", adj)).approval_status], ["open", "open", "pending"]);
  await f.seed("update cycle_count_lines set status='adjusted', review_note='Recounted: 36 pieces, adjusted', reviewed_by=$2, reviewed_at=now() where id=$1", [line, i.inventory]);
  await f.seed("update stock_adjustment_requests set status='rejected', decided_by=$2, decided_at=now(), decision_reason='Damage is cosmetic; sell as seconds' where id=$1", [adj, i.factory]);
  await ev();
  assert.deepEqual([await state("inventory_discrepancy", line), await state("inventory_discrepancy", adj), (await ex("inventory_discrepancy", adj)).approval_status], ["resolved", "resolved", "rejected"]);
});

test("die and production: die not available, die service, custom die trial failure and approval (with the matrix alerts), production delay and reprioritization", async () => {
  const a = await plannedJob({ kg: 800, slot: [24, 30] });
  await f.seed("update dies set die_status='blocked', die_blocked_reason='Cracked bridge' where id=$1", [i.die]);
  await ev();
  let e = await ex("die_not_available", a.job);
  assert.deepEqual([e.status, e.owner_department, e.production_job_id, e.affected.queue_rank], ["open", "tool_room", a.job, 1]);
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["production", "production_manager"]);
  await assert.rejects(() => f.raw("update production_jobs set status='in_progress' where id=$1", [a.job]), "a missing die blocks production (directive test 17)");
  // A failing die trial blocks normal production; the corrected trial releases it and planning is told to release the die.
  await f.seed("update dies set die_status='under_trial' where id=$1", [i.die]);
  const t1 = f.next();
  await f.db.query("insert into die_trials(id,company_id,die_id,trial_date,trial_result,remarks,dimensional_status,surface_status) values($1,$2,$3,private.business_today(),'fail','Wall 0.3 mm thin on the tongue','out_of_spec','die_lines')", [t1, i.company, i.die]);
  e = await ex("custom_die_trial_failure", i.die);
  assert.deepEqual([e.status, e.owner_department, e.affected_count, e.approval_status], ["open", "tool_room", 1, "pending"]);
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["production", "production_manager", "quality"], "die team, production and QA correct the defect");
  const gate = (await one("select private.olo_job_gates($1,$2) g", [i.company, a.job])).g.gates.find(g => g.code === "die_trial");
  assert.equal(gate.state, "failed", "the custom die trial gate blocks production");
  await f.db.query("insert into die_trials(id,company_id,die_id,trial_date,trial_result,remarks,dimensional_status,surface_status,approved_by) values($1,$2,$3,private.business_today()+1,'pass','Tongue corrected, wall in tolerance','within_tolerance','smooth',$4)",
    [f.next(), i.company, i.die, i.quality]);
  assert.equal(await state("custom_die_trial_failure", i.die), "resolved", "the trial insert re-evaluates at once");
  assert.deepEqual(await roles(`olo-die-trial-ok:${(await one("select id from die_trials where die_id=$1 and trial_result='pass'", [i.die])).id}`), ["production_manager"],
    "trial approved → production planning releases the die");
  await f.seed("update dies set die_status='active', die_blocked_reason=null where id=$1", [i.die]);
  await ev();
  assert.equal(await state("die_not_available", a.job), "resolved");
  // Die service booked and done.
  const sb = f.next();
  await f.seed("insert into die_service_bookings(id,company_id,die_id,service_event,scheduled_for,booked_by,status) values($1,$2,$3,'nitriding',private.business_today()+2,$4,'booked')", [sb, i.company, i.die, i.productionManager]);
  await ev();
  e = await ex("die_maintenance_required", sb);
  assert.deepEqual([e.status, e.affected_count, e.approval_status], ["open", 1, "pending"]);
  await f.seed("update die_service_bookings set status='done', closed_by=$2, closed_at=now(), close_note='Nitrided at Shree, 68 HRC' where id=$1", [sb, i.productionManager]);
  await ev();
  assert.equal(await state("die_maintenance_required", sb), "resolved");
  // Production delay: still running after its slot; rescheduling into the future closes it.
  const late = await plannedJob({ kg: 600, slot: [-10, -5], status: "in_progress" });
  await ev();
  e = await ex("production_delay", late.job);
  assert.deepEqual([e.status, e.owner_department, e.affected_unit], ["open", "production_planning", "hour(s) late"]);
  assert.ok(e.affected_count >= 4);
  await f.seed("update production_plan_slots set planned_end_at=now()+interval '3 hours' where id=$1", [late.slot]);
  await ev();
  e = await ex("production_delay", late.job);
  assert.equal(e.status, "resolved");
  assert.match(e.resolution, /^Resolved: planning rescheduled the job to finish by/);
  // Reprioritization: open while pending, closed by the planning decision (not the requester).
  const pr = f.next();
  await f.seed("insert into priority_change_requests(id,company_id,order_id,from_priority,to_priority,reason,requested_by,requested_by_role,status) values($1,$2,$3,'normal','urgent','Customer site handover moved to 1 Dec',$4,'sales','pending')",
    [pr, i.company, a.order, i.sales]);
  await ev();
  assert.deepEqual([(await ex("queue_reprioritization", pr)).status, (await ex("queue_reprioritization", pr)).approval_status], ["open", "pending"]);
  await f.seed("update priority_change_requests set status='approved', decided_by=$2, decided_by_role='production_manager', decided_at=now(), decision_note='Moved ahead of SO-4411' where id=$1", [pr, i.productionManager]);
  await ev();
  e = await ex("queue_reprioritization", pr);
  assert.deepEqual([e.status, e.approval_status], ["resolved", "approved"]);
});

test("quality: containments, partial acceptance through the reproduction task, ageing deviation, final QC rejection until dispositioned, rework until reinspection, remelt until received", async () => {
  const o = await f.order({ kg: 1000 });
  const job = await f.readyJob({ order: o.order, line: o.line, kg: 1000, approvedKg: 0, packagedKg: 0 });
  const c1 = f.next(), c2 = f.next();
  const job2 = await f.readyJob({ order: o.order, line: o.line, kg: 400, approvedKg: 0, packagedKg: 0 });
  await f.seed(`insert into quality_containments(id,company_id,containment_number,production_job_id,order_id,profile_id,stage,defect,defect_kind,inspection_mode,scope_kg,opened_by,status,sampling_reference,required_samples) values
    ($1,$3,'QC-H-P8-1',$4,$5,$6,'first_stage','Blister on visible face','non_destructive','full_inspection',1000,$7,'open',null,null),
    ($2,$3,'QC-H-P8-2',$8,$5,$6,'final','Hardness 8 HW below minimum','destructive','expanded_sampling',400,$7,'open','IS 2500 level II',8)`, [c1, c2, i.company, job, o.order, i.profile2, i.quality, job2]);
  await ev();
  assert.deepEqual([(await ex("first_qc_failure", c1)).status, (await ex("first_qc_failure", c1)).owner_department, Number((await ex("first_qc_failure", c1)).affected_kg)], ["open", "quality", 1000]);
  assert.equal(await state("final_qc_failure", c2), "open");
  await f.seed("update quality_containments set status='resolved', resolved_at=now(), released_accepted_kg=900, released_rejected_kg=100 where id=$1", [c1]);
  await f.seed("update quality_containments set status='cancelled', cancelled_at=now(), cancelled_by=$2, cancel_reason='Wrong job selected; re-opened on JOB-118' where id=$1", [c2, i.quality]);
  await ev();
  assert.equal((await ex("first_qc_failure", c1)).resolution, "Resolved: 900 kg accepted and 100 kg rejected");
  assert.deepEqual([await state("final_qc_failure", c2), (await ex("final_qc_failure", c2)).resolution], ["withdrawn", "Withdrawn: containment cancelled — Wrong job selected; re-opened on JOB-118"]);

  // Partial acceptance → reproduction task; the register record follows the task, including its escalation.
  await q("select private.olo_create_task($1,'reproduction','production_planning',1,$2,null,$2,'Reproduce 100 kg for the order','Short after QC rejection','high','/orders/lifecycle',null)", [i.company, o.order]);
  const task = await one("select * from tasks where workflow_kind='reproduction' and workflow_source_id=$1", [o.order]);
  let e = await ex("partial_qc_acceptance", task.id);
  assert.deepEqual([e.status, e.owner_department, e.task_id], ["open", "production_planning", task.id], "the task insert opened it at once");
  assert.equal((await one("select count(*)::int n from notifications where condition_key=$1", [`olo-ex:${e.id}`])).n, 0, "the task already alerted; no second alert");
  await assert.rejects(() => f.raw("update tasks set status='completed' where id=$1", [task.id]), /closes when|kept by the engine|created by the order lifecycle engine/i, "people cannot close it by hand");
  await f.db.exec(`do $$ begin perform private.olo_system(true); update tasks set workflow_escalation_level=2, workflow_escalated_at=now() where id='${task.id}'; perform private.olo_system(false); end $$`);
  await ev();
  assert.equal((await ex("partial_qc_acceptance", task.id)).escalation_level, 2);
  await q("select private.olo_close_task(t, true, 'Verified: planned output covers the order', '{}') from tasks t where t.id=$1", [task.id]);
  e = await ex("partial_qc_acceptance", task.id);
  assert.deepEqual([e.status, e.resolution], ["resolved", "Verified: planned output covers the order"]);

  // Ageing deviation: an interrupted cycle until the treatment review.
  const tb = f.next();
  await f.seed("insert into treatment_batches(id,company_id,batch_number,recipe_id,machine_id,load_note,loaded_by,status,started_at) values($1,$2,'AG-P8-1',$3,$4,'Rack 1-3',$5,'interrupted',now()-interval '3 hours')", [tb, i.company, RECIPE, OVEN, i.production]);
  await f.seed("insert into treatment_inputs(company_id,batch_id,production_job_id,profile_id,quantity_kg) values($1,$2,$3,$4,600)", [i.company, tb, job, i.profile2]);
  await ev();
  e = await ex("ageing_cycle_deviation", tb);
  assert.deepEqual([e.status, e.owner_department, Number(e.affected_kg), e.order_id], ["open", "quality", 600, o.order]);
  await f.seed("update treatment_batches set status='retreatment', reviewed_at=now(), reviewed_by=$2 where id=$1", [tb, i.quality]);
  await ev();
  assert.equal(await state("ageing_cycle_deviation", tb), "resolved");

  // Final QC rejection: open until every rejected kilogram has a disposition.
  const fr = f.next(), qa = f.next(), child = f.next(), kept = f.next(), rev = f.next();
  await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,quantity_checked_kg,status) values($1,$2,$3,$4,1000,'reversed'),($5,$2,$3,$4,100,'rejected'),($6,$2,$3,$4,900,'approved')",
    [qa, i.company, job, i.profile2, child, kept]);
  await f.seed(`insert into final_qc_records(id,company_id,record_number,production_job_id,order_id,profile_id,accepted_kg,rejected_kg,results,method,sampling_reference,rejection_reason,awaiting_before_kg,recorded_by,recorded_by_role)
    values($1,$2,'FQC-P8-1',$3,$4,$5,900,100,'{}','Webster hardness','IS 2500 L2','Hardness below 8 HW on two samples',1000,$6,'quality')`, [fr, i.company, job, o.order, i.profile2, i.quality]);
  await f.seed(`insert into quality_reversals(id,company_id,reversal_number,quality_inspection_id,production_job_id,order_id,profile_id,original_kg,reversed_kg,retained_kg,reversed_as,method,reason,reference,job_approved_kg,moved_on_kg,reversed_inspection_id,retained_inspection_id,reversed_by,reversed_by_role)
    values($1,$2,'QR-P8-1',$3,$4,$5,$6,1000,100,900,'rejected','Final QC','Final QC FQC-P8-1 after ageing','FQC-P8-1',1000,0,$7,$9,$8,'quality')`, [rev, i.company, qa, job, o.order, i.profile2, child, i.quality, kept]);
  await ev();
  e = await ex("final_qc_failure", fr);
  assert.deepEqual([e.status, e.severity, Number(e.affected_kg)], ["open", "critical", 100]);
  assert.deepEqual(await roles(`olo-ex:${e.id}`), ["factory_manager", "owner", "production", "production_manager", "quality"], "final QC failed → QA, production manager, factory manager, owner");
  await f.seed("insert into material_dispositions(company_id,source_type,quality_inspection_id,production_job_id,profile_id,disposition,weight_kg,reason,decided_by,decided_by_role) values($1,'qc_reject',$2,$3,$4,'scrap',100,'Remelt approved RA-12',$5,'factory_manager')",
    [i.company, child, job, i.profile2, i.factory]);
  await ev();
  assert.equal(await state("final_qc_failure", fr), "resolved");

  // Rework until reinspection.
  const rw = f.next();
  await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,quantity_checked_kg,status) values($1,$2,$3,$4,200,'rework')", [rw, i.company, job, i.profile2]);
  await ev();
  assert.deepEqual([await state("rework_reinspection", rw), (await ex("rework_reinspection", rw)).approval_status], ["open", "pending"]);
  await f.seed("insert into quality_rework_resolutions(company_id,source_inspection_id,production_job_id,profile_id,source_quantity_kg,approved_weight_kg,rejected_weight_kg,reason,inspector_name,resolved_by) values($1,$2,$3,$4,200,180,20,'Re-straightened and re-cut','QA Rana',$5)",
    [i.company, rw, job, i.profile2, i.quality]);
  await ev();
  e = await ex("rework_reinspection", rw);
  assert.deepEqual([e.status, e.resolution], ["resolved", "Resolved: reinspection approved 180 kg and rejected 20 kg"]);

  // Remelt: decision, then the foundry receipt.
  const ra = f.next();
  await f.seed("insert into remelt_approvals(id,company_id,approval_number,source_type,quality_inspection_id,production_job_id,order_id,alloy,quantity_kg,reason,proposed_by,status) values($1,$2,'RA-P8-1','qc_reject',$3,$4,$5,'6063',100,'Rejected at final QC, not reworkable',$6,'proposed')",
    [ra, i.company, child, job, o.order, i.quality]);
  await ev();
  assert.deepEqual([await state("remelt_approval", ra), (await ex("remelt_approval", ra)).owner_department, (await ex("remelt_approval", ra)).approval_status], ["open", "factory_management", "pending"]);
  const md = (await one("select id from material_dispositions where quality_inspection_id=$1", [child])).id;
  await f.seed("update remelt_approvals set status='awaiting_receipt', decided_by=$2, decided_by_role='factory_manager', decided_at=now(), decision_note='Approved for remelt', material_disposition_id=$3 where id=$1", [ra, i.factory, md]);
  await ev();
  assert.deepEqual([await state("remelt_approval", ra), (await ex("remelt_approval", ra)).approval_status], ["open", "approved"], "approved but not yet received by the foundry");
  await f.seed("update remelt_approvals set status='received', received_at=now(), received_kg=99.2, variance_kg=-0.8, variance_note='Dross loss', received_by=$2 where id=$1", [ra, i.production]);
  await ev();
  assert.equal(await state("remelt_approval", ra), "resolved");
});

test("dispatch and delivery: missing e-way bill and LR, transport delay, transit damage, refused bundles and the payment follow-up task", async () => {
  await f.call("olo_command", "settings.save", { delivery_confirmation_days: 3 }, i.owner);
  const a = await packed({ tags: ["P8-D1", "P8-D2", "P8-D3"] });
  const d = await ship(a.order, ["P8-D1", "P8-D2", "P8-D3"], "MH12AB1234", { documents: false, eway_reason: "EWB portal down at 18:40, generating on arrival" });
  const told = await roles(`olo-dispatched:${d}`);
  assert.deepEqual(told, ["accounts", "dispatch", "dispatch_manager", "sales", "sales_manager"], "material dispatched → sales, finance and logistics");
  await f.seed("update dispatches set actual_dispatched_at=now()-interval '5 days', dispatch_date=private.business_today()-5, transporter_name='VRL Logistics', lr_number=null, eway_bill_number=null where id=$1", [d]);
  await ev();
  let e = await ex("dispatch_documentation_issue", d);
  assert.deepEqual([e.status, e.owner_department, e.affected_count, e.dispatch_id], ["open", "dispatch", 2, d]);
  assert.match(e.summary, /without its e-way bill \(acknowledged missing at the gate\) and an LR number from VRL Logistics/);
  e = await ex("transport_delay", d);
  assert.deepEqual([e.status, e.owner_department], ["open", "dispatch"], "past its expected delivery");
  await f.db.query("update dispatches set eway_bill_number='351234567890', lr_number='VRL-88213' where id=$1", [d]);
  assert.equal(await state("dispatch_documentation_issue", d), "resolved", "the dispatch update re-evaluates at once");
  await deliver(d);
  e = await ex("transport_delay", d);
  assert.equal(e.status, "resolved");
  assert.match(e.resolution, /^Resolved: delivered/);
  assert.equal((await one("select resolved_at is not null r from notifications where condition_key=$1 limit 1", [`olo-dispatched:${d}`])).r, true, "the dispatched alert resolves on delivery");
  // Damage and a refusal recorded on the delivered bundles.
  const [l1, l2] = await lines(d);
  const dmg = (await f.asOwnerFor("insert into delivery_dispositions(company_id,dispatch_id,packing_list_item_id,disposition,quantity_kg,receiver_name,evidence,owner_id,recorded_by) values($1,$2,$3,'damaged',114,'Mr Sharma','Bundle crushed at the corner, photos taken',$4,$4) returning id",
    [i.company, d, l1.id, i.sales], i.sales))[0].id;
  const ref = (await f.asOwnerFor("insert into delivery_dispositions(company_id,dispatch_id,packing_list_item_id,disposition,quantity_kg,receiver_name,evidence,owner_id,recorded_by) values($1,$2,$3,'refused',114,'Mr Sharma','Wrong finish: anodized silver ordered, mill finish received',$4,$4) returning id",
    [i.company, d, l2.id, i.sales], i.sales))[0].id;
  e = await ex("transit_damage", d);
  assert.deepEqual([e.status, e.owner_department, e.affected_count], ["open", "dispatch", 1]);
  e = await ex("customer_material_rejection", d);
  assert.deepEqual([e.status, e.owner_department, Number(e.affected_kg)], ["open", "quality", 114]);
  await f.asOwnerFor("update delivery_dispositions set resolution='credit_claim', resolution_note='Transporter claim filed, credit to customer', resolved_by=$2, resolved_at=now() where id=$1", [dmg, i.salesManager], i.salesManager);
  await f.asOwnerFor("update delivery_dispositions set resolution='return_expected', resolution_note='Return authorised; replacement planned', resolved_by=$2, resolved_at=now() where id=$1", [ref, i.salesManager], i.salesManager);
  assert.deepEqual([await state("transit_damage", d), await state("customer_material_rejection", d)], ["resolved", "resolved"]);

  // Overdue payment rides on the payment follow-up task.
  const inv = f.next();
  await f.seed(`insert into invoices(id,company_id,customer_id,order_id,dispatch_id,invoice_number,invoice_date,due_date,status,subtotal,tax_total,grand_total,amount_paid,place_of_supply_state_code,supplier_state_code,igst_amount)
    values($1,$2,$3,$4,$5,'OMX/26-27/8801',private.business_today()-40,private.business_today()-10,'generated',50000,0,50000,0,'27','07',0)`, [inv, i.company, i.customer2, a.order, d]);
  await q("select private.olo_evaluate_payments($1)", [i.company]);
  const pt = await one("select * from tasks where workflow_kind='payment_followup' and workflow_source_id=$1", [inv]);
  e = await ex("overdue_customer_payment", pt.id);
  assert.deepEqual([e.status, e.owner_department, e.affected_count, e.affected_unit], ["open", "finance", 10, "day(s) overdue"]);
  assert.doesNotMatch(e.summary, /50,000|50000/, "no amounts in the register");
  await f.seed("update invoices set amount_paid=50000 where id=$1", [inv]);
  await f.db.query("update invoices set status='paid' where id=$1", [inv]);
  await q("select private.olo_verify_tasks($1)", [i.company]);
  assert.equal(await state("overdue_customer_payment", pt.id), "resolved");
});

test("alert matrix: quotation accepted, finance clearance, billet receipt, die received and packaging completed reach their recipients and resolve with the next step", async () => {
  const quote = f.next();
  await f.seed("insert into quotes(id,company_id,quote_number,customer_id,quote_date,valid_until,status,payment_terms) values($1,$2,'QT-P8-02',$3,private.business_today(),private.business_today()+30,'sent','30% advance, balance before dispatch')",
    [quote, i.company, i.customer2]);
  // The quotation's own transition and costing guards are covered by their suites; here only the status event.
  const QUOTE_GUARDS = ["enforce_quote_status_transition", "zz_require_complete_quote_costing", "quote_preparation_stage_guard"];
  for (const t of QUOTE_GUARDS) await f.db.exec(`alter table quotes disable trigger ${t}`);
  try { await f.raw("update quotes set status='customer_approved', customer_decision_at=now() where id=$1", [quote]); }
  finally { for (const t of QUOTE_GUARDS) await f.db.exec(`alter table quotes enable trigger ${t}`); }
  assert.deepEqual(await roles(`olo-quote-accepted:${quote}`), ["accounts"], "quotation accepted → finance monitors PO and payment");
  assert.match((await one("select body from notifications where condition_key=$1", [`olo-quote-accepted:${quote}`])).body, /30% advance, balance before dispatch/);

  // Finance clearance: an order confirmed without a credit hold → production planning.
  const o = await f.order({ kg: 800 });
  assert.deepEqual(await roles(`olo-plan:${o.order}`), ["production_manager"], "finance clearance → production planning plans the order");
  const j = await plannedJob({ order: o, slot: [48, 52] });
  assert.ok(j.slot);
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  assert.equal((await one("select resolved_at is not null r from notifications where condition_key=$1", [`olo-plan:${o.order}`])).r, true, "resolved once the order is on a press");

  // Follow-up overdue → sales and the sales supervisor; resolved when the follow-up is recorded.
  const fu = f.next();
  await f.seed("insert into tasks(id,company_id,task_type,title,description,priority,status,assigned_to,due_date,related_entity_type,related_entity_id) values($1,$2,'quote_followup','Follow up quotation QT-P8-02 with Sharma Fabricators','Call the customer','normal','open',$3,private.business_today()-2,'quote',$4)",
    [fu, i.company, i.sales, quote]);
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  assert.deepEqual(await roles(`olo-followup-overdue:${fu}`), ["sales", "sales_manager"], "follow-up overdue → sales and supervisor record the outcome");
  await f.seed("update tasks set status='completed', completed_at=now() where id=$1", [fu]);
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  assert.equal((await one("select bool_and(resolved_at is not null) r from notifications where condition_key=$1", [`olo-followup-overdue:${fu}`])).r, true);

  // Billet receipt → billet team.
  const ob = f.next();
  await f.asOwnerFor(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,price_per_kg,total_price,status,created_by)
    values($1,$2,'OB-P8-1',$3,private.business_today(),'6063','O',10,7,178,800,600,240,144000,'received',$4)`, [ob, i.company, i.vendor, i.owner], i.owner);
  assert.deepEqual(await roles(`olo-billets:${ob}`), ["inventory_manager", "production_manager"], "billet receipt → billet team inspects and allocates");

  // Custom die received → tool room and QA.
  const die2 = f.next();
  await f.seed("insert into dies(id,company_id,die_number,profile_id,die_status) values($1,$2,'D-2045-C',$3,'ordered')", [die2, i.company, i.profile2]);
  await f.seed("alter table dies disable trigger a_guard_die_status_authority");
  try { await f.db.query("update dies set die_status='received' where id=$1", [die2]); }
  finally { await f.seed("alter table dies enable trigger a_guard_die_status_authority"); }
  assert.deepEqual(await roles(`olo-die-received:${die2}`), ["production", "production_manager", "quality"], "custom die received → tool room and QA");

  // Packaging completed → dispatch, admin, finance and factory manager.
  const s = await packed({ tags: [], kg: 800 });
  const pk = (await one("select id from packaging_jobs where production_job_id=$1", [s.job])).id;
  // The packaging job's own completion checks (materials, evidence) are covered by their suites; here only the event.
  await f.seed("update packaging_jobs set status='in_progress' where id=$1", [pk]);
  await f.asOwnerFor("update packaging_jobs set status='completed' where id=$1", [pk], i.production);
  assert.deepEqual(await roles(`olo-packed:${pk}`), ["accounts", "admin", "dispatch", "dispatch_manager", "factory_manager"], "packaging completed → dispatch, admin, finance, factory manager");
});

test("closure and lifecycle: an order's open exception blocks closure, can be carried past operational closure with a reason, never past final; the lifecycle lists it", async () => {
  const a = await packed({ tags: ["P8-C1"] });
  const d = await ship(a.order, ["P8-C1"], "MH12AB1234", { documents: false, eway_reason: "Portal down; generating on arrival" });
  await ev(["dispatch_documentation_issue"]);
  const e = await ex("dispatch_documentation_issue", d);
  const key = `register:${e.id}`;
  let r = (await one("select private.closure_readiness($1,$2,'operational') v", [i.company, a.order])).v;
  let item = r.items.find(x => x.key === key);
  assert.deepEqual([item.blocking, item.carriable, item.domain, item.owner], [true, true, "exceptions", "dispatch"]);
  await f.seed("insert into order_closure_carries(company_id,order_id,item_key,reason,carried_by) values($1,$2,$3,'E-way bill to be generated by the customer''s agent; tracked by dispatch',$4)", [i.company, a.order, key, i.salesManager]);
  r = (await one("select private.closure_readiness($1,$2,'operational') v", [i.company, a.order])).v;
  item = r.items.find(x => x.key === key);
  assert.deepEqual([item.blocking, item.carried], [false, true], "carried past operational closure with a reason");
  r = (await one("select private.closure_readiness($1,$2,'final') v", [i.company, a.order])).v;
  assert.equal(r.items.find(x => x.key === key).blocking, true, "never past final closure");
  const core = (await one("select private.olo_order_core($1,$2,false,false) v", [i.company, a.order])).v;
  assert.deepEqual(core.exceptions.map(x => [x.id, x.code]), [[e.id, "dispatch_documentation_issue"]]);
  assert.equal(core.domains.find(x => x.key === "exceptions").status, "open");
  // Items the closure review already lists are not repeated.
  const hold = f.next();
  await f.seed("insert into order_credit_holds(id,company_id,order_id,customer_id,status,reasons,exposure,credit_limit,overdue_beyond_grace) values($1,$2,$3,$4,'held','{overdue}',1,1,0)", [hold, i.company, a.order, i.customer2]);
  await ev(["credit_hold"]);
  r = (await one("select private.closure_readiness($1,$2,'final') v", [i.company, a.order])).v;
  const holdEx = await ex("credit_hold", hold);
  assert.equal(holdEx.status, "open");
  assert.ok(!r.items.some(x => x.key === `register:${holdEx.id}`), "the credit hold is not listed twice");
  // A damaged bundle is a closure item of the November review; its register record is not listed again.
  const [pl] = await q("select id from packing_list_items where dispatch_id=$1", [d]);
  await f.seed("insert into delivery_dispositions(company_id,dispatch_id,packing_list_item_id,disposition,quantity_kg,receiver_name,evidence,owner_id,recorded_by) values($1,$2,$3,'damaged',20,'Site store','Photo of bent bundle',$4,$4)",
    [i.company, d, pl.id, i.dispatchManager]);
  await ev(["transit_damage"]);
  const dmg = await ex("transit_damage", d);
  assert.equal(dmg.status, "open");
  r = (await one("select private.closure_readiness($1,$2,'operational') v", [i.company, a.order])).v;
  assert.ok(!r.items.some(x => x.key === `register:${dmg.id}`), "transit damage is not listed twice");
  // Lists: board groups by severity (10 each), list with server-side filters, search and sort.
  const board = await xc("board", {}, i.viewer);
  assert.equal(board.counts.open, 3, "documents, credit hold and transit damage");
  assert.ok(board.groups.high.some(x => x.id === e.id));
  const list = await xc("list", { view: "open", department: "dispatch", code: "dispatch_documentation_issue", search: (await one("select dispatch_number n from dispatches where id=$1", [d])).n.toLowerCase(), sort: "severity" }, i.viewer);
  assert.deepEqual([list.total, list.rows[0].id, list.page_size], [1, e.id, 10]);
  assert.equal((await xc("list", { view: "open", order_id: a.order, sort: "exception_number", direction: "asc" }, i.viewer)).total, 3);
  await assert.rejects(() => xc("list", { view: "everything" }, i.viewer), /Invalid exception view/);
  await assert.rejects(() => xc("list", {}, i.dealer), denied);
  assert.equal((await xc("list", { view: "all" }, i.foreign)).total, 0, "another company sees nothing");
});

test("acceptance: a commercially unapproved order cannot start production; authorised credit terms start without an advance; a revoked clearance withdraws the ready announcement", async () => {
  const a = await plannedJob({ kg: 800, slot: [1, 6], status: "ready" });
  const hold = f.next();
  await f.seed("insert into order_credit_holds(id,company_id,order_id,customer_id,status,reasons,exposure,credit_limit,overdue_beyond_grace) values($1,$2,$3,$4,'held','{over_limit}',1,1,0)", [hold, i.company, a.order, i.customer2]);
  const gates = (await one("select private.olo_job_gates($1,$2) g", [i.company, a.job])).g;
  assert.equal(gates.gates.find(g => g.code === "commercial").state, "failed");
  await assert.rejects(() => f.raw("update production_jobs set status='in_progress' where id=$1", [a.job]), /credit hold/);
  await f.seed("update order_credit_holds set status='approved', decided_by=$2, decided_at=now(), decision_note='Credit terms 45 days approved', expires_at=now()+interval '7 days', approved_exposure=1 where id=$1", [hold, i.owner]);
  try { await f.raw("update production_jobs set status='in_progress' where id=$1", [a.job]); }
  catch (error) { assert.doesNotMatch(error.message, /credit hold/, "with the exposure approved the commercial check passes (other start checks may still apply)"); }
  // A credit hold raised later on a job that was announced ready withdraws the announcement and fails the gate.
  const b = await plannedJob({ kg: 400, slot: [2, 4], status: "ready" });
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  const ready = await q("select resolved_at from notifications where notification_type='olo_ready_for_production' and related_entity_id=$1", [b.job]);
  const hold2 = f.next();
  await f.db.query("insert into order_credit_holds(id,company_id,order_id,customer_id,status,reasons,exposure,credit_limit,overdue_beyond_grace) values($1,$2,$3,$4,'held','{overdue}',1,1,0)", [hold2, i.company, b.order, i.customer2]);
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  assert.equal((await one("select private.olo_job_gates($1,$2) g", [i.company, b.job])).g.gates.find(g => g.code === "commercial").state, "failed");
  if (ready.length) {
    assert.ok((await q("select resolved_at from notifications where notification_type='olo_ready_for_production' and related_entity_id=$1", [b.job])).every(x => x.resolved_at), "the ready announcement is withdrawn");
  }
  assert.equal(await state("credit_hold", hold2), "open", "and finance owns a credit-hold exception");
});

test("reliability: a failing exception evaluation never blocks the business change, is logged, and the next run records it once", async () => {
  const b = f.next();
  await f.db.exec(`alter function private.olo_evaluate_exceptions(uuid, text[]) rename to olo_evaluate_exceptions_ok;
    create function private.olo_evaluate_exceptions(p_company uuid, p_codes text[] default null) returns integer language plpgsql as $$ begin raise exception 'simulated outage'; end $$;`);
  try {
    await f.asOwnerFor(`insert into breakdown_logs(id,company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status,reported_by)
      values($1,$2,$3::text,$3::uuid,'extrusion_press',private.business_today(),now(),'Die stuck in container','open',$4)`, [b, i.company, P1, i.production], i.production);
    assert.ok(await one("select 1 x from breakdown_logs where id=$1", [b]), "the breakdown is recorded despite the failure");
  } finally {
    await f.db.exec("drop function private.olo_evaluate_exceptions(uuid, text[]); alter function private.olo_evaluate_exceptions_ok(uuid, text[]) rename to olo_evaluate_exceptions;");
  }
  const logged = await q("select source, message from olo_engine_errors where message like '%simulated outage%'");
  await f.seed("delete from olo_engine_errors");
  assert.ok(logged.length >= 1 && logged.every(x => x.source === "breakdown_logs:phase8"), "the failure is logged against the source change");
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  await q("select private.olo_run_all($1,'manual_check')", [i.company]);
  assert.equal((await one("select count(*)::int n from olo_exceptions where source_id=$1", [b])).n, 1, "the retry records it exactly once");
});

test("remaining sources: task-carried advance delay, billet shortage and partial delivery; quality complaint; certificate out of spec; missing bundle; die under maintenance", async () => {
  // The three remaining task kinds carry their exception: opened with the task, closed with its verification.
  const o = await f.order({ kg: 800 });
  for (const [kind, dept] of [["dispatch_clearance", "finance"], ["billet_shortage", "procurement"], ["delivery_discrepancy", "sales"]]) {
    await q("select private.olo_create_task($1,$2,$3,1,$4,null,$4,$5,'Synthetic source for the register','high','/tasks/orchestration',null)", [i.company, kind, dept, o.order, `P8 ${kind}`]);
  }
  for (const [kind, code, dept] of [["dispatch_clearance", "advance_payment_delay", "finance"], ["billet_shortage", "billet_shortage", "procurement"], ["delivery_discrepancy", "partial_customer_delivery", "sales"]]) {
    const t = await one("select * from tasks where workflow_kind=$1 and workflow_source_id=$2", [kind, o.order]);
    const e = await ex(code, t.id);
    assert.deepEqual([e?.status, e?.owner_department, e?.task_id, new Date(e?.due_at).getTime()], ["open", dept, t.id, new Date(t.workflow_due_at).getTime()], `${code} follows its task`);
    await q("select private.olo_close_task(t, false, 'Withdrawn: the order moved to credit terms', '{}') from tasks t where t.id=$1", [t.id]);
    assert.equal(await state(code, t.id), "withdrawn");
  }
  assert.equal((await ex("advance_payment_delay", (await one("select id from tasks where workflow_kind='dispatch_clearance' and workflow_source_id=$1", [o.order])).id)).resolution,
    "Withdrawn: the order moved to credit terms");

  // A quality complaint is a customer material rejection; a commercial one is not.
  const a = await packed({ tags: ["P8-R1"] });
  const d = await ship(a.order, ["P8-R1"]);
  await deliver(d);
  const cq = f.next(), cm = f.next();
  await f.call("customer_complaint_command", "log", { id: cq, order_id: a.order, dispatch_id: d, category: "surface_finish", severity: "high", description: "Streaks on anodized face of all shutters" }, i.sales);
  await f.call("customer_complaint_command", "log", { id: cm, order_id: a.order, category: "commercial", severity: "low", description: "Freight charged twice on the invoice" }, i.sales);
  let e = await ex("customer_material_rejection", cq);
  assert.deepEqual([e.status, e.severity, e.owner_department, e.dispatch_id], ["open", "high", "quality", d]);
  assert.equal(await ex("customer_material_rejection", cm), undefined);
  await f.call("customer_complaint_command", "reject", { complaint_id: cq, note: "Customer's own storage damage, confirmed at site visit" }, i.factory);
  assert.equal(await state("customer_material_rejection", cq), "withdrawn");

  // An out-of-specification mill certificate, then a QA concession on its receipt.
  const po = f.next(), pol = f.next(), rc = f.next(), rl = f.next(), cert = f.next();
  await f.seed(`insert into purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,status,idempotency_key,request_hash,created_by,updated_by) values($1,$2,$3,'Jindal Billets','PO-P8-03',private.business_today(),'open',$1,'h',$4,$4)`, [po, i.company, i.vendor, i.owner]);
  await f.seed(`insert into purchase_order_lines(id,company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent) values($1,$2,$3,1,'6063 billet 7 inch','7 x 800 mm','kg',3000,240,18)`, [pol, i.company, po]);
  await f.seed("insert into purchase_receipts(id,company_id,purchase_order_id,receipt_date,idempotency_key,request_hash,created_by) values($1,$2,$3,private.business_today(),$1,'h',$4)", [rc, i.company, po, i.inventory]);
  await f.seed("insert into purchase_receipt_lines(id,company_id,receipt_id,purchase_order_id,purchase_order_line_id,received_quantity,accepted_quantity,rejected_quantity,held_quantity) values($1,$2,$3,$4,$5,3000,0,0,3000)", [rl, i.company, rc, po, pol]);
  await f.seed(`insert into billet_certificates(id,company_id,receipt_line_id,file_name,storage_path,file_sha256,source_kind,heat_number,alloy,spec_result,status,uploaded_by,confirmed_by,confirmed_at)
    values($1,$2,$3,'mtc.pdf','certificates/h-7781/mtc.pdf',$4,'pdf_text','H-7781','6063','out_of_spec','confirmed',$5,$5,now())`, [cert, i.company, rl, "b".repeat(64), i.quality]);
  await ev(["billet_qa_rejection"]);
  e = await ex("billet_qa_rejection", cert);
  assert.deepEqual([e.status, e.source_type], ["open", "billet_certificate"]);
  assert.match(e.summary, /heat H-7781 \(alloy 6063\) is out of spec/);
  await f.seed("insert into incoming_dispositions(company_id,receipt_line_id,disposition,quantity,certificate_ref,evidence,decided_by,decided_role) values($1,$2,'concession',3000,'H-7781','Mg 0.44 vs 0.45 min; accepted for mill-finish orders only',$3,'quality')", [i.company, rl, i.quality]);
  await ev(["billet_qa_rejection"]);
  assert.equal(await state("billet_qa_rejection", cert), "resolved");

  // A bundle missing on a transfer closed short stays a discrepancy until found and sent again.
  const loc = f.next(), t1 = f.next(), t2 = f.next(), fb = f.next();
  const bundle = (await one("select id from prepared_physical_bundles where bundle_number='P8-R1'")).id;
  await f.seed("insert into inventory_locations(id,company_id,location_code,location_name,location_type,is_active) values($1,$2,'FG-1','FG bay 1','warehouse',true)", [loc, i.company]);
  await f.seed("insert into fg_transfers(id,company_id,transfer_number,to_location_id,bundle_count,net_kg,sent_by,sent_at,status,closed_at,close_note) values($1,$2,'FGT-P8-1',$3,1,114,$4,now()-interval '1 day','closed_short',now(),'One bundle not found at the bay')",
    [t1, i.company, loc, i.production]);
  await f.seed("insert into fg_transfer_bundles(id,company_id,transfer_id,bundle_id,order_id,net_kg,state) values($1,$2,$3,$4,$5,114,'missing')", [fb, i.company, t1, bundle, a.order]);
  await f.seed("update prepared_physical_bundles set dispatch_id=null where id=$1", [bundle]);
  await ev(["inventory_discrepancy"]);
  assert.equal(await state("inventory_discrepancy", fb), "open");
  await f.seed("insert into fg_transfers(id,company_id,transfer_number,to_location_id,bundle_count,net_kg,sent_by,sent_at,status) values($1,$2,'FGT-P8-2',$3,1,114,$4,now(),'in_transit')", [t2, i.company, loc, i.production]);
  await f.seed("insert into fg_transfer_bundles(company_id,transfer_id,bundle_id,order_id,net_kg,state) values($1,$2,$3,$4,114,'sent')", [i.company, t2, bundle, a.order]);
  await ev(["inventory_discrepancy"]);
  assert.equal(await state("inventory_discrepancy", fb), "resolved");

  // A refused bundle's record keeps reading its dispatch after the material comes back (it is not a vanished source).
  const r2 = await packed({ tags: ["P8-RR1"] });
  const d2 = await ship(r2.order, ["P8-RR1"]);
  await deliver(d2);
  const [lr] = await lines(d2);
  await f.asOwnerFor("insert into delivery_dispositions(company_id,dispatch_id,packing_list_item_id,disposition,quantity_kg,receiver_name,evidence,owner_id,recorded_by) values($1,$2,$3,'refused',114,'Mr Sharma','Wrong length, refused at unloading',$4,$4)",
    [i.company, d2, lr.id, i.sales], i.sales);
  assert.equal(await state("customer_material_rejection", d2), "open");
  await f.seed("update dispatches set delivery_status='returned' where id=$1", [d2]);
  await ev(["customer_material_rejection"]);
  e = await ex("customer_material_rejection", d2);
  assert.deepEqual([e.status, e.source_missing_at], ["open", null]);

  // A die under maintenance while a job waits for it.
  await plannedJob({ kg: 800 });
  await f.seed("update dies set die_status='under_maintenance' where id=$1", [i.die]);
  await ev(["die_maintenance_required"]);
  e = await ex("die_maintenance_required", i.die);
  assert.deepEqual([e.status, e.source_type, e.affected_count], ["open", "die", 1]);
  await f.seed("update dies set die_status='active' where id=$1", [i.die]);
  await ev(["die_maintenance_required"]);
  assert.equal((await ex("die_maintenance_required", i.die)).resolution, "Resolved: the die is active again");
});

test("acceptance: a completed run keeps its die, press, profile and billet references (directive test 22)", async () => {
  const a = await f.order({ kg: 800 });
  const job = await f.readyJob({ order: a.order, line: a.line, kg: 800, approvedKg: 800, packagedKg: 0 });
  const billet = f.next();
  await f.seed("update production_jobs set die_id=$2, machine_id=$3 where id=$1", [job, i.die, P1]);
  await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,source_type,order_id,production_job_id)
    values($1,$2,$3,'FB-P8-9',9,7,178,800,'6063','O',60,'consumed','in_house',$4,$5)`, [billet, i.company, FB, a.order, job]);
  for (const sql of ["update production_jobs set die_id=null where id=$1", "update production_jobs set machine_id=null where id=$1", "update production_jobs set profile_id=null where id=$1"]) {
    await assert.rejects(() => f.raw(sql, [job]), /Completed production job evidence is immutable|physical or inspection history/);
  }
  await assert.rejects(() => f.raw("update foundry_billets set production_job_id=null where id=$1", [billet]));
  const kept = await one("select die_id, machine_id from production_jobs where id=$1", [job]);
  assert.deepEqual([kept.die_id, kept.machine_id], [i.die, P1]);
  assert.equal((await one("select production_job_id from foundry_billets where id=$1", [billet])).production_job_id, job);
});
