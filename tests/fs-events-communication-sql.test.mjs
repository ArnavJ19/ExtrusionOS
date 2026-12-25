import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";

// Events and communication (migration 20261129100000): the domain event outbox and its subscribers (FS-13), urgency
// levels, channels, quiet hours, escalation, digests and the monthly review (FS-86), channel fan-out for the delivery
// worker (FS-127), WhatsApp consent, inbound replies and approval buttons (FS-48), scheduled reports with permission at
// send time (FS-78). Expected values worked out by hand from the seeded rows.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => {
  await f.start();
  // Events the fixture's own seeding produced are not part of any scenario.
  await f.raw("delete from domain_events");
  await f.seed("update notifications set fanned_out_at = now() where fanned_out_at is null");
});
test.afterEach(async () => { await f.rollback(); });

const PRESS = "0fe50000-0000-4000-8000-000000000001", FOREIGN_PRESS = "0fe50000-0000-4000-8000-000000000002";
const comms = (command, payload = {}, actor = i.owner) => f.call("fs_comms", command, payload, actor);
const worker = async (command, payload = {}) => (await f.asService("select public.fs_comms_worker($1,$2) data", [command, payload]))[0].data;
const tick = () => worker("tick");
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const rows = async (sql, params = []) => (await f.db.query(sql, params)).rows;
const denied = e => e.code === "42501";
const says = text => e => e.message.includes(text);
const uuid = () => crypto.randomUUID();
const sha = text => createHash("sha256").update(text).digest("hex");
const P256 = "B".repeat(87), AUTH = "A".repeat(22);

async function press() {
  await f.seed(`insert into machines(id,company_id,machine_name,machine_type,status,is_active) values
    ($1,$3,'Press 1 (1460 T)','extrusion_press','active',true),($2,$4,'Other press','extrusion_press','active',true)`, [PRESS, FOREIGN_PRESS, i.company, i.foreignCompany]);
}
async function breakdown(id = f.next(), machine = PRESS, company = i.company) {
  await f.raw(`insert into breakdown_logs(id,company_id,machine_id,machine_type,issue_description,status,machine_ref_id,start_time,breakdown_date)
    values($1,$2,'P1','extrusion_press','Main cylinder seal leaking','open',$3,now(),private.business_today())`, [id, company, machine]);
  return id;
}
const events = (type) => rows("select * from domain_events where event_type=$1 order by occurred_at", [type]);
const deliveries = (event) => rows("select subscriber, state, attempts, result, last_error from domain_event_deliveries where event_id=$1 order by subscriber", [event]);
async function prefs(user, values) {
  const cols = Object.keys(values);
  await f.seed(`insert into notification_preferences(user_id,company_id,${cols.join(",")}) values($1,$2,${cols.map((_, n) => `$${n + 3}`).join(",")})
    on conflict (user_id) do update set ${cols.map(c => `${c}=excluded.${c}`).join(",")}`, [user, i.company, ...Object.values(values)]);
}
async function pushDevice(user) {
  await f.seed("insert into web_push_subscriptions(company_id,user_id,endpoint,p256dh,auth) values($1,$2,$3,$4,$5)", [i.company, user, `https://push.example.test/${uuid()}`, P256, AUTH]);
}

// ------------------------------------------------------------------------------------------------ FS-13 emission
test("events: each business change writes one event with a delivery per subscriber; repeats and unrelated updates add nothing", async () => {
  await press();
  const b = await breakdown();
  await f.raw("update breakdown_logs set root_cause='Seal worn' where id=$1", [b]);
  const [e] = await events("machine.breakdown");
  assert.equal((await events("machine.breakdown")).length, 1);
  assert.equal(e.entity_id, b); assert.equal(e.entity_label, "Press 1 (1460 T) breakdown");
  assert.match(e.summary, /^Press 1 \(1460 T\) stopped: Main cylinder seal leaking/);
  assert.deepEqual((await deliveries(e.id)).map(d => [d.subscriber, d.state]), [["analytics", "pending"], ["notifications", "pending"], ["schedule", "pending"], ["tasks", "pending"]]);

  // Quotation sent: once per revision.
  const q = await f.reviewQuote({ total: 25000 });
  await f.seed("update quotes set status='approved_for_sending' where id=$1", [q]);
  await f.raw("update quotes set status='sent' where id=$1", [q]);
  await f.raw("update quotes set notes='followed up' where id=$1", [q]);
  assert.equal((await events("quote.sent")).length, 1);
  assert.deepEqual((await deliveries((await events("quote.sent"))[0].id)).map(d => d.subscriber), ["analytics", "whatsapp"]);

  // Dispatch gated out, invoice issued, payment received; a refund is not a payment received.
  const o = await f.order({ kg: 570 });
  const dispatch = f.next();
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,vehicle_number,lr_number,transporter_name) values($1,$2,$3,'DC-EV-1',private.business_today(),'pending',570,'MH12AB1234','LR-77','VRL')",
    [dispatch, i.company, o.order]);
  await f.raw("update dispatches set transporter_name='VRL Logistics' where id=$1", [dispatch]);
  assert.equal((await events("dispatch.gated_out")).length, 0, "not yet out of the gate");
  await f.gateOut(dispatch);
  const [gate] = await events("dispatch.gated_out");
  assert.equal((await events("dispatch.gated_out")).length, 1);
  assert.equal(gate.payload.vehicle, "MH12AB1234"); assert.equal(gate.payload.customer_id, i.customer2);

  const inv = f.next();
  await f.raw(`insert into invoices(id,company_id,customer_id,order_id,invoice_number,invoice_date,due_date,status,subtotal,grand_total,amount_paid,issued_at,place_of_supply_state_code)
    values($1,$2,$3,$4,'OMX/EV/1',private.business_today(),private.business_today()+30,'sent',10000,11800,0,now(),'27')`, [inv, i.company, i.customer2, o.order]);
  assert.equal((await events("invoice.issued")).length, 1);
  await f.raw("insert into payments(id,company_id,invoice_id,amount,payment_method,payment_type,payment_status,reference_number) values($1,$2,$3,5000,'bank_transfer','RECEIPT','PAID','UTR-1')", [f.next(), i.company, inv]);
  await f.raw("insert into payments(id,company_id,invoice_id,amount,payment_method,payment_type,payment_status) values($1,$2,$3,100,'bank_transfer','REFUND','PAID')", [f.next(), i.company, inv]);
  const pay = await events("payment.received");
  const invNumber = (await one("select invoice_number from invoices where id=$1", [inv])).invoice_number;
  assert.equal(pay.length, 1); assert.equal(pay[0].payload.invoice_number, invNumber); assert.equal(pay[0].summary, `INR 5,000.00 received against invoice ${invNumber}`);

  // Inspection failed; a passed inspection is not an event. A die back from trial is ready.
  const job = await f.job({ kg: 400 });
  await f.raw("insert into quality_inspections(id,company_id,production_job_id,profile_id,inspection_date,quantity_checked_kg,status,batch_number,inspector_name) values($1,$2,$3,$4,private.business_today(),120,'approved','B-OK','R. Patil')", [f.next(), i.company, job, i.profile2]);
  await f.raw("insert into quality_inspections(id,company_id,production_job_id,profile_id,inspection_date,quantity_checked_kg,status,batch_number) values($1,$2,$3,$4,private.business_today(),80,'rejected','B-77')", [f.next(), i.company, job, i.profile2]);
  const failed = await events("inspection.failed");
  assert.equal(failed.length, 1); assert.equal(failed[0].entity_label, "Inspection batch B-77");
  const die = await f.die({ status: "trial" });
  await f.raw("update dies set die_status='active' where id=$1", [die]);
  assert.equal((await events("die.ready")).length, 1);
});

test("events: a failure to write an event is recorded and never blocks the business change", async () => {
  await press();
  await f.raw("alter table domain_events add constraint fs_test_block check (event_type <> 'machine.breakdown')");
  const b = await breakdown();
  assert.ok(await one("select id from breakdown_logs where id=$1", [b]), "the breakdown is saved");
  const err = await one("select source_table, source_id, error from domain_event_emit_errors where source_id=$1", [b]);
  assert.equal(err.source_table, "breakdown_logs"); assert.match(err.error, /fs_test_block/);
  const overview = await comms("events_overview", {}, i.factory);
  assert.equal(overview.emit_errors[0].source, "breakdown_logs");
});

test("scan: overdue invoices and dies due for nitriding raise one event per week / due date however often it runs", async () => {
  const inv = await f.invoice({ kg: 100, rate: 300 });
  await f.seed("update invoices set due_date=private.business_today()-12 where id=$1", [inv.invoice]);
  const die = await f.die({});
  await f.seed("insert into die_health_metrics(company_id,die_id,next_nitriding_due_date,kg_since_nitriding) values($1,$2,private.business_today()+1,8200)", [i.company, die]);
  await tick(); await tick();
  const overdue = await events("invoice.overdue");
  assert.equal(overdue.length, 1); assert.equal(overdue[0].payload.days_overdue, 12);
  assert.match(overdue[0].summary, /overdue 12 days: INR 35,400.00 due/);
  const nit = await events("die.due_for_nitriding");
  assert.equal(nit.length, 1);
  const task = await one("select title, priority, due_date::text due, task_type from tasks where domain_event_id=$1", [nit[0].id]);
  assert.equal(task.title, "Send for nitriding: Die " + (await one("select die_number from dies where id=$1", [die])).die_number);
  assert.equal(task.task_type, "event_followup");
});

// ------------------------------------------------------------------------------------------------ FS-13 subscribers
test("dispatcher: a breakdown becomes a task, act-now alerts, a re-plan task listing the work at risk, and a count; a second run changes nothing", async () => {
  await press();
  const pj = await f.plannedJob({ kg: 600 });
  await f.seed("update orders set expected_dispatch_date=private.business_today()+1 where id=$1", [pj.order]);
  await f.seed("update production_jobs set job_number='PJ-RISK-1' where id=$1", [pj.job]);
  await f.seed("insert into production_plan_slots(company_id,production_job_id,machine_id,planned_start_at,planned_end_at,status) values($1,$2,$3,now(),now()+interval '2 days','scheduled')", [i.company, pj.job, PRESS]);
  const b = await breakdown();
  const result = await tick();
  assert.ok(result.events.done >= 4, JSON.stringify(result));
  const [e] = await events("machine.breakdown");
  const d = await deliveries(e.id);
  assert.deepEqual(d.map(x => [x.subscriber, x.state]), [["analytics", "done"], ["notifications", "skipped"], ["schedule", "done"], ["tasks", "done"]]);
  const tasks = await rows("select title, priority, assigned_to, related_entity_type, related_entity_id, description from tasks where domain_event_id=$1 order by title", [e.id]);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].title, "Attend breakdown: Press 1 (1460 T) breakdown"); assert.equal(tasks[0].priority, "urgent");
  assert.equal(tasks[0].assigned_to, i.factory, "the factory manager is first in line for a breakdown");
  assert.equal(tasks[0].related_entity_id, b);
  assert.equal(tasks[1].title, "Re-plan work on Press 1 (1460 T)"); assert.equal(tasks[1].priority, "urgent");
  assert.deepEqual([tasks[1].related_entity_type, tasks[1].related_entity_id], ["machine", PRESS]);
  assert.match(tasks[1].description, /1 job\(s\) are planned on this press, 1 at risk of missing the promise: PJ-RISK-1/);
  // The order exception register already told both managers about this breakdown, so the event does not say it twice;
  // that alert is act-now (critical) and so goes to their phones and up the ladder like any other.
  const n = d.find(x => x.subscriber === "notifications").result;
  assert.equal(n.reason, "Already notified by another module"); assert.deepEqual(n.roles, ["factory_manager", "production_manager"]);
  const notes = await rows(`select n.recipient_role, n.urgency from notifications n join olo_exceptions x on x.id=n.related_entity_id where n.related_entity_type='olo_exception' and x.source_id=$1 and n.recipient_role in ('factory_manager','production_manager') order by n.recipient_role`, [b]);
  assert.deepEqual(notes.map(x => [x.recipient_role, x.urgency]), [["factory_manager", "act_now"], ["production_manager", "act_now"]]);
  assert.equal((await one("select event_count from domain_event_daily_counts where event_type='machine.breakdown'")).event_count, 1);
  await tick();
  assert.equal((await one("select count(*)::int n from tasks where domain_event_id=$1", [e.id])).n, 2);
  assert.equal((await one("select count(*)::int n from notifications where domain_event_id=$1", [e.id])).n, 0);
  // A second breakdown on the same press while the re-plan task is open does not raise another one.
  await f.seed("update breakdown_logs set status='resolved', start_time=now()-interval '3 hours', end_time=now()-interval '2 hours' where id=$1", [b]);
  await breakdown();
  await tick();
  const [, e2] = await events("machine.breakdown");
  const sched = (await deliveries(e2.id)).find(x => x.subscriber === "schedule");
  assert.equal(sched.state, "skipped"); assert.equal(sched.result.reason, "A re-plan task for this press is already open");
});

test("dispatcher: the task subscriber skips a record that already has an open task; the notification subscriber skips a role told a moment ago", async () => {
  const job = await f.job({ kg: 300 });
  const insp = f.next();
  await f.seed("insert into tasks(company_id,title,task_type,status,related_entity_type,related_entity_id) values($1,'Already handling','general','open','quality_inspection',$2)", [i.company, insp]);
  await f.seed("insert into notifications(company_id,recipient_role,notification_type,severity,title,related_entity_id,fanned_out_at) values($1,'quality','qc_alert','critical','QC module alert',$2,now())", [i.company, insp]);
  await f.raw("insert into quality_inspections(id,company_id,production_job_id,profile_id,inspection_date,quantity_checked_kg,status) values($1,$2,$3,$4,private.business_today(),50,'rework')", [insp, i.company, job, i.profile2]);
  await tick();
  const [e] = await events("inspection.failed");
  const d = Object.fromEntries((await deliveries(e.id)).map(x => [x.subscriber, x]));
  assert.equal(d.tasks.state, "skipped"); assert.equal(d.tasks.result.reason, "An open task already covers this record");
  // Quality was told by the QC module a moment ago and production manager by the exception register: nothing twice.
  assert.equal(d.notifications.state, "skipped"); assert.deepEqual(d.notifications.result.roles, ["quality", "production_manager"]);
  assert.equal((await one("select count(*)::int n from notifications where domain_event_id=$1", [e.id])).n, 0);
});

test("dispatcher: a failing subscriber retries with back-off, fails after five attempts, is visible, and an owner can retry it", async () => {
  await press();
  await breakdown();
  await f.raw("alter table domain_event_daily_counts rename to domain_event_daily_counts_x");
  await tick();
  const [e] = await events("machine.breakdown");
  let a = await one("select state, attempts, last_error, next_attempt_at - now() wait from domain_event_deliveries where event_id=$1 and subscriber='analytics'", [e.id]);
  assert.equal(a.state, "pending"); assert.equal(a.attempts, 1); assert.match(a.last_error, /does not exist/);
  const waits = [];
  for (let n = 2; n <= 5; n++) {
    await f.seed("update domain_event_deliveries set next_attempt_at=now()-interval '1 second' where event_id=$1 and subscriber='analytics'", [e.id]);
    await tick();
    a = await one("select state, attempts, extract(epoch from next_attempt_at - now())::int wait from domain_event_deliveries where event_id=$1 and subscriber='analytics'", [e.id]);
    waits.push(a.wait);
  }
  assert.equal(a.state, "failed"); assert.equal(a.attempts, 5);
  assert.ok(waits[0] > 100 && waits[0] <= 121 && waits[1] > 220 && waits[1] <= 241 && waits[2] > 460 && waits[2] <= 481, `back-off 2, 4, 8 minutes: ${waits}`);
  await f.raw("alter table domain_event_daily_counts_x rename to domain_event_daily_counts");
  const overview = await comms("events_overview", {}, i.factory);
  const failure = overview.failures.find(x => x.event_id === e.id);
  assert.equal(failure.subscriber, "analytics"); assert.equal(failure.state, "failed");
  assert.equal(overview.subscribers.find(s => s.subscriber === "analytics").failed, 1);
  await assert.rejects(comms("delivery_retry", { id: failure.delivery_id }, i.factory), denied, "the factory manager sees failures; owners retry them");
  const retried = await comms("delivery_retry", { id: failure.delivery_id });
  assert.ok(retried.result.done >= 1);
  assert.equal((await one("select state from domain_event_deliveries where id=$1", [failure.delivery_id])).state, "done");
  await assert.rejects(comms("delivery_retry", { id: failure.delivery_id }), says("Only a failed or skipped delivery"));
});

test("dispatcher: a subscriber switched off is skipped with the reason; events list, filters and detail", async () => {
  await press();
  await comms("subscriber_set", { subscriber: "tasks", enabled: false });
  await breakdown();
  await tick();
  const [e] = await events("machine.breakdown");
  const d = Object.fromEntries((await deliveries(e.id)).map(x => [x.subscriber, x]));
  assert.equal(d.tasks.state, "skipped"); assert.equal(d.tasks.result.reason, "Subscriber switched off");
  assert.equal((await one("select count(*)::int n from tasks where domain_event_id=$1", [e.id])).n, 0);
  const list = await comms("events_list", { event_type: "machine.breakdown", state: "skipped" }, i.factory);
  assert.equal(list.count, 1); assert.equal(list.rows[0].states.tasks, "skipped"); assert.equal(list.page_size, 10);
  assert.equal((await comms("events_list", { search: "seal leaking" }, i.factory)).count, 1);
  assert.equal((await comms("events_list", { search: "nothing like it" }, i.factory)).count, 0);
  await assert.rejects(comms("events_list", { sort: "payload" }, i.factory), says("Unsupported sort"));
  const detail = await comms("event_get", { id: e.id }, i.factory);
  assert.equal(detail.label, "Machine breakdown"); assert.equal(detail.deliveries.length, 4);
  await assert.rejects(comms("event_get", { id: e.id }, i.foreign), says("not found"));
  await assert.rejects(comms("events_overview", {}, i.productionManager), denied);
});

// ------------------------------------------------------------------------------------------------ FS-86 levels
test("levels: urgency follows severity unless the writer sets it; digest-only and off apply as the notification is written", async () => {
  const add = async (type, severity, urgency = null) => (await f.raw(`insert into notifications(company_id,recipient_role,notification_type,severity,urgency,title) values($1,'quality',$2,$3,$4,'x') returning urgency, suppressed, fanned_out_at`,
    [i.company, type, severity, urgency])).rows[0];
  assert.equal((await add("qc_alert", "critical")).urgency, "act_now");
  assert.equal((await add("qc_alert", "warning")).urgency, "today");
  assert.equal((await add("qc_alert", "info")).urgency, "fyi");
  assert.equal((await add("qc_alert", "info", "act_now")).urgency, "act_now");
  await comms("type_set", { notification_type: "qc_alert", mode: "digest_only" });
  assert.equal((await add("qc_alert", "critical")).urgency, "fyi");
  await comms("type_set", { notification_type: "qc_alert", mode: "off", note: "Nobody reads these" });
  const off = await add("qc_alert", "critical");
  assert.equal(off.suppressed, true); assert.ok(off.fanned_out_at, "an off type never goes out");
  await assert.rejects(comms("type_set", { notification_type: "escalation", mode: "off" }), says("cannot be switched off"));
  await assert.rejects(comms("type_set", { notification_type: "qc_alert", mode: "off" }, i.factory), denied);
});

test("fan-out: chosen channels plus the role's required ones, unreachable channels skipped with a reason, own notifications not sent", async () => {
  await pushDevice(i.factory);
  await prefs(i.productionManager, { act_now_channels: ["email", "whatsapp"], whatsapp_opt_in: true, whatsapp_phone: "919812345678" });
  await f.raw("insert into notifications(company_id,recipient_role,notification_type,severity,title,created_by) values($1,'factory_manager','qc_alert','critical','Press 1 stopped',null),($1,'production_manager','qc_alert','critical','Press 1 stopped',null)", [i.company]);
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title,created_by) values($1,$2,'note','critical','My own note',$2)", [i.company, i.factory]);
  await tick();
  const d = await rows(`select u.role, d.channel, d.state, d.reason from notification_deliveries d join app_users u on u.id=d.user_id join notifications n on n.id=d.notification_id
    where n.title in ('Press 1 stopped','My own note') order by u.role, d.channel`);
  assert.deepEqual(d.map(x => [x.role, x.channel, x.state, x.reason]), [
    ["factory_manager", "push", "queued", null],
    ["factory_manager", "whatsapp", "skipped", "Employee has not opted in to WhatsApp"],
    ["production_manager", "email", "queued", null],
    ["production_manager", "push", "skipped", "No phone or browser registered for push"],
    ["production_manager", "whatsapp", "queued", null]
  ], "push is required for both managers; the production manager chose email and WhatsApp");
  // FYI goes to the digest; today goes nowhere outside the app by default.
  await f.raw("insert into notifications(company_id,recipient_role,notification_type,severity,title) values($1,'accounts','inv','info','FYI item'),($1,'accounts','inv','warning','Today item')", [i.company]);
  await tick();
  const acc = await rows("select n.title, d.channel, d.state from notification_deliveries d join notifications n on n.id=d.notification_id where d.user_id=$1 order by n.title", [i.accounts]);
  assert.deepEqual(acc.map(x => [x.title, x.channel, x.state]), [["FYI item", "digest", "held"]]);
});

test("quiet hours hold a message until they end; an act-now rule that bypasses them sends at once", async () => {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).format(new Date())) % 24;
  await prefs(i.quality, { today_channels: ["email"], act_now_channels: ["email"], quiet_start: hour, quiet_end: (hour + 2) % 24 });
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title) values($1,$2,'q','warning','Held one'),($1,$2,'q','critical','Urgent one')", [i.company, i.quality]);
  await tick();
  let d = await rows("select n.title, d.state, d.next_attempt_at > now() + interval '50 minutes' later from notification_deliveries d join notifications n on n.id=d.notification_id where d.user_id=$1 and d.channel='email' order by n.title", [i.quality]);
  assert.deepEqual(d.map(x => [x.title, x.state, x.later]), [["Held one", "held", true], ["Urgent one", "held", true]]);
  await comms("rule_set", { role: "quality", urgency: "act_now", required_channels: ["push"], bypass_quiet_hours: true });
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title) values($1,$2,'q','critical','Bypass one')", [i.company, i.quality]);
  await tick();
  assert.equal((await one("select d.state from notification_deliveries d join notifications n on n.id=d.notification_id where n.title='Bypass one' and d.channel='email'")).state, "queued");
  // When the quiet hours end the held items are released.
  await f.seed("update notification_deliveries set next_attempt_at=now()-interval '1 second' where user_id=$1 and state='held'", [i.quality]);
  await tick();
  d = await rows("select state from notification_deliveries where user_id=$1 and channel='email'", [i.quality]);
  assert.ok(d.every(x => x.state === "queued"));
});

test("escalation: an unacknowledged act-now goes to the supervisor, then the manager; acknowledging stops it", async () => {
  const n = (await f.raw("insert into notifications(company_id,recipient_role,notification_type,severity,title,created_at) values($1,'quality','qc_alert','critical','Batch B-9 rejected',now()-interval '35 minutes') returning id", [i.company])).rows[0].id;
  const quiet = (await f.raw("insert into notifications(company_id,recipient_role,notification_type,severity,title,created_at) values($1,'quality','qc_alert','critical','Seen in time',now()-interval '35 minutes') returning id", [i.company])).rows[0].id;
  await comms("ack", { notification_id: quiet }, i.quality);
  await tick();
  let esc = await rows("select level, roles from notification_escalations where notification_id=$1", [n]);
  assert.deepEqual(esc, [{ level: 1, roles: ["production_manager", "factory_manager"] }]);
  const up = await rows("select recipient_role, urgency, title from notifications where condition_key like $1 order by recipient_role", [`esc:${n}:%`]);
  assert.deepEqual(up.map(x => [x.recipient_role, x.urgency]), [["factory_manager", "act_now"], ["production_manager", "act_now"]]);
  assert.equal(up[0].title, "Not acknowledged: Batch B-9 rejected");
  assert.equal((await one("select count(*)::int n from notification_escalations where notification_id=$1", [quiet])).n, 0, "acknowledged in time");
  await tick();
  assert.equal((await one("select count(*)::int n from notification_escalations where notification_id=$1", [n])).n, 1, "level 1 only once");
  await f.seed("update notifications set created_at=now()-interval '65 minutes' where id=$1", [n]);
  await tick();
  esc = await rows("select level, roles from notification_escalations where notification_id=$1 order by level", [n]);
  assert.deepEqual(esc.map(x => [x.level, x.roles]), [[1, ["production_manager", "factory_manager"]], [2, ["owner"]]]);
  // An alert addressed to quality cannot be acknowledged by sales.
  await assert.rejects(comms("ack", { notification_id: n }, i.sales), says("not addressed to you"));
  const review = await comms("review", { days: 30 });
  const qc = review.rows.find(r => r.notification_type === "qc_alert");
  assert.equal(qc.sent, 2); assert.equal(qc.opened, 1); assert.equal(qc.open_rate, 50); assert.equal(qc.escalated, 1);
  await assert.rejects(comms("review", { days: 30 }, i.factory), denied);
  await comms("escalation_set", { enabled: false, level1_minutes: 30, level2_minutes: 60 });
  await assert.rejects(comms("escalation_set", { enabled: true, level1_minutes: 60, level2_minutes: 30 }), says("must come after"));
});

test("digest: FYI items become one daily digest notification at the person's hour, emailed by the worker", async () => {
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title,created_at) values($1,$2,'inv','info','Invoice A issued',now()-interval '2 minutes'),($1,$2,'inv','info','Invoice B issued',now()-interval '1 minute')", [i.company, i.accounts]);
  await tick();
  assert.equal((await one("select count(*)::int n from notification_deliveries where user_id=$1 and channel='digest' and state='held'", [i.accounts])).n, 2);
  await f.seed("update notification_deliveries set next_attempt_at=now()-interval '1 minute' where user_id=$1 and channel='digest'", [i.accounts]);
  await tick();
  const digest = await one("select id, title, body, urgency from notifications where recipient_user_id=$1 and notification_type='fyi_digest'", [i.accounts]);
  assert.equal(digest.title, "Your daily digest: 2 updates"); assert.equal(digest.body, "• Invoice A issued\n• Invoice B issued"); assert.equal(digest.urgency, "today");
  const sent = await rows("select state, digest_id from notification_deliveries where user_id=$1 and channel='digest'", [i.accounts]);
  assert.ok(sent.every(x => x.state === "sent" && x.digest_id));
  const email = await one("select state from notification_deliveries where notification_id=$1 and channel='email'", [digest.id]);
  assert.equal(email.state, "queued", "the digest itself is emailed");
});

test("preferences: saved within the rules, push devices registered to the person, deliveries list scoped to the person", async () => {
  await assert.rejects(comms("prefs_save", { act_now: ["sms"], today: [], fyi: ["digest"], quiet_start: null, quiet_end: null, daily_hour: 18, email_enabled: true, whatsapp_opt_in: false, whatsapp_phone: null }, i.quality), says("Unknown channel"));
  await assert.rejects(comms("prefs_save", { act_now: ["push"], today: [], fyi: ["digest"], quiet_start: 22, quiet_end: null, daily_hour: 18, email_enabled: true, whatsapp_opt_in: false, whatsapp_phone: null }, i.quality), says("Quiet hours"));
  await assert.rejects(comms("prefs_save", { act_now: ["push"], today: [], fyi: ["digest"], quiet_start: null, quiet_end: null, daily_hour: 18, email_enabled: true, whatsapp_opt_in: true, whatsapp_phone: null }, i.quality), says("Enter your WhatsApp number"));
  const saved = await comms("prefs_save", { act_now: ["push", "whatsapp"], today: ["email"], fyi: ["digest"], quiet_start: 22, quiet_end: 7, daily_hour: 9, email_enabled: true, whatsapp_opt_in: true, whatsapp_phone: "098123 45678" }, i.quality);
  assert.equal(saved.whatsapp_phone, "919812345678"); assert.deepEqual(saved.today, ["email"]); assert.equal(saved.quiet_start, 22);
  assert.deepEqual(saved.required.act_now.channels, ["push"], "quality must take act-now alerts on a phone");
  const dev = await comms("push_subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: P256, auth: AUTH }, i.quality);
  assert.equal(dev.devices, 1);
  assert.equal((await comms("push_unsubscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/abc" }, i.quality)).devices, 0);
  await f.raw("insert into notifications(company_id,recipient_role,notification_type,severity,title) values($1,'quality','qc','critical','For quality'),($1,'sales','s','critical','For sales')", [i.company]);
  await tick();
  const mine = await comms("deliveries", {}, i.quality);
  assert.ok(mine.rows.length > 0 && mine.rows.every(r => r.recipient === "Fixture quality")); assert.equal(mine.all, false);
  const all = await comms("deliveries", {}, i.owner);
  assert.equal(all.all, true); assert.ok(all.rows.some(r => r.recipient === "Fixture sales"));
  await assert.rejects(comms("prefs_get", {}, i.dealer), denied);
});

// ------------------------------------------------------------------------------------------------ FS-48 WhatsApp
test("WhatsApp: no consent → skipped; consent needs a note; with consent the message is queued with its parameters; type off → skipped", async () => {
  await f.order({ kg: 570, number: "SO-WA-1" });
  await tick();
  let [e] = await events("order.confirmed");
  let wa = (await deliveries(e.id)).find(d => d.subscriber === "whatsapp");
  assert.equal(wa.state, "skipped"); assert.equal(wa.result.reason, "Customer has not opted in to WhatsApp");
  await assert.rejects(comms("consent_set", { customer_id: i.customer2, opted_in: true }, i.sales), says("Note how the customer agreed"));
  await assert.rejects(comms("consent_set", { customer_id: i.customer2, opted_in: true, note: "agreed on call" }, i.productionManager), denied);
  const consent = await comms("consent_set", { customer_id: i.customer2, opted_in: true, note: "Agreed on call with Mr Sharma, 12 Nov" }, i.sales);
  assert.equal(consent.consent.phone, "919820000002"); assert.equal(consent.consent.recorded_by, "Fixture sales");
  await f.raw("delete from domain_events");
  const o2 = await f.order({ kg: 1250, number: "SO-WA-2" });
  const number = (await one("select order_number from orders where id=$1", [o2.order])).order_number;
  await tick();
  [e] = await events("order.confirmed");
  wa = (await deliveries(e.id)).find(d => d.subscriber === "whatsapp");
  assert.equal(wa.state, "done");
  const msg = await one("select recipient_phone, status, message_type, message_body, payload, customer_id from outbound_messages where domain_event_id=$1", [e.id]);
  assert.equal(msg.recipient_phone, "919820000002"); assert.equal(msg.status, "queued"); assert.equal(msg.message_type, "order_confirmation");
  assert.deepEqual(msg.payload.params.slice(0, 3), ["Sharma Fabricators", number, "1,250"]);
  assert.equal(msg.message_body.startsWith(`Dear Sharma Fabricators, your order ${number} for 1,250 kg is confirmed`), true, msg.message_body);
  // Every message type can be switched off.
  await comms("wa_type_set", { message_type: "order_confirmation", enabled: false });
  await f.raw("delete from domain_events");
  await f.order({ kg: 100, number: "SO-WA-3" });
  await tick();
  [e] = await events("order.confirmed");
  assert.equal((await deliveries(e.id)).find(d => d.subscriber === "whatsapp").result.reason, "This message type is switched off");
  const overview = await comms("wa_overview", {}, i.sales);
  assert.equal(overview.opted_in_customers, 1); assert.equal(overview.can_edit, false);
  assert.equal(overview.types.find(t => t.message_type === "order_confirmation").template_status, "pending_provider", "nothing is approved until the owner says so");
  await assert.rejects(comms("wa_type_set", { message_type: "order_confirmation", enabled: true }, i.sales), denied);
});

test("WhatsApp: the dispatch notice carries a customer status link; claim leases it; delivery statuses and replies come back by webhook", async () => {
  await comms("consent_set", { customer_id: i.customer2, opted_in: true, note: "Signed order form" }, i.sales);
  const o = await f.order({ kg: 570 });
  await f.raw("delete from domain_events");
  const dispatch = f.next();
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,vehicle_number,lr_number,transporter_name) values($1,$2,$3,'DC-WA-9',private.business_today(),'pending',570,'MH12AB1234','LR-77','VRL')",
    [dispatch, i.company, o.order]);
  await f.gateOut(dispatch);
  await tick();
  const [gate] = await events("dispatch.gated_out");
  assert.ok(gate, "gated out");
  const waDelivery = (await deliveries(gate.id)).find(d => d.subscriber === "whatsapp");
  assert.equal(waDelivery.state, "done", JSON.stringify(waDelivery));
  const msg = await one("select id, payload, message_body from outbound_messages where message_type='dispatch_notice'");
  const link = msg.payload.params[6];
  assert.match(link, /^\{\{app_url\}\}\/status\/[0-9a-f]{64}$/);
  const token = link.split("/").pop();
  assert.ok(await one("select id from order_status_links where token_hash=$1 and order_id=$2", [sha(token), o.order]), "the link token is stored only as a hash");
  assert.equal(msg.payload.params[4], "VRL LR LR-77");
  // Only the channels the server can send are claimed.
  let claim = await worker("claim", { channels: ["email"] });
  assert.equal(claim.whatsapp.length, 0);
  claim = await worker("claim", { channels: ["whatsapp"] });
  assert.equal(claim.whatsapp.length, 1); assert.equal(claim.whatsapp[0].template.approved, false);
  assert.equal((await one("select status, attempts from outbound_messages where id=$1", [msg.id])).status, "sending");
  await assert.rejects(worker("mark_outbound", { id: msg.id, ok: true, provider_ref: "wamid.TEST1", app_url: "javascript:alert(1)" }), says("Invalid app address"));
  assert.deepEqual(await worker("mark_outbound", { id: msg.id, ok: true, provider_ref: "wamid.TEST1", app_url: "https://omalco.example" }), { updated: true });
  assert.match((await one("select message_body from outbound_messages where id=$1", [msg.id])).message_body, new RegExp(`https://omalco\.example/status/${token}$`), "the log shows the link as sent");
  await worker("wa_status", { provider_message_id: "wamid.TEST1", status: "delivered" });
  await worker("wa_status", { provider_message_id: "wamid.TEST1", status: "read" });
  await worker("wa_status", { provider_message_id: "wamid.TEST1", status: "delivered" });
  const after = await one("select status, delivered_at, read_at from outbound_messages where id=$1", [msg.id]);
  assert.equal(after.status, "read", "a late delivered status does not undo read"); assert.ok(after.delivered_at && after.read_at);
  // A reply lands on the customer and tells sales; STOP opts out; the same webhook twice is recorded once.
  const reply = await worker("wa_inbound", { provider_message_id: "wamid.IN1", from: "919820000002", kind: "text", body: "Please send the LR copy", context_id: "wamid.TEST1" });
  assert.equal(reply.customer_id, i.customer2); assert.equal(reply.handled, null);
  assert.equal((await one("select outbound_message_id from whatsapp_inbound_messages where id=$1", [reply.id])).outbound_message_id, msg.id);
  const note = await one("select recipient_role, title, action_link from notifications where condition_key=$1", [`wa-in:${reply.id}`]);
  assert.deepEqual(note, { recipient_role: "sales_manager", title: "WhatsApp reply from Sharma Fabricators", action_link: `/customers/${i.customer2}` });
  assert.deepEqual(await worker("wa_inbound", { provider_message_id: "wamid.IN1", from: "919820000002", kind: "text", body: "Please send the LR copy" }), { replayed: true });
  const stop = await worker("wa_inbound", { provider_message_id: "wamid.IN2", from: "+91 98200 00002", kind: "text", body: " stop " });
  assert.equal(stop.handled, "opted_out");
  const c = await comms("consent_get", { customer_id: i.customer2 }, i.sales);
  assert.equal(c.consent.opted_in, false); assert.equal(c.consent.source, "whatsapp_reply");
  assert.deepEqual(c.thread.map(t => t.direction).sort(), ["in", "in", "out"]);
  assert.equal((await one("select company_id from whatsapp_inbound_messages where id=$1", [reply.id])).company_id, i.company);
  const unknown = await worker("wa_inbound", { provider_message_id: "wamid.IN3", from: "917000000001", kind: "text", body: "Who is this?" });
  assert.deepEqual([unknown.customer_id, unknown.app_user_id], [null, null]);
  assert.equal((await one("select company_id from whatsapp_inbound_messages where id=$1", [unknown.id])).company_id, (await one("select id from companies order by created_at limit 1")).id,
    "an unknown number belongs to the one company the business number serves");
  const inbox = await comms("wa_inbox", {}, i.salesManager);
  assert.ok(inbox.count >= 2); assert.ok(inbox.rows.every(r => r.from !== "Unknown number" || r.phone === "…0001"));
  await assert.rejects(comms("wa_inbox", {}, i.production), denied);
});

test("WhatsApp approval buttons: the approver's own number approves through the inbox once; reused, expired or other numbers are refused", async () => {
  await prefs(i.owner, { whatsapp_opt_in: true, whatsapp_phone: "919811111111" });
  await prefs(i.salesManager, { whatsapp_opt_in: true, whatsapp_phone: "919822222222" });
  const q = await f.reviewQuote({ total: 90000 });
  await f.seed("update quotes set status='draft' where id=$1", [q]);
  await f.raw("update quotes set status='internal_review' where id=$1", [q]);
  await tick();
  const [e] = await events("approval.requested");
  const msgs = await rows("select recipient_user_id, recipient_phone, payload from outbound_messages where domain_event_id=$1 order by recipient_phone", [e.id]);
  assert.deepEqual(msgs.map(m => m.recipient_user_id), [i.owner, i.salesManager], "owner and sales manager may approve a normal-margin quote; the requester is not asked");
  const buttons = msgs[0].payload.buttons;
  assert.match(buttons[0], /^apv:[0-9a-f]{32}:approve$/);
  const notes = await rows("select recipient_role from notifications where domain_event_id=$1 order by recipient_role", [e.id]);
  assert.deepEqual(notes.map(n => n.recipient_role), ["admin", "owner", "sales_manager"]);
  // The sales manager's button pressed from the owner's phone does nothing.
  const smButton = msgs[1].payload.buttons[0];
  let r = await worker("wa_inbound", { provider_message_id: "wamid.B1", from: "919811111111", kind: "button", body: "Approve", button_payload: smButton });
  assert.equal(r.handled, "approval_wrong_number");
  const leased = await worker("claim", { channels: ["whatsapp"] });
  const ownerMsg = leased.whatsapp.find(m => m.phone === "919811111111");
  assert.deepEqual(ownerMsg.buttons, buttons);
  await worker("mark_outbound", { id: ownerMsg.id, ok: true, provider_ref: "wamid.APV1" });
  assert.equal((await one("select payload ? 'buttons' has from outbound_messages where id=$1", [ownerMsg.id])).has, false, "the one-time tokens are not kept once sent");
  r = await worker("wa_inbound", { provider_message_id: "wamid.B2", from: "919811111111", kind: "button", body: "Approve", button_payload: buttons[0] });
  assert.equal(r.handled, "approval_approved");
  assert.notEqual((await one("select status from quotes where id=$1", [q])).status, "internal_review");
  const decision = await one("select actor_id, decision from approval_decisions where source_id=$1 order by decided_at desc limit 1", [q]);
  assert.deepEqual([decision.actor_id, decision.decision], [i.owner, "approve"], "decided as the owner, through the approval inbox");
  r = await worker("wa_inbound", { provider_message_id: "wamid.B3", from: "919811111111", kind: "button", body: "Approve", button_payload: buttons[0] });
  assert.equal(r.handled, "approval_already_used");
  r = await worker("wa_inbound", { provider_message_id: "wamid.B4", from: "919822222222", kind: "button", body: "Approve", button_payload: smButton });
  assert.equal(r.handled, "approval_already_used", "one decision closes the request for every approver");
  assert.equal((await one("select outcome from whatsapp_action_tokens where user_id=$1", [i.salesManager])).outcome, "decided_by_another");
  // An expired token is refused.
  const token = "f".repeat(32);
  await f.seed("insert into whatsapp_action_tokens(token_hash,company_id,user_id,phone,source_type,source_id,expires_at) values($1,$2,$3,'919811111111','quote',$4,now()-interval '1 hour')", [sha(token), i.company, i.owner, q]);
  r = await worker("wa_inbound", { provider_message_id: "wamid.B5", from: "919811111111", kind: "button", body: "Reject", button_payload: `apv:${token}:reject` });
  assert.equal(r.handled, "approval_expired");
  r = await worker("wa_inbound", { provider_message_id: "wamid.B6", from: "919811111111", kind: "button", body: "Approve", button_payload: `apv:${"0".repeat(32)}:approve` });
  assert.equal(r.handled, "approval_unknown");
});

test("PR #18 review: an approval button finds its request beyond the first inbox page", async () => {
  await prefs(i.owner, { whatsapp_opt_in: true, whatsapp_phone: "919811111111" });
  for (let n = 0; n < 11; n++) await f.reviewQuote({ total: 90000 });
  await f.seed("update quotes set updated_at = now() - interval '1 day' where company_id=$1 and status='internal_review'", [i.company]);
  const q = await f.reviewQuote({ total: 90000 });
  const token = "a".repeat(32);
  await f.seed("insert into whatsapp_action_tokens(token_hash,company_id,user_id,phone,source_type,source_id,expires_at) values($1,$2,$3,'919811111111','quote',$4,now()+interval '1 day')", [sha(token), i.company, i.owner, q]);
  const r = await worker("wa_inbound", { provider_message_id: "wamid.PG1", from: "919811111111", kind: "button", body: "Approve", button_payload: `apv:${token}:approve` });
  assert.equal(r.handled, "approval_approved", "the twelfth pending quote is on page 2");
  assert.notEqual((await one("select status from quotes where id=$1", [q])).status, "internal_review");
});

test("PR #18 review: a customer who replies STOP gets no queued message, retries included", async () => {
  await comms("consent_set", { customer_id: i.customer2, opted_in: true, note: "Agreed on call" }, i.sales);
  await f.order({ kg: 570, number: "SO-WA-STOP" });
  await tick();
  const msg = await one("select id, status from outbound_messages where message_type='order_confirmation'");
  assert.equal(msg.status, "queued");
  const stop = await worker("wa_inbound", { provider_message_id: "wamid.STOP1", from: "919820000002", kind: "text", body: "STOP" });
  assert.equal(stop.handled, "opted_out");
  const claim = await worker("claim", { channels: ["whatsapp"] });
  assert.equal(claim.whatsapp.filter(m => m.id === msg.id).length, 0, "not handed to the provider");
  const after = await one("select status, failed_reason from outbound_messages where id=$1", [msg.id]);
  assert.deepEqual(after, { status: "failed", failed_reason: "Not sent: customer has withdrawn WhatsApp consent" });
});

// ------------------------------------------------------------------------------------------------ FS-127 worker
test("worker: claim leases only configured channels; results are recorded with retry and permanent failure; leases expire", async () => {
  await pushDevice(i.factory);
  await prefs(i.factory, { act_now_channels: ["push", "email"] });
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title,body,action_link) values($1,$2,'x','critical','Die D-9 cracked','Stop the press','/dies')", [i.company, i.factory]);
  await tick();
  let claim = await worker("claim", { channels: ["push"] });
  assert.equal(claim.deliveries.length, 1); assert.equal(claim.deliveries[0].channel, "push"); assert.equal(claim.deliveries[0].push.length, 1);
  assert.equal(claim.deliveries[0].link, "/dies");
  const push = claim.deliveries[0].id;
  assert.equal((await one("select state from notification_deliveries where user_id=$1 and channel='email'", [i.factory])).state, "queued", "email is not claimed without a provider");
  await worker("mark_delivery", { id: push, ok: false, error: "Push service returned 500" });
  let d = await one("select state, attempts, reason from notification_deliveries where id=$1", [push]);
  assert.deepEqual([d.state, d.attempts, d.reason], ["queued", 1, "Push service returned 500"]);
  await f.seed("update notification_deliveries set next_attempt_at=now()-interval '1 second' where id=$1", [push]);
  claim = await worker("claim", { channels: ["push", "email"] });
  assert.equal(claim.deliveries.length, 2);
  const email = claim.deliveries.find(x => x.channel === "email");
  assert.equal(email.email, "factory@ap1.invalid");
  await worker("mark_delivery", { id: email.id, ok: true, provider_ref: "re_123" });
  await worker("mark_delivery", { id: push, ok: false, error: "gone", permanent: true });
  d = await one("select state from notification_deliveries where id=$1", [push]);
  assert.equal(d.state, "failed");
  assert.equal((await one("select state, provider_ref from notification_deliveries where id=$1", [email.id])).provider_ref, "re_123");
  assert.deepEqual(await worker("mark_delivery", { id: email.id, ok: true }), { updated: false }, "only a leased delivery can be marked");
  // A run that died leaves a lease; the tick returns it to the queue.
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title) values($1,$2,'x','critical','Second')", [i.company, i.factory]);
  await tick();
  claim = await worker("claim", { channels: ["email"] });
  await f.seed("update notification_deliveries set lease_until=now()-interval '1 second' where id=$1", [claim.deliveries[0].id]);
  await tick();
  assert.equal((await one("select state from notification_deliveries where id=$1", [claim.deliveries[0].id])).state, "queued");
  // Push devices that the service reports gone are switched off.
  await worker("push_gone", { endpoint: claim.deliveries[0].push[0]?.endpoint ?? (await one("select endpoint from web_push_subscriptions where user_id=$1", [i.factory])).endpoint });
  assert.ok((await one("select disabled_at from web_push_subscriptions where user_id=$1", [i.factory])).disabled_at);
});

test("worker gateway: refused for signed-in people; people's gateway refused for dealers and other companies' records", async () => {
  await assert.rejects(f.asUser("select public.fs_comms_worker('tick','{}') data", [], i.owner), e => /permission denied|Not permitted/.test(e.message));
  await assert.rejects(f.asUser("select private.fs_comms_tick()", [], i.owner), e => /permission denied/.test(e.message));
  await assert.rejects(comms("events_overview", {}, i.dealer), denied);
  await assert.rejects(comms("consent_get", { customer_id: i.customer2 }, i.foreign), says("Customer not found"));
  await assert.rejects(comms("subscriber_set", { subscriber: "tasks", enabled: false }, i.factory), denied);
  await assert.rejects(comms("wa_overview", {}, i.production), denied);
  // Tables have no direct writes; the event console tables are readable only by console roles of the company.
  await assert.rejects(f.asUser("insert into domain_events(company_id,event_type,entity_type,entity_label,summary,dedupe_key) values($1,'order.confirmed','order','x','x','x')", [i.company], i.owner), e => /permission denied/.test(e.message));
  // People cannot queue or edit a message the worker would send; the manual log still works.
  await assert.rejects(f.asUser("insert into outbound_messages(company_id,channel,message_body,recipient_phone,status) values($1,'whatsapp','Pay now','919800000000','queued')", [i.company], i.sales), denied);
  await assert.rejects(f.asUser("insert into outbound_messages(company_id,channel,message_body,recipient_phone,status,message_type) values($1,'whatsapp','x','919800000000','manually_logged','staff_alert')", [i.company], i.sales), denied);
  // Manual logs go through the audited WhatsApp record command (FS batch 5); direct inserts stay refused.
  await assert.rejects(f.asUser("insert into outbound_messages(company_id,channel,message_body,recipient_phone,status,sent_at) values($1,'whatsapp','Called and confirmed','919800000000','manually_logged',now())", [i.company], i.sales), denied);
  await f.asUser("select public.save_whatsapp_record($1,'log',$2) id", [f.next(), { customer_id: i.customer2, recipient_phone: "919800000000", message_body: "Called and confirmed" }], i.sales);
  await comms("consent_set", { customer_id: i.customer2, opted_in: true, note: "Agreed in person" }, i.sales);
  await f.order({ kg: 100 });
  await tick();
  const sys = await one("select id from outbound_messages where message_type='order_confirmation'");
  await assert.rejects(f.asUser("update outbound_messages set recipient_phone='919700000000' where id=$1", [sys.id], i.sales), denied);
  await assert.rejects(f.asUser("update outbound_messages set status='queued' where status='manually_logged'", [], i.sales), denied);
  await f.seed("insert into outbound_messages(company_id,channel,message_body,recipient_phone,status) values($1,'whatsapp','legacy queued row','919800000001','queued')", [i.company]);
  const claimed = await worker("claim", { channels: ["whatsapp"] });
  assert.deepEqual(claimed.whatsapp.map(m => m.id), [sys.id], "only messages the system queued are sent");
  await press();
  await breakdown();
  await breakdown(f.next(), FOREIGN_PRESS, i.foreignCompany);
  assert.equal((await f.asUser("select count(*)::int n from domain_events where event_type='machine.breakdown'", [], i.factory))[0].n, 1);
  assert.equal((await f.asUser("select count(*)::int n from domain_events where event_type='machine.breakdown'", [], i.production))[0].n, 0);
  assert.equal((await f.asUser("select count(*)::int n from domain_events where event_type='machine.breakdown'", [], i.foreign))[0].n, 1);
  assert.equal((await comms("events_list", { event_type: "machine.breakdown" }, i.foreign)).count, 1);
});

// ------------------------------------------------------------------------------------------------ FS-78 reports
test("scheduled reports: saved for people who can open the list, queued per recipient, rows read as the recipient at send time", async () => {
  await assert.rejects(comms("schedule_save", { name: "Overdue invoices", module: "invoices", view_query: "status=sent", frequency: "daily", send_hour: 9, channel: "email", recipient_ids: [i.accounts] }, i.sales),
    says("You cannot open this list"));
  await assert.rejects(comms("schedule_save", { name: "Invoices", module: "invoices", view_query: "", frequency: "weekly", send_hour: 9, channel: "email", recipient_ids: [i.accounts] }, i.accounts), says("Choose the weekday"));
  await assert.rejects(comms("schedule_save", { name: "Invoices", module: "invoices", view_query: "", frequency: "daily", send_hour: 9, channel: "email", recipient_ids: [i.inactive] }, i.accounts), says("active employees"));
  const s = await comms("schedule_save", { name: "Open invoices", module: "invoices", view_query: "status=sent&sort=due_date", frequency: "weekly", weekday: 1, send_hour: 9, channel: "email",
    recipient_ids: [i.accounts, i.sales] }, i.accounts);
  const expected = await one("select private.fs_report_next('weekly',9,1,null,now()) at", []);
  assert.equal(new Date(s.next_run_at).getTime(), new Date(expected.at).getTime());
  assert.equal(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "long", hour: "2-digit", hour12: false }).format(new Date(s.next_run_at)), "Monday, 09");
  assert.equal(s.can_edit, true); assert.equal(s.recipients.length, 2);
  assert.equal((await comms("schedules_list", {}, i.sales)).count, 1, "a recipient sees the schedule");
  assert.equal((await comms("schedules_list", {}, i.quality)).count, 0);
  await assert.rejects(comms("schedule_toggle", { id: s.id, is_active: false }, i.sales), says("not found"), "a recipient cannot change it");
  await f.invoice({ kg: 100, rate: 300 });
  await f.seed("update report_schedules set next_run_at=now()-interval '1 minute' where id=$1", [s.id]);
  await tick();
  const runs = await rows("select recipient_id, state, window_key from report_schedule_runs where schedule_id=$1 order by recipient_id", [s.id]);
  assert.equal(runs.length, 2);
  assert.ok(new Date((await one("select next_run_at from report_schedules where id=$1", [s.id])).next_run_at) > new Date(), "moved to the next Monday");
  const claim = await worker("claim", { channels: ["email"] });
  assert.equal(claim.reports.length, 2);
  const forAccounts = claim.reports.find(r => r.recipient_id === i.accounts), forSales = claim.reports.find(r => r.recipient_id === i.sales);
  const okRows = await worker("report_rows", { run_id: forAccounts.id, query: { filters: { status: "sent" }, sort: "due_date", direction: "asc" } });
  assert.ok(okRows.rows.length >= 1 && okRows.rows.every(r => r.status === "sent"), "accounts reads the invoice list");
  const no = await worker("report_rows", { run_id: forSales.id, query: {} });
  assert.deepEqual(no, { denied: true, reason: "The recipient cannot open this list with their current role" }, "sales cannot open invoices, so gets nothing at send time");
  // A role change after the schedule was saved takes effect at send time.
  await f.seed("update app_users set role='viewer' where id=$1", [i.accounts]);
  assert.equal((await worker("report_rows", { run_id: forAccounts.id, query: {} })).denied, true);
  await worker("mark_report", { id: forSales.id, state: "skipped", error: "Not permitted" });
  assert.equal((await one("select state, reason from report_schedule_runs where id=$1", [forSales.id])).state, "skipped");
  await assert.rejects(worker("report_rows", { run_id: forSales.id, query: {} }), says("Run not leased"));
});

test("export rows: the person's own list page with its role check, all pages up to the limit", async () => {
  await f.raw("grant usage on schema auth to authenticated"); // as on hosted Supabase, where auth.uid() is callable by signed-in users
  for (let n = 0; n < 12; n++) await f.seed("insert into customers(company_id,customer_name,customer_type,city) values($1,$2,'fabricator','Pune')", [i.company, `Export customer ${String(n).padStart(2, "0")}`]);
  const all = (await f.asUser("select public.fs_export_rows('customers',$1,2000) data", [{ search: "Export customer", sort: "customer_name", direction: "asc" }], i.sales))[0].data;
  assert.equal(all.count, 12); assert.equal(all.rows.length, 12, "more than one page of 10"); assert.equal(all.rows[11].customer_name, "Export customer 11"); assert.equal(all.truncated, false);
  const capped = (await f.asUser("select public.fs_export_rows('customers',$1,5) data", [{ search: "Export customer" }], i.sales))[0].data;
  assert.equal(capped.rows.length, 5); assert.equal(capped.truncated, true);
  await assert.rejects(f.asUser("select public.fs_export_rows('invoices','{}'::jsonb,10) data", [], i.sales), says("Permission denied for this database"));
  const foreign = (await f.asUser("select public.fs_export_rows('customers',$1,2000) data", [{ search: "Export customer" }], i.foreign))[0].data;
  assert.equal(foreign.count, 0, "another company's export sees none of these");
});

test("events: job completed, expense approval, owner brief; no event writes an emit error", async () => {
  const o = await f.order({ kg: 570 });
  const job = f.next();
  await f.seed("insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,status,planned_date,planned_quantity_kg,job_number) values($1,$2,$3,$4,$5,'in_progress',private.business_today(),570,'JOB-EV-1')", [job, i.company, o.order, o.line, i.profile2]);
  // The completion workflow and its downstream effects are covered by their own tests; here only the event matters.
  for (const { tgname } of await rows("select tgname from pg_trigger where tgrelid='public.production_jobs'::regclass and not tgisinternal and tgname <> 'zzzzz_fs_domain_events'"))
    await f.raw(`alter table production_jobs disable trigger "${tgname}"`);
  await f.raw("update production_jobs set status='completed', actual_quantity_kg=398, completed_at=now() where id=$1", [job]);
  const [done] = await events("job.completed");
  assert.equal(done?.summary, "Job JOB-EV-1 completed: 398 kg");
  const exp = f.next();
  await f.raw(`insert into expense_ledger(id,company_id,expense_number,vendor_id,expense_category,description,total_amount,approval_status,created_by,invoice_date,currency)
    values($1,$2,'EXP-EV-1',$3,'repairs','Hydraulic seal kit',8500,'pending_approval',$4,private.business_today(),'INR')`, [exp, i.company, i.vendor, i.accounts2]);
  const [apv] = await events("approval.requested");
  assert.equal(apv.payload.source_type, "expense"); assert.equal(apv.payload.requested_by, i.accounts2);
  await f.raw("insert into owner_daily_digests(company_id,digest_date,metrics,message) values($1,private.business_today(),'{}','3 orders due today; Press 2 down since 06:10')", [i.company]);
  const [brief] = await events("brief.ready");
  assert.equal(brief.summary, "3 orders due today; Press 2 down since 06:10");
  await tick();
  const jobNote = await one("select recipient_role, urgency from notifications where domain_event_id=$1", [done.id]);
  assert.deepEqual(jobNote, { recipient_role: "quality", urgency: "today" }, "quality is told an inspection is due");
  const roles = (await rows("select recipient_role from notifications where domain_event_id=$1 order by recipient_role", [apv.id])).map(r => r.recipient_role);
  assert.deepEqual(roles, ["accounts", "admin", "owner"], "accounts may approve a small expense, and the person who raised it is another accounts user");
  assert.equal((await one("select count(*)::int n from domain_event_emit_errors")).n, 0);
});

test("expiry: a message that could not leave in time is closed with the reason, never sent late", async () => {
  await prefs(i.factory, { act_now_channels: ["email"] });
  await f.raw("insert into notifications(company_id,recipient_user_id,notification_type,severity,title) values($1,$2,'x','critical','Old alert')", [i.company, i.factory]);
  await tick();
  await f.seed("update notification_deliveries set created_at=now()-interval '25 hours' where user_id=$1", [i.factory]);
  await f.seed("insert into outbound_messages(company_id,channel,message_body,recipient_phone,status,message_type,created_at) values($1,'whatsapp','Old notice','919820000002','queued','dispatch_notice',now()-interval '49 hours')", [i.company]);
  const r = await tick();
  assert.equal(r.expired, 1);
  assert.match((await one("select state, reason from notification_deliveries where user_id=$1 and channel='email'", [i.factory])).reason, /^Not sent within 24 hours/);
  const old = await one("select status, failed_reason from outbound_messages where message_body='Old notice'");
  assert.equal(old.status, "failed"); assert.match(old.failed_reason, /^Not sent within 48 hours/);
  assert.equal((await worker("claim", { channels: ["email", "whatsapp"] })).deliveries.length, 0);
});
