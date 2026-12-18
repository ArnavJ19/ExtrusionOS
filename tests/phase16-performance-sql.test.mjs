import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { HEALTH_SIGNAL_KEYS, incidentListSchema, operationsHealthSchema, rpcLatencySchema } from "../lib/operations/health.ts";

// Phase 16 (migration 20261216200000): row-level policies evaluate the session helpers once per statement, business
// foreign keys are indexed, and the owner reads ~20 health signals and keeps an incident register. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload, actor = i.owner) => f.ap("operations_health_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const signal = (health, key) => health.signals.find((s) => s.key === key);

async function asUser(actor, sql, params = []) {
  await f.db.exec("savepoint p16_user; set local role authenticated;");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    return await f.db.query(sql, params);
  } finally { await f.db.exec("rollback to savepoint p16_user;"); }
}

test("P16 §49: every policy evaluates the session helpers once per statement, and isolation is unchanged", async () => {
  const bare = (await f.db.query(`select count(*)::int n from pg_policies where schemaname='public'
    and (coalesce(qual,'') ~ private.p16_initplan_pattern() or coalesce(with_check,'') ~ private.p16_initplan_pattern())`)).rows[0].n;
  assert.equal(bare, 0);
  const wrapped = (await f.db.query(`select count(*)::int n from pg_policies where schemaname='public' and coalesce(qual,'') ~ 'SELECT get_current_user_company_id\\(\\) AS'`)).rows[0].n;
  assert.ok(wrapped > 300, `${wrapped} policies read the company once per statement`);

  // The plan evaluates the company once (an init plan), not per row.
  const plan = (await asUser(i.owner, "explain select id from public.orders")).rows.map((r) => r["QUERY PLAN"]).join("\n");
  assert.match(plan, /InitPlan/);

  // Same answers as before: own company sees its orders, the foreign company sees none of them, signed-out sees nothing.
  const own = (await asUser(i.owner, "select count(*)::int n from public.orders")).rows[0].n;
  const total = (await f.db.query("select count(*)::int n from public.orders where company_id=$1", [i.company])).rows[0].n;
  assert.equal(own, total);
  assert.ok(total > 0);
  const foreign = (await asUser(i.foreign, "select count(*)::int n from public.orders where company_id=$1", [i.company])).rows[0].n;
  assert.equal(foreign, 0);
});

test("P16 §49: foreign keys to business records are indexed; the structural checks pass and detect a regression", async () => {
  const h = operationsHealthSchema.parse(await cmd("health"));
  assert.deepEqual(h.checks.filter((c) => c.state !== "pass").map((c) => `${c.key}: ${c.objects.join(", ")}`), []);
  const made = (await f.db.query("select count(*)::int n from pg_indexes where schemaname='public' and indexname like '%\\_p16fk\\_%'")).rows[0].n;
  assert.ok(made > 100, `${made} foreign-key indexes`);

  await f.db.exec(`create table public.p16_probe(id uuid primary key, order_id uuid references public.orders(id));
    alter table public.p16_probe enable row level security;
    create policy p16_probe_read on public.p16_probe for select using (get_current_user_company_id() is not null);`);
  const after = operationsHealthSchema.parse(await cmd("health"));
  const fk = after.checks.find((c) => c.key === "business_fk_indexes"), pol = after.checks.find((c) => c.key === "policy_initplan");
  assert.equal(fk.state, "fail"); assert.ok(fk.objects.some((o) => o.startsWith("p16_probe(order_id)")));
  assert.equal(pol.state, "fail"); assert.ok(pol.objects.includes("p16_probe.p16_probe_read"));
});

test("P16 §51: health signals come from the source records and turn to warn or fail with them", async () => {
  const before = operationsHealthSchema.parse(await cmd("health"));
  assert.deepEqual([...new Set(before.signals.map((s) => s.key))].sort(), [...HEALTH_SIGNAL_KEYS].sort());
  assert.equal(signal(before, "rpc_slow").state, "unknown", "no statement statistics in the test database");
  assert.equal(signal(before, "jobs_failed").state, "ok");
  assert.equal(signal(before, "event_emit_errors").state, "ok");

  for (let n = 0; n < 3; n += 1) {
    await f.seed(`insert into system_job_runs(company_id,job_key,window_key,trigger_source,status,started_at,finished_at)
      values($1,'intelligence.morning',$2,'cron','failed',now()-interval '1 hour',now())`, [i.company, `hour:2026121${n}T01`]);
  }
  await f.seed("insert into system_job_runs(company_id,job_key,window_key,trigger_source,status,started_at) values($1,'jobs.hourly','hour:20261215T02','cron','running',now()-interval '3 hours')", [i.company]);
  await f.seed("insert into domain_event_emit_errors(company_id,source_table,source_id,error) values($1,'orders',$2,'synthetic')", [i.company, f.next()]);
  await f.seed("insert into app_error_events(company_id,source,route,fingerprint,message) values($1,'server','/orders','0123456789abcdef','synthetic failure')", [i.company]);

  const after = operationsHealthSchema.parse(await cmd("health"));
  assert.equal(signal(after, "jobs_failed").state, "fail"); assert.equal(signal(after, "jobs_failed").value, 3);
  assert.equal(signal(after, "jobs_stale").state, "fail");
  assert.equal(signal(after, "jobs_silent").state, "ok");
  assert.equal(signal(after, "event_emit_errors").state, "warn");
  assert.equal(signal(after, "failed_transactions").state, "warn");
  assert.equal(signal(after, "failed_transactions").href, "/settings/system-health#activity");

  const latency = rpcLatencySchema.parse(await cmd("rpc_latency", { page: 1 }));
  assert.equal(latency.available, false);
});

test("P16 §51 review: a manual run does not prove the scheduler is alive, and failed customer messages raise the signal", async () => {
  // Only an old cron run and a fresh manual run: the scheduler is silent.
  await f.seed(`insert into system_job_runs(company_id,job_key,window_key,trigger_source,status,started_at,finished_at)
    values($1,'jobs.hourly','hour:20261201T01','cron','succeeded',now()-interval '40 hours',now()-interval '40 hours')`, [i.company]);
  await f.seed(`insert into system_job_runs(company_id,job_key,window_key,trigger_source,requested_by,status,started_at,finished_at)
    values($1,'jobs.hourly','manual:20261215T0100','manual',$2,'succeeded',now()-interval '5 minutes',now())`, [i.company, i.owner]);
  assert.equal(signal(operationsHealthSchema.parse(await cmd("health")), "jobs_silent").state, "fail", "manual run masks nothing");

  // A customer message that failed for good is out of the backlog, but the signal still asks for attention.
  assert.equal(signal(operationsHealthSchema.parse(await cmd("health")), "message_backlog").state, "ok");
  await f.seed(`insert into outbound_messages(company_id,channel,message_body,recipient_phone,status,created_at)
    values($1,'whatsapp','Synthetic dispatch note','919800000001','failed',now() - interval '1 hour')`, [i.company]);
  const after = signal(operationsHealthSchema.parse(await cmd("health")), "message_backlog");
  assert.equal(after.state, "fail", "a failed customer message fails the signal");
  assert.match(after.detail, /0 overdue, 1 failed/);
});

test("P16 §51: incidents are recorded, contained and resolved with the cause; they are traced and owner/admin only", async () => {
  await refused(cmd("incident.open", { title: "x", severity: "major" }), /title/);
  await refused(cmd("incident.open", { title: "Press 2 PLC readings missing", severity: "urgent" }), /Severity/);
  await refused(cmd("incident.open", { title: "Press 2 PLC readings missing", severity: "major", signal_key: "made_up" }), /Unknown health signal/);
  const opened = await cmd("incident.open", { title: "WhatsApp messages not sending", severity: "critical", signal_key: "message_backlog", impact: "Dispatch notes not reaching customers" });
  assert.equal(opened.status, "open");
  assert.equal(signal(operationsHealthSchema.parse(await cmd("health")), "incidents_open").state, "fail");

  await refused(cmd("incident.resolve", { id: opened.id, note: "fixed" }), /cause and fix/);
  await refused(cmd("incident.mitigate", { id: opened.id, note: "x" }), /contain/);
  assert.equal((await cmd("incident.mitigate", { id: opened.id, note: "Sent dispatch notes by SMS meanwhile" }, i.admin)).status, "mitigated");
  await refused(cmd("incident.mitigate", { id: opened.id, note: "Again contained" }), /Only an open incident/);
  assert.equal((await cmd("incident.resolve", { id: opened.id, note: "Access token had expired; renewed and resent the queue" })).status, "resolved");
  await refused(cmd("incident.resolve", { id: opened.id, note: "Resolved twice over here" }), /already resolved/);

  const active = incidentListSchema.parse(await cmd("incidents", { status: "active" }));
  assert.equal(active.total, 0);
  const done = incidentListSchema.parse(await cmd("incidents", { status: "resolved" }));
  assert.equal(done.total, 1);
  assert.equal(done.rows[0].mitigation, "Sent dispatch notes by SMS meanwhile");
  assert.equal(signal(operationsHealthSchema.parse(await cmd("health")), "incidents_open").state, "ok");
  // Search reads title, impact and resolution; sorting is server-side.
  await f.seed("update operational_incidents set opened_at = opened_at - interval '1 hour' where id=$1", [opened.id]); // one transaction shares now()
  await cmd("incident.open", { title: "Press 3 hydraulic leak", severity: "minor" });
  await cmd("incident.open", { title: "Weighbridge offline", severity: "critical", impact: "Gate passes written by hand" });
  assert.equal(incidentListSchema.parse(await cmd("incidents", { search: "token had expired" })).total, 1, "matches the resolution");
  assert.equal(incidentListSchema.parse(await cmd("incidents", { search: "100%_" })).total, 0, "LIKE wildcards are literal");
  const bySeverity = incidentListSchema.parse(await cmd("incidents", { status: "active", sort: "severity" }));
  assert.deepEqual(bySeverity.rows.map((r) => r.severity), ["critical", "minor"]);
  const oldest = incidentListSchema.parse(await cmd("incidents", { sort: "oldest" }));
  assert.equal(oldest.rows[0].title, "WhatsApp messages not sending");
  await refused(cmd("incidents", { sort: "random" }), /sort|Invalid/);

  // Every change is in the audit trail; signed-in users cannot change the register directly.
  const trail = (await f.db.query("select count(*)::int n from audit_logs_enterprise where entity_id=$1 and module_name='operations'", [opened.id])).rows[0].n;
  assert.ok(trail >= 3, `${trail} audit rows`);
  await refused(asUser(i.owner, "update public.operational_incidents set title='edited' where id=$1", [opened.id]), /permission denied/);
  assert.equal((await asUser(i.owner, "select count(*)::int n from public.operational_incidents")).rows[0].n, 3);
  assert.equal((await asUser(i.sales, "select count(*)::int n from public.operational_incidents")).rows[0].n, 0);

  for (const actor of [i.sales, i.accounts, i.production]) await refused(cmd("health", {}, actor), /not|permission|denied|allowed/i);
  await refused(cmd("incidents", { status: "closed" }), /Unknown status/);
  await refused(cmd("whatever"), /Unknown operations health command/);
  assert.equal((await f.db.query("select has_function_privilege('anon','public.operations_health_command(text,jsonb)','execute') a")).rows[0].a, false);
});
