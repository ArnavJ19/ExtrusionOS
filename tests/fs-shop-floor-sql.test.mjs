import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Shop floor operation and safety (migration 20261128100000): operator PIN and badge (FS-33), the offline queue and
// supervisor conflict list (FS-34), the bilingual choice (FS-35), help calls with response times (FS-59), incidents,
// permits to work, daily checklists and PPE (FS-60), photo and voice notes (FS-87). Expected values worked out by hand.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const PRESS = "0f5f0000-0000-4000-8000-000000000001", PRESS2 = "0f5f0000-0000-4000-8000-000000000002", FOREIGN_PRESS = "0f5f0000-0000-4000-8000-000000000003";
const fl = (command, payload = {}, actor = i.production) => f.call("ap_floor", command, payload, actor);
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const denied = e => e.code === "42501";
const says = text => e => e.message.includes(text);
const uuid = () => crypto.randomUUID();

async function presses() {
  await f.seed(`insert into machines(id,company_id,machine_name,machine_type,status,is_active) values
    ($1,$4,'Press 1 (1460 T)','extrusion_press','active',true),($2,$4,'Press 2 (1100 T)','extrusion_press','active',true),($3,$5,'Other press','extrusion_press','active',true)`,
    [PRESS, PRESS2, FOREIGN_PRESS, i.company, i.foreignCompany]);
}

test("operator PIN: trivial PINs refused, five wrong PINs lock it, a right PIN gives a token that names the operator on a help call", async () => {
  await presses();
  await assert.rejects(fl("pin_set", { pin: "1111" }, i.backup), says("harder to guess"));
  await assert.rejects(fl("pin_set", { pin: "123456" }, i.backup), says("harder to guess"));
  await assert.rejects(fl("pin_set", { pin: "12a4" }, i.backup), says("4 to 6 digits"));
  assert.deepEqual(await fl("pin_set", { pin: "4826" }, i.backup), { has_pin: true });
  const stored = await one("select pin_hash from floor_operator_pins where user_id=$1", [i.backup]);
  assert.ok(stored.pin_hash.startsWith("$2"), "the PIN is stored as a bcrypt hash, never as digits");
  // The shared tablet is signed in as the production account; the backup operator enters their PIN on it.
  for (let n = 1; n <= 4; n++) {
    const wrong = await fl("operator_verify", { user_id: i.backup, pin: "0000" });
    assert.equal(wrong.verified, false); assert.equal(wrong.attempts_left, 5 - n);
  }
  const locked = await fl("operator_verify", { user_id: i.backup, pin: "0000" });
  assert.equal(locked.verified, false); assert.ok(locked.locked_until);
  await assert.rejects(fl("operator_verify", { user_id: i.backup, pin: "4826" }), says("Too many wrong PINs"));
  await f.seed("update floor_operator_pins set locked_until=now()-interval '1 second' where user_id=$1", [i.backup]);
  const ok = await fl("operator_verify", { user_id: i.backup, pin: "4826" });
  assert.equal(ok.verified, true); assert.equal(ok.name, "Fixture backup");
  const call = await fl("help_raise", { request_id: uuid(), department: "maintenance", station: "press", machine_id: PRESS, operator_token: ok.token });
  assert.equal(call.operator, "Fixture backup");
  const row = await one("select raised_by, operator_id from floor_help_calls where id=$1", [call.id]);
  assert.deepEqual(row, { raised_by: i.production, operator_id: i.backup }, "the signed-in tablet and the operator are both kept");
  // The token belongs to this tablet session: another signed-in account cannot use it, and an ended token stops working.
  await assert.rejects(fl("help_raise", { request_id: uuid(), department: "quality", station: "press", machine_id: PRESS, operator_token: ok.token }, i.productionManager), says("PIN has expired"));
  await fl("operator_end", { operator_token: ok.token });
  await assert.rejects(fl("help_raise", { request_id: uuid(), department: "quality", station: "press", machine_id: PRESS, operator_token: ok.token }), says("PIN has expired"));
});

test("badges: only supervisors issue them; a badge plus PIN (or a badge alone when no PIN is set) identifies the holder", async () => {
  await assert.rejects(fl("badge_issue", { user_id: i.backup }, i.production), denied);
  const badge = await fl("badge_issue", { user_id: i.backup }, i.factory);
  assert.match(badge.badge_code, /^OP-[A-Z0-9]{10}$/);
  const alone = await fl("operator_verify", { badge_code: badge.badge_code.toLowerCase() });
  assert.equal(alone.verified, true); assert.equal(alone.operator_id, i.backup);
  await fl("pin_set", { pin: "5831" }, i.backup);
  const needsPin = await fl("operator_verify", { badge_code: badge.badge_code });
  assert.equal(needsPin.verified, false, "once a PIN is set the badge needs it too");
  assert.equal((await fl("operator_verify", { badge_code: badge.badge_code, pin: "5831" })).verified, true);
  await assert.rejects(fl("operator_verify", { badge_code: "OP-AAAAAAAAAA" }), says("not recognised"));
  // A badge from this company means nothing to the other company's tablet.
  await assert.rejects(f.call("ap_floor", "operator_verify", { badge_code: badge.badge_code }, i.foreign), says("not recognised"));
});

test("help call: notifies the department roles, a second press returns the waiting call, ack and resolve are timed and checked", async () => {
  await presses();
  const req = uuid();
  const call = await fl("help_raise", { request_id: req, department: "maintenance", station: "press", machine_id: PRESS, note: "Container seal leaking" });
  assert.equal(call.status, "open"); assert.match(call.call_number, /^HC-/); assert.equal(call.machine_name, "Press 1 (1460 T)");
  const notes = await rows("select recipient_role, severity, action_link from notifications where related_entity_id=$1 order by recipient_role", [call.id]);
  assert.deepEqual(notes.map(n => n.recipient_role), ["factory_manager", "production_manager"]);
  assert.equal(notes[0].severity, "warning"); assert.equal(notes[0].action_link, "/floor/help");
  assert.equal((await fl("help_raise", { request_id: req, department: "maintenance", station: "press", machine_id: PRESS })).replayed, true, "the same entry sent twice is recorded once");
  const again = await fl("help_raise", { request_id: uuid(), department: "maintenance", station: "press", machine_id: PRESS });
  assert.equal(again.already_open, true); assert.equal(again.id, call.id);
  assert.equal((await one("select count(*)::int n from notifications where related_entity_id=$1", [call.id])).n, 2, "nobody is paged twice");
  // A different press or department is a separate call.
  assert.notEqual((await fl("help_raise", { request_id: uuid(), department: "maintenance", station: "press", machine_id: PRESS2 })).id, call.id);
  await assert.rejects(fl("help_raise", { request_id: uuid(), department: "canteen", station: "press" }), says("Choose who to call"));
  await assert.rejects(fl("help_raise", { request_id: uuid(), department: "quality", station: "press", machine_id: FOREIGN_PRESS }), says("machine was not found"));
  // Sales cannot answer maintenance; quality cannot either.
  await assert.rejects(fl("help_ack", { id: call.id }, i.sales), says("maintenance team"));
  await assert.rejects(fl("help_ack", { id: call.id }, i.quality), says("maintenance team"));
  await f.seed("update floor_help_calls set raised_at=now()-interval '12 minutes' where id=$1", [call.id]);
  const acked = await fl("help_ack", { id: call.id }, i.factory);
  assert.equal(acked.status, "acknowledged"); assert.equal(acked.acknowledged_by, "Fixture factory");
  assert.ok(acked.ack_minutes >= 11.9 && acked.ack_minutes <= 12.5, `ack after about 12 minutes, got ${acked.ack_minutes}`);
  await assert.rejects(fl("help_ack", { id: call.id }, i.factory), says("already acknowledged"));
  await assert.rejects(fl("help_resolve", { id: call.id }, i.factory), says("What was done is required"));
  const done = await fl("help_resolve", { id: call.id, resolution: "Seal replaced, press running" }, i.productionManager);
  assert.equal(done.status, "resolved");
  assert.equal((await one("select count(*)::int n from notifications where related_entity_id=$1 and condition_key like 'fsf:help:%' and resolved_at is null", [call.id])).n, 0, "the page is cleared");
  const back = await one("select recipient_user_id, severity from notifications where condition_key like 'fsf:help-closed:%' and related_entity_id=$1", [call.id]);
  assert.deepEqual(back, { recipient_user_id: i.production, severity: "success" }, "the caller hears it is closed");
  // A new call on the same press can be raised now.
  assert.notEqual((await fl("help_raise", { request_id: uuid(), department: "maintenance", station: "press", machine_id: PRESS })).id, call.id);
});

test("help call routing: named people are paged instead of the roles and may answer; cancel by the caller", async () => {
  await presses();
  await assert.rejects(fl("help_route_set", { department: "die_shop", user_ids: [i.backup] }, i.productionManager), denied);
  await fl("help_route_set", { department: "die_shop", user_ids: [i.backup] }, i.factory);
  const routes = await fl("help_routes", {}, i.viewer);
  assert.deepEqual(routes.routes.find(r => r.department === "die_shop").people.map(p => p.name), ["Fixture backup"]);
  const call = await fl("help_raise", { request_id: uuid(), department: "die_shop", station: "press", machine_id: PRESS });
  const notes = await rows("select recipient_user_id, recipient_role from notifications where related_entity_id=$1", [call.id]);
  assert.deepEqual(notes, [{ recipient_user_id: i.backup, recipient_role: null }]);
  // backup has the production role (not a die shop role) but is routed, so may answer.
  assert.equal((await fl("help_ack", { id: call.id }, i.backup)).status, "acknowledged");
  await assert.rejects(fl("help_cancel", { id: call.id, reason: "wrong" }, i.dispatchUser), says("Only the person who called"));
  const cancelled = await fl("help_cancel", { id: call.id, reason: "Die changed already" });
  assert.equal(cancelled.status, "cancelled");
});

test("help report: response and resolution minutes by department leave cancelled calls out", async () => {
  await presses();
  const mk = async (dept, machine, raisedAgo, ackAfter, resolveAfter, status) => {
    const c = await fl("help_raise", { request_id: uuid(), department: dept, station: "press", machine_id: machine });
    await f.seed(`update floor_help_calls set raised_at=now()-make_interval(mins=>$2), acknowledged_at=case when $3::int is null then null else now()-make_interval(mins=>$2)+make_interval(mins=>$3) end,
      resolved_at=case when $4::int is null then null else now()-make_interval(mins=>$2)+make_interval(mins=>$4) end, status=$5,
      resolution=case when $5='resolved' then 'done' end, cancelled_at=case when $5='cancelled' then now() end, cancel_reason=case when $5='cancelled' then 'not needed' end where id=$1`,
      [c.id, raisedAgo, ackAfter, resolveAfter, status]);
  };
  await mk("maintenance", PRESS, 120, 4, 30, "resolved");
  await mk("maintenance", PRESS2, 100, 10, 50, "resolved");
  await mk("quality", PRESS, 90, 2, 12, "resolved");
  await mk("quality", PRESS2, 60, null, null, "cancelled");
  const r = await fl("help_report", { days: 7 }, i.viewer);
  const m = r.departments.find(d => d.department === "maintenance"), q = r.departments.find(d => d.department === "quality");
  assert.equal(m.calls, 2); assert.equal(Number(m.avg_ack_minutes), 7); assert.equal(Number(m.median_ack_minutes), 7); assert.equal(Number(m.avg_resolve_minutes), 40);
  assert.equal(Number(m.acked_within_5_pct), 50);
  assert.equal(q.calls, 1, "the cancelled call is left out"); assert.equal(Number(q.avg_resolve_minutes), 12); assert.equal(Number(q.acked_within_5_pct), 100);
  const hist = await fl("help_history", { sort: "slowest" }, i.viewer);
  assert.equal(hist.total_count, 4); assert.equal(hist.rows[0].resolve_minutes === null || hist.rows[0].status === "cancelled" ? true : hist.rows[0].resolve_minutes >= 40, true);
  assert.equal((await fl("help_history", { department: "quality", status: "resolved" }, i.viewer)).total_count, 1);
});

test("incidents: report in under a minute, investigation, corrective action through the task engine, closure only when actions are done", async () => {
  await presses();
  await assert.rejects(fl("incident_report", { request_id: uuid(), kind: "injury", severity: "high", area: "Press 1", description: "Hand burn while changing die" }), says("Name the injured person"));
  await assert.rejects(fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "low", area: "Yard", description: "Forklift reversed without horn", occurred_at: new Date(Date.now() + 3600e3).toISOString() }), says("future"));
  await assert.rejects(fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "low", area: "Yard", description: "short" }), says("What happened must be 10"));
  await assert.rejects(fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "low", area: "Yard", description: "Forklift reversed" }, i.viewer), denied);
  const s = await fl("incident_report", { request_id: uuid(), kind: "first_aid", severity: "high", area: "Press 1 die oven", machine_id: PRESS,
    description: "Operator touched hot die bolster without heat gloves", injured_person: "Ramesh K", immediate_action: "Burn gel applied" });
  assert.match(s.incident_number, /^SAF-/); assert.equal(s.status, "reported");
  const alerts = await rows("select recipient_role, severity from notifications where related_entity_id=$1 order by recipient_role", [s.id]);
  assert.deepEqual(alerts.map(a => a.recipient_role), ["admin", "factory_manager", "owner"]); assert.equal(alerts[0].severity, "critical");
  await assert.rejects(fl("incident_investigate", { id: s.id, root_cause_category: "ppe", root_cause: "Heat gloves not at the die oven" }, i.production), denied);
  await assert.rejects(fl("incident_close", { id: s.id, closure_note: "Closed after review" }, i.factory), says("root cause"));
  const inv = await fl("incident_investigate", { id: s.id, root_cause_category: "ppe", root_cause: "Heat gloves kept in the store, not at the die oven" }, i.factory);
  assert.equal(inv.status, "investigating");
  await assert.rejects(fl("incident_close", { id: s.id, closure_note: "Nothing more to do here" }, i.factory), says("completed corrective action"));
  const act = await fl("incident_action", { id: s.id, title: "Mount glove rack at each die oven", assigned_to: i.productionManager, due_date: new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 10) }, i.factory);
  const task = await one("select task_type, priority, status, related_entity_type, related_entity_id, assigned_to from tasks where id=$1", [act.task_id]);
  assert.deepEqual(task, { task_type: "safety_action", priority: "high", status: "open", related_entity_type: "safety_incidents", related_entity_id: s.id, assigned_to: i.productionManager });
  assert.equal(act.incident.status, "action_open");
  await assert.rejects(fl("incident_close", { id: s.id, closure_note: "Glove racks fitted" }, i.factory), says("Finish or cancel every corrective action"));
  await f.raw("update tasks set status='completed', completed_at=now() where id=$1", [act.task_id]);
  const closed = await fl("incident_close", { id: s.id, closure_note: "Glove racks fitted at both die ovens; toolbox talk held" }, i.factory);
  assert.equal(closed.status, "closed");
  const got = await fl("incident_get", { id: s.id }, i.viewer);
  assert.equal(got.actions.length, 1); assert.equal(got.actions[0].status, "completed"); assert.equal(got.can_manage, false);
  // The other company sees nothing.
  await assert.rejects(f.call("ap_floor", "incident_get", { id: s.id }, i.foreign), says("not found"));
  await assert.rejects(f.call("ap_floor", "incidents", {}, i.dealer), denied);
});

test("days since the last recordable incident ignore near-misses; overview groups open incidents by status", async () => {
  const near = await fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "medium", area: "Furnace", description: "Wet scrap nearly charged into the furnace" });
  let wall = await fl("wall", {}, i.viewer);
  assert.equal(wall.days_since_incident, null, "no recordable incident yet"); assert.equal(wall.near_miss_30d, 1);
  const fire = await fl("incident_report", { request_id: uuid(), kind: "fire", severity: "medium", area: "Ageing oven", description: "Small fire in cardboard near the ageing oven" });
  await f.seed("update safety_incidents set occurred_at=now()-interval '9 days' where id=$1", [fire.id]);
  wall = await fl("wall", {}, i.viewer);
  assert.equal(wall.days_since_incident, 9);
  const o = await fl("safety_overview", {}, i.viewer);
  assert.deepEqual(o.by_status.map(b => [b.status, b.count]), [["reported", 2], ["investigating", 0], ["action_open", 0]]);
  assert.equal(o.incidents_30d, 1); assert.equal(o.near_miss_30d, 1);
  const list = await fl("incidents", { kind: "near_miss" }, i.viewer);
  assert.deepEqual(list.rows.map(r => r.id), [near.id]);
  assert.equal((await fl("incidents", { search: "cardboard" }, i.viewer)).total_count, 1);
});

test("permits to work: a different supervisor issues after every precaution, the worker signs on, a supervisor signs off", async () => {
  await presses();
  const start = new Date(Date.now() + 60e3), end = new Date(Date.now() + 4 * 3600e3);
  const base = { permit_type: "hot_work", area: "Press 1 container", machine_id: PRESS, work_description: "Weld crack on container housing bracket", workers: ["Suresh (welder)", "Ajay"],
    valid_from: start.toISOString(), valid_until: end.toISOString() };
  await assert.rejects(fl("permit_request", { ...base, valid_until: new Date(start.getTime() + 13 * 3600e3).toISOString() }), says("at most 12 hours"));
  await assert.rejects(fl("permit_request", { ...base, permit_type: "electrical_isolation" }), says("Isolation points is required"));
  await assert.rejects(fl("permit_request", { ...base, permit_type: "confined_space" }), says("Gas test reading is required"));
  await assert.rejects(fl("permit_request", { ...base, precautions: { oxygen_ok: true } }), says("Invalid request"));
  const pr = await fl("permit_request", base, i.productionManager);
  assert.match(pr.permit_number, /^PTW-/); assert.equal(pr.status, "requested");
  await assert.rejects(fl("permit_issue", { id: pr.id }, i.productionManager), says("other than the person"));
  await assert.rejects(fl("permit_issue", { id: pr.id, precautions: { combustibles_cleared: true } }, i.factory), says("Confirm every precaution"));
  await assert.rejects(fl("permit_issue", { id: pr.id }, i.production), denied);
  const all = { combustibles_cleared: true, extinguisher_ready: true, fire_watch_named: true, cylinders_secured: true, sparks_screened: true };
  const issued = await fl("permit_issue", { id: pr.id, precautions: all }, i.factory);
  assert.equal(issued.status, "issued"); assert.equal(issued.issued_by, "Fixture factory");
  await assert.rejects(fl("permit_sign_on", { id: pr.id }, i.factory), says("person doing the work signs on"));
  const on = await fl("permit_sign_on", { id: pr.id }, i.production);
  assert.equal(on.status, "active"); assert.equal(on.accepted_by, "Fixture production");
  await assert.rejects(fl("permit_close", { id: pr.id, note: "Area safe" }, i.production), denied);
  const off = await fl("permit_close", { id: pr.id, note: "Weld done, area checked after 30 min fire watch" }, i.factory);
  assert.equal(off.status, "closed");
  const live = await fl("permits", { status: "live" }, i.viewer);
  assert.equal(live.total_count, 0);
  // An expired issued permit is shown as expired and cannot be signed on.
  const late = await fl("permit_request", { ...base, area: "Press 2" }, i.production);
  await fl("permit_issue", { id: late.id, precautions: all }, i.factory);
  await f.seed("update safety_permits set valid_from=now()-interval '5 hours', valid_until=now()-interval '1 minute' where id=$1", [late.id]);
  assert.equal((await fl("permit_get", { id: late.id }, i.viewer)).expired, true);
  await assert.rejects(fl("permit_sign_on", { id: late.id }, i.production), says("expired"));
});

test("daily checklists: one per press per day, a failed furnace item raises an urgent task and a critical alert", async () => {
  await presses();
  const today = await fl("checklist_today", {}, i.production);
  assert.deepEqual(today.checks.map(x => [x.code, x.machine_name]), [["furnace_daily", ""], ["press_daily", "Press 1 (1460 T)"], ["press_daily", "Press 2 (1100 T)"], ["area_daily", ""]].map(([c, m]) => [c, m || null]));
  const furnace = today.checks.find(x => x.code === "furnace_daily");
  const tpl = (await fl("checklist_templates", {}, i.production)).templates.find(t => t.code === "furnace_daily");
  const ok = Object.fromEntries(tpl.items.map(it => [it.key, "ok"]));
  await assert.rejects(fl("checklist_submit", { request_id: uuid(), template_id: furnace.template_id, answers: { charge_dry: "ok" } }), says("Answer every item"));
  await assert.rejects(fl("checklist_submit", { request_id: uuid(), template_id: furnace.template_id, answers: { ...ok, charge_dry: "not_ok" } }), says("Say what is wrong"));
  const req = uuid();
  const run = await fl("checklist_submit", { request_id: req, template_id: furnace.template_id, answers: { ...ok, charge_dry: "not_ok" }, notes: { charge_dry: "Rain water in the scrap bin" } });
  assert.equal(run.failed_count, 1); assert.ok(run.task_id);
  const task = await one("select task_type, priority, related_entity_type, title from tasks where id=$1", [run.task_id]);
  assert.equal(task.task_type, "safety_check"); assert.equal(task.priority, "urgent"); assert.equal(task.related_entity_type, "safety_checklist_runs");
  const alert = await one("select severity, body from notifications where related_entity_id=$1 and recipient_role='factory_manager'", [run.id]);
  assert.equal(alert.severity, "critical"); assert.match(alert.body, /Do not charge the furnace/);
  assert.equal((await fl("checklist_submit", { request_id: req, template_id: furnace.template_id, answers: ok })).replayed, true);
  await assert.rejects(fl("checklist_submit", { request_id: uuid(), template_id: furnace.template_id, answers: ok }), says("already done today"));
  const press = today.checks.find(x => x.code === "press_daily");
  const ptpl = (await fl("checklist_templates", {}, i.production)).templates.find(t => t.code === "press_daily");
  await assert.rejects(fl("checklist_submit", { request_id: uuid(), template_id: press.template_id, answers: Object.fromEntries(ptpl.items.map(it => [it.key, "ok"])) }), says("Choose a record for machine id"));
  const pr = await fl("checklist_submit", { request_id: uuid(), template_id: press.template_id, machine_id: PRESS, answers: Object.fromEntries(ptpl.items.map(it => [it.key, "ok"])) });
  assert.equal(pr.failed_count, 0); assert.equal(pr.task_id, null);
  const after = await fl("checklist_today", {}, i.viewer);
  assert.deepEqual(after.checks.map(x => !!x.run), [true, true, false, false]);
  assert.equal((await fl("checklist_runs", { failed_only: true }, i.viewer)).total_count, 1);
});

test("PPE register: stores and supervisors issue, others cannot; items due for replacement are flagged", async () => {
  await assert.rejects(fl("ppe_issue", { employee_name: "Ramesh K", item: "heat_gloves" }, i.production), denied);
  await fl("ppe_issue", { employee_name: "Ramesh K", item: "heat_gloves", size: "L", quantity: 2, replace_after_days: 5 }, i.inventory);
  await fl("ppe_issue", { employee_user_id: i.backup, item: "safety_shoes", size: "9", replace_after_days: 365 }, i.factory);
  await assert.rejects(fl("ppe_issue", { employee_name: "Ajay", item: "other" }, i.factory), says("Item is required"));
  const due = await fl("ppe_list", { due_only: true }, i.quality);
  assert.deepEqual(due.rows.map(r => [r.employee_name, r.item, r.quantity]), [["Ramesh K", "heat_gloves", 2]]);
  const all = await fl("ppe_list", {}, i.factory);
  assert.equal(all.total_count, 2); assert.equal(all.rows.find(r => r.item === "safety_shoes").employee_name, "Fixture backup");
  await fl("ppe_return", { id: due.rows[0].id, condition: "worn_out" }, i.inventory);
  assert.equal((await fl("ppe_list", { due_only: true }, i.factory)).total_count, 0);
  await assert.rejects(fl("ppe_list", {}, i.sales), denied);
});

test("photo and voice notes: the stored object must exist in the company folder of the record, with a matching type and size", async () => {
  const s = await fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "low", area: "Saw", description: "Profile slipped off the saw table" });
  const photoPath = `${i.company}/safety_incident/${s.id}/${uuid()}.jpg`;
  await assert.rejects(fl("add_media", { parent_kind: "safety_incident", parent_id: s.id, kind: "photo", storage_path: photoPath, mime_type: "image/jpeg", size_bytes: 120000 }), says("not found. Upload it again"));
  await f.db.query("insert into storage.objects(bucket_id,name) values('floor-media',$1)", [photoPath]);
  const added = await fl("add_media", { parent_kind: "safety_incident", parent_id: s.id, kind: "photo", storage_path: photoPath, mime_type: "image/jpeg", size_bytes: 120000 });
  assert.equal(added.media.length, 1);
  const voicePath = `${i.company}/safety_incident/${s.id}/${uuid()}.webm`;
  await f.db.query("insert into storage.objects(bucket_id,name) values('floor-media',$1)", [voicePath]);
  await assert.rejects(fl("add_media", { parent_kind: "safety_incident", parent_id: s.id, kind: "voice", storage_path: voicePath, mime_type: "image/jpeg", size_bytes: 9000, duration_seconds: 12 }), says("voice notes WEBM"));
  await assert.rejects(fl("add_media", { parent_kind: "safety_incident", parent_id: s.id, kind: "voice", storage_path: voicePath, mime_type: "audio/webm", size_bytes: 9000 }), says("1 to 120 seconds"));
  await fl("add_media", { parent_kind: "safety_incident", parent_id: s.id, kind: "voice", storage_path: voicePath, mime_type: "audio/webm", size_bytes: 9000, duration_seconds: 12 });
  const got = await fl("incident_get", { id: s.id }, i.viewer);
  assert.deepEqual(got.media.map(m => [m.kind, m.duration_seconds]), [["photo", null], ["voice", 12]]);
  // A path in another company's folder or under another record is refused.
  await assert.rejects(fl("add_media", { parent_kind: "safety_incident", parent_id: s.id, kind: "photo", storage_path: `${i.foreignCompany}/safety_incident/${s.id}/${uuid()}.jpg`, mime_type: "image/jpeg", size_bytes: 10 }), says("Upload the file again"));
  await assert.rejects(f.call("ap_floor", "media", { parent_kind: "safety_incident", parent_id: s.id }, i.foreign), says("not found"));
  // The bucket is private with the floor-media limits.
  const bucket = await one("select public, file_size_limit, allowed_mime_types from storage.buckets where id='floor-media'");
  assert.equal(bucket.public, false); assert.equal(Number(bucket.file_size_limit), 5242880); assert.ok(bucket.allowed_mime_types.includes("audio/webm"));
});

test("offline queue: help calls, incident reports and checklists send once; a refusal is listed to supervisors", async () => {
  await presses();
  const id = uuid(), inner = { request_id: uuid(), department: "material", station: "press", machine_id: PRESS };
  const sent = await f.call("ap_offline", "submit", { request_id: id, rpc: "ap_floor", command: "help_raise", payload: inner }, i.production);
  assert.equal(sent.state, "applied");
  const again = await f.call("ap_offline", "submit", { request_id: id, rpc: "ap_floor", command: "help_raise", payload: inner }, i.production);
  assert.equal(again.replayed, true);
  assert.equal((await one("select count(*)::int n from floor_help_calls where company_id=$1 and department='material'", [i.company])).n, 1);
  const bad = await f.call("ap_offline", "submit", { request_id: uuid(), rpc: "ap_floor", command: "incident_report",
    payload: { request_id: uuid(), kind: "injury", severity: "high", area: "Gate", description: "Driver fell from the truck bed" } }, i.dispatchUser);
  assert.equal(bad.state, "conflict"); assert.match(bad.message, /Name the injured person/);
  await assert.rejects(f.call("ap_offline", "submit", { request_id: uuid(), rpc: "ap_floor", command: "ppe_issue", payload: { employee_name: "X", item: "helmet" } }, i.production), says("cannot be sent from the offline queue"));
  await assert.rejects(fl("sync_conflicts", {}, i.production), denied);
  const list = await fl("sync_conflicts", {}, i.factory);
  assert.equal(list.open_count, 1); assert.equal(list.rows[0].person, "Fixture dispatch"); assert.equal(list.rows[0].command, "incident_report");
  await f.call("ap_offline", "resolve", { request_id: list.rows[0].request_id, resolution: "discarded" }, i.dispatchUser);
  assert.equal((await fl("sync_conflicts", {}, i.factory)).open_count, 0);
  assert.equal((await fl("sync_conflicts", { state: "resolved" }, i.factory)).rows[0].resolution, "discarded", "a discarded entry stays visible to the supervisor");
});

test("bilingual: the person's own language and show-both choice; wall and station reads for viewers, writes refused", async () => {
  assert.deepEqual(await f.call("ap_language", "get", {}, i.production), { language: "en", bilingual: false });
  await f.call("ap_language", "set", { language: "hi", bilingual: true }, i.production);
  assert.deepEqual(await f.call("ap_language", "get", {}, i.production), { language: "hi", bilingual: true });
  assert.deepEqual(await f.call("ap_language", "get", {}, i.backup), { language: "en", bilingual: false });
  await f.call("ap_language", "set", { language: "en" }, i.production);
  assert.deepEqual(await f.call("ap_language", "get", {}, i.production), { language: "en", bilingual: false });
  await presses();
  const st = await fl("stations", {}, i.viewer);
  assert.deepEqual(st.machines.map(m => m.name), ["Press 1 (1460 T)", "Press 2 (1100 T)"]);
  await assert.rejects(fl("help_raise", { request_id: uuid(), department: "quality", station: "qc_bench" }, i.viewer), denied);
  await assert.rejects(f.call("ap_floor", "wall", {}, i.dealer), denied);
  await assert.rejects(f.call("ap_floor", "wall", {}, i.inactive), denied);
});

test("live read policy: staff of the company read help calls and incidents directly (for Realtime); other companies and dealers read none; nobody writes directly", async () => {
  await presses();
  const call = await fl("help_raise", { request_id: uuid(), department: "maintenance", station: "press", machine_id: PRESS });
  await fl("incident_report", { request_id: uuid(), kind: "near_miss", severity: "low", area: "Yard", description: "Forklift reversed without horn" });
  assert.equal((await f.asUser("select count(*)::int n from floor_help_calls", [], i.viewer))[0].n, 1);
  assert.equal((await f.asUser("select count(*)::int n from safety_incidents", [], i.sales))[0].n, 1);
  assert.equal((await f.asUser("select count(*)::int n from floor_help_calls", [], i.foreign))[0].n, 0);
  assert.equal((await f.asUser("select count(*)::int n from floor_help_calls", [], i.dealer))[0].n, 0);
  await assert.rejects(f.asUser("update floor_help_calls set status='resolved' where id=$1", [call.id], i.factory), denied);
  await assert.rejects(f.asUser("select count(*) from floor_operator_pins", [], i.owner), denied);
  // Each entry made with an operator token keeps the operator signed in for another 15 minutes.
  await fl("pin_set", { pin: "4826" }, i.backup);
  const ok = await fl("operator_verify", { user_id: i.backup, pin: "4826" });
  await f.seed("update floor_operator_tokens set expires_at=now()+interval '1 minute' where token=$1", [ok.token]);
  await fl("help_raise", { request_id: uuid(), department: "quality", station: "press", machine_id: PRESS, operator_token: ok.token });
  const left = await one("select extract(epoch from expires_at-now())/60 m from floor_operator_tokens where token=$1", [ok.token]);
  assert.ok(Number(left.m) > 14, `token renewed, ${left.m} min left`);
});
