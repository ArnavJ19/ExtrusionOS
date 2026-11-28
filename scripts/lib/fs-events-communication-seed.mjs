// Synthetic records for the events and communication screens (FS-13/48/78/86/127): a press breakdown with work at risk,
// a failed inspection, an order, a gate-out, an overdue invoice and a payment for a customer who opted in to WhatsApp,
// a quotation waiting for approval, alert settings and a push device, two scheduled reports, then the real tick,
// the real delivery runner (mock WhatsApp endpoint) and signed webhook calls for delivered/read ticks, a customer reply
// and an approval button. Every name and number is made up.
const PRESS = "0fe50000-0000-4000-8000-000000000101", PRESS2 = "0fe50000-0000-4000-8000-000000000102";
const P256 = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", AUTH = "tBHItJI5svbpez7KI4CCXg";

export async function seedComms(fx) {
  const { f, ids: i } = fx;
  const tick = () => fx.worker("tick");
  await f.raw("delete from domain_events");
  await f.seed("update notifications set fanned_out_at = now(), is_read = true");
  for (const [id, name, phone] of [[i.owner, "Rajesh Agarwal", "9811111111"], [i.factory, "Vikram Shinde", "9822222222"], [i.productionManager, "Anil Patil", "9833333333"], [i.quality, "Meena Joshi", "9844444444"],
    [i.accounts, "Asha Rao", null], [i.accounts2, "Kiran Desai", null], [i.salesManager, "Rohit Mehta", "9855555555"], [i.sales, "Priya Nair", null], [i.admin, "Sunil Kulkarni", null], [i.production, "Suresh Kumar", null], [i.viewer, "Neha Shah", null]])
    await f.seed("update app_users set full_name=$2, phone=$3 where id=$1", [id, name, phone]);
  await f.seed("update customers set customer_name='Sharma Fabricators', company_name='Sharma Fabricators Pvt Ltd', whatsapp_number='9820000002' where id=$1", [i.customer2]);
  await f.seed(`insert into machines(id,company_id,machine_name,machine_type,status,is_active) values ($1,$3,'Press 1 (1460 T)','extrusion_press','active',true),($2,$3,'Press 2 (1100 T)','extrusion_press','active',true)`, [PRESS, PRESS2, i.company]);

  // People's alert settings: the factory manager has a phone registered and WhatsApp on; the owner takes approvals on WhatsApp.
  await f.call("fs_comms", "prefs_save", { act_now: ["push", "whatsapp"], today: ["email"], fyi: ["digest"], quiet_start: 22, quiet_end: 6, daily_hour: 18, email_enabled: true, whatsapp_opt_in: true, whatsapp_phone: "9822222222" }, i.factory);
  await f.call("fs_comms", "push_subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/fixture-vikram-phone", p256dh: P256, auth: AUTH, user_agent: "Android Chrome" }, i.factory);
  await f.call("fs_comms", "prefs_save", { act_now: ["email"], today: [], fyi: ["digest"], quiet_start: null, quiet_end: null, daily_hour: 9, email_enabled: true, whatsapp_opt_in: false, whatsapp_phone: null }, i.productionManager);
  await f.call("fs_comms", "prefs_save", { act_now: ["push", "whatsapp"], today: [], fyi: ["digest", "email"], quiet_start: null, quiet_end: null, daily_hour: 8, email_enabled: true, whatsapp_opt_in: true, whatsapp_phone: "9811111111" }, i.owner);
  // Meta has approved the templates (the owner marks them in the console); Sharma Fabricators agreed on a call.
  await f.seed("update whatsapp_templates set approval_status='approved' where company_id=$1 and template_name like 'exos_%'", [i.company]);
  await f.call("fs_comms", "consent_set", { customer_id: i.customer2, opted_in: true, note: "Agreed on call with Mr Sharma, 12 Nov" }, i.sales);

  // Planned work on Press 1, promised for tomorrow, then the press breaks down.
  const pj = await f.plannedJob({ kg: 1200 });
  await f.seed("update orders set expected_dispatch_date=current_date+1 where id=$1", [pj.order]);
  await f.seed("update production_jobs set job_number='JOB-2611-041' where id=$1", [pj.job]);
  await f.seed("insert into production_plan_slots(company_id,production_job_id,machine_id,planned_start_at,planned_end_at,status) values($1,$2,$3,now()+interval '2 hours',now()+interval '30 hours','scheduled')", [i.company, pj.job, PRESS]);
  const breakdown = f.next();
  await f.raw(`insert into breakdown_logs(id,company_id,machine_id,machine_type,issue_description,status,machine_ref_id,start_time,breakdown_date)
    values($1,$2,'P1','extrusion_press','Main cylinder seal leaking, oil on the container','open',$3,now(),current_date)`, [breakdown, i.company, PRESS]);

  // A failed inspection on a completed job.
  const job = await f.job({ kg: 640 });
  await f.raw("insert into quality_inspections(id,company_id,production_job_id,profile_id,inspection_date,quantity_checked_kg,status,batch_number) values($1,$2,$3,$4,current_date,180,'rejected','B-2611-17')", [f.next(), i.company, job, i.profile2]);

  // Sharma Fabricators: a new order, a truck out of the gate, an overdue invoice, a payment on another.
  const o = await f.order({ kg: 1850 });
  const dispatch = f.next();
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,vehicle_number,lr_number,transporter_name,number_of_bundles) values($1,$2,$3,'DC/26-27/0412',current_date,'pending',1846,'MH12 KT 4471','LR-88213','VRL Logistics',14)",
    [dispatch, i.company, o.order]);
  await f.gateOut(dispatch);
  const overdue = await f.invoice({ kg: 300, rate: 310 });
  await f.seed("update invoices set due_date=current_date-18 where id=$1", [overdue.invoice]);
  const paid = await f.invoice({ kg: 200, rate: 305 });
  await f.raw("insert into payments(id,company_id,invoice_id,amount,payment_method,payment_type,payment_status,reference_number) values($1,$2,$3,50000,'bank_transfer','RECEIPT','PAID','UTR 4412 0981 2231')", [f.next(), i.company, paid.invoice]);

  // A quotation for review: the owner and sales manager are asked, the owner on WhatsApp with buttons.
  const quote = await f.reviewQuote({ total: 248500 });
  await f.seed("update quotes set status='draft' where id=$1", [quote]);
  await f.raw("update quotes set status='internal_review' where id=$1", [quote]);

  // Two scheduled reports, due now.
  const weekly = await f.call("fs_comms", "schedule_save", { name: "Open invoices for follow-up", module: "invoices", view_query: "status=sent&sort=due_date", frequency: "weekly", weekday: 1, send_hour: 9, channel: "email",
    recipient_ids: [i.accounts, i.sales] }, i.accounts);
  const daily = await f.call("fs_comms", "schedule_save", { name: "Owner: dispatches today", module: "dispatches", view_query: "", frequency: "daily", send_hour: 19, channel: "whatsapp", recipient_ids: [i.owner] }, i.owner);
  await f.seed("update report_schedules set next_run_at=now()-interval '1 minute'");

  await tick();
  // The quality alert nobody acknowledged 35 minutes later goes to the supervisors.
  await f.seed("update notifications set created_at=now()-interval '35 minutes' where notification_type='event.inspection.failed' and recipient_role='quality'");
  // Some alerts were read; one noisy type the owner sends to the digest.
  await f.seed("update notifications set is_read=true where notification_type in ('event.order.confirmed','event.payment.received') and recipient_role in ('production_manager','accounts')");
  for (let n = 0; n < 9; n++) await f.raw("insert into notifications(company_id,recipient_role,notification_type,severity,title,body,created_at) values($1,'inventory_manager','stock.min_level','info',$2,'Below reorder level',now()-make_interval(days=>$3::int))",
    [i.company, `Packing tape below reorder level (${n + 1})`, n * 3]);
  await f.call("fs_comms", "type_set", { notification_type: "stock.min_level", mode: "digest_only", note: "Nobody opens these; the daily digest is enough" }, i.owner);
  // A subscriber that keeps failing (the analytics counter table was briefly locked) shows on the console with Retry.
  await f.raw("alter table domain_event_daily_counts rename to domain_event_daily_counts_locked");
  await f.raw(`insert into invoices(id,company_id,customer_id,order_id,invoice_number,invoice_date,due_date,status,subtotal,grand_total,amount_paid,issued_at,place_of_supply_state_code)
    values($1,$2,$3,$4,'OMX/26-27/0388',current_date,current_date+30,'sent',36000,42480,0,now(),'27')`, [f.next(), i.company, i.customer2, o.order]);
  await tick();
  for (let n = 0; n < 4; n++) { await f.seed("update domain_event_deliveries set next_attempt_at=now()-interval '1 second' where state='pending' and attempts>0"); await tick(); }
  await f.raw("alter table domain_event_daily_counts_locked rename to domain_event_daily_counts");
  await tick();

  // One transaction means one now(): spread the alerts written above over the last hour, escalations newest, so lists
  // read in a real order.
  await f.seed(`update notifications n set created_at = n.created_at - make_interval(secs => x.rn * 37) from (select id, row_number() over (order by notification_type, title, id) rn from notifications
    where notification_type <> 'escalation' and created_at >= now() - interval '1 second') x where x.id = n.id`);
  // Delivery: push, email and WhatsApp through the real runner; then Meta's webhook reports delivered and read.
  const delivered = await fx.deliver();
  const sent = (await f.db.query("select provider_message_id, message_type, recipient_phone from outbound_messages where provider_message_id is not null order by created_at")).rows;
  const notice = sent.find(m => m.message_type === "dispatch_notice");
  const statuses = sent.map(m => ({ id: m.provider_message_id, status: "delivered", timestamp: String(Math.floor(Date.now() / 1000) - 600), recipient_id: m.recipient_phone }));
  await fx.webhook({ statuses });
  if (notice) await fx.webhook({ statuses: [{ id: notice.provider_message_id, status: "read", timestamp: String(Math.floor(Date.now() / 1000) - 300), recipient_id: notice.recipient_phone }] });
  if (notice) await fx.webhook({ contacts: [{ wa_id: "919820000002", profile: { name: "Sharma" } }], messages: [{ id: "wamid.IN.REPLY1", from: "919820000002", timestamp: String(Math.floor(Date.now() / 1000) - 120), type: "text",
    text: { body: "Received the dispatch details, thanks. Please send the LR copy and the test certificate." }, context: { id: notice.provider_message_id } }] });
  // The owner presses Approve on the quotation from their own phone.
  const approval = (await f.db.query("select payload from outbound_messages where message_type='approval_request' and recipient_user_id=$1", [i.owner])).rows[0];
  const sentApproval = (await f.db.query("select provider_message_id from outbound_messages where message_type='approval_request' and recipient_user_id=$1", [i.owner])).rows[0];
  const ownerButtons = fx.outbox.whatsapp.find(m => m.template?.name === "exos_approval_request" && m.to === "919811111111")?.template.components.filter(c => c.type === "button").map(c => c.parameters[0].payload);
  if (ownerButtons?.length) await fx.webhook({ messages: [{ id: "wamid.IN.BUTTON1", from: "919811111111", timestamp: String(Math.floor(Date.now() / 1000) - 60), type: "button", button: { text: "Approve", payload: ownerButtons[0] },
    context: { id: sentApproval?.provider_message_id } }] });
  const ownerNote = (await f.db.query("select id from notifications where recipient_role='factory_manager' and urgency='act_now' order by created_at desc limit 1")).rows[0];
  const breakdownEvent = (await f.db.query("select id from domain_events where event_type='machine.breakdown'")).rows[0];
  return { breakdown, breakdownEvent: breakdownEvent?.id, quote, weekly: weekly.id, daily: daily.id, delivered, approvalPayload: approval?.payload ?? null, ownerNote: ownerNote?.id, customer: i.customer2 };
}

export function commsScreens(fx, data) {
  const i = fx.ids;
  const u = (screen, user, extra = "") => `${fx.base}/?screen=${screen}&user=${user}${extra}`;
  return {
    events: u("events", i.owner), eventsFm: u("events", i.factory), event: u("event", i.owner, `&id=${data.breakdownEvent}`), eventsDb: u("events-db", i.factory),
    inboxFm: u("inbox", i.factory), inboxPm: u("inbox", i.productionManager), prefs: u("prefs", i.factory, "&push=BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U"),
    review: u("review", i.owner), deliveries: u("deliveries", i.owner), business: u("business", i.owner), outbox: u("outbox", i.salesManager), replies: u("replies", i.salesManager),
    customer: u("customer", i.sales, `&id=${data.customer}`), schedules: u("schedules", i.accounts), scheduleNew: u("schedule-new", i.accounts, "&module=invoices&view=status%3Dsent%26sort%3Ddue_date"),
    schedule: u("schedule", i.accounts, `&id=${data.weekly}`), scheduleWa: u("schedule", i.owner, `&id=${data.daily}`),
    excelEmail: `${fx.base}/email-attachment`, exportAccounts: `${fx.base}/export?user=${i.accounts}&module=invoices`
  };
}
