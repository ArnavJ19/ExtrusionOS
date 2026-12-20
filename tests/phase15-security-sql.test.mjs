import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { auditCoverageSchema, securityChecksSchema, SECURITY_CHECK_KEYS } from "../lib/governance/security.ts";

// Phase 15 (migration 20261216100000): the database security posture (§46) and the traceability of consequential
// records (§48), verified over the full migration chain. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload, actor = i.owner) => f.ap("governance_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });

async function asAnon(sql, params = []) {
  await f.db.exec("savepoint p15_anon; set local role anon;");
  try { return await f.db.query(sql, params); } finally { await f.db.exec("rollback to savepoint p15_anon;"); }
}

test("P15 §46: signed-out callers hold no table, view or sequence privilege; reviewed token functions still work", async () => {
  const left = (await f.db.query(`select c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p','v','m','S')
    and (case when c.relkind='S' then has_sequence_privilege('anon', c.oid, 'usage') or has_sequence_privilege('anon', c.oid, 'update')
      else has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update')
        or has_table_privilege('anon', c.oid, 'delete') or has_table_privilege('anon', c.oid, 'references') or has_table_privilege('anon', c.oid, 'trigger') end)`)).rows;
  assert.deepEqual(left, []);
  for (const table of ["orders", "invoices", "customers", "app_users", "audit_logs_enterprise"]) {
    await refused(asAnon(`select count(*) from public.${table}`), /permission denied/);
  }
  // The order-status link still answers a signed-out caller (an unknown token is invalid, not an error).
  assert.equal((await asAnon("select public.ap_order_status($1) r", ["0".repeat(64)])).rows[0].r.state, "invalid");
  // New tables do not hand privileges to signed-out callers.
  await f.db.query("create table public.p15_probe(id uuid primary key, company_id uuid)");
  assert.equal((await f.db.query("select has_table_privilege('anon','public.p15_probe','select') s, has_table_privilege('authenticated','public.p15_probe','trigger') t")).rows[0].s, false);
  assert.equal((await f.db.query("select has_table_privilege('authenticated','public.p15_probe','trigger') t")).rows[0].t, false);
});

test("P15 §46: every database security check passes over the full migration chain", async () => {
  const r = securityChecksSchema.parse(await cmd("security_checks"));
  assert.deepEqual(r.checks.map((c) => c.key).sort(), [...SECURITY_CHECK_KEYS].sort());
  const notPassing = r.checks.filter((c) => c.state !== "pass").map((c) => `${c.key}: ${JSON.stringify(c.objects)}`);
  assert.deepEqual(notPassing, []);
  // A weakened posture shows as a failed check, not a silent change.
  await f.db.exec("create table public.p15_open(id uuid primary key); grant select on public.p15_open to anon;");
  const after = securityChecksSchema.parse(await cmd("security_checks"));
  const rls = after.checks.find((c) => c.key === "rls_enabled"), anon = after.checks.find((c) => c.key === "anon_relation_privileges");
  assert.equal(rls.state, "fail"); assert.ok(rls.objects.includes("p15_open"));
  assert.equal(anon.state, "fail"); assert.ok(anon.objects.includes("p15_open"));
});

test("P15 §48: every consequential table is append-only or keeps its history; a change records previous and new values and the actor", async () => {
  const all = [];
  for (let page = 1; page < 30; page += 1) {
    const r = auditCoverageSchema.parse(await cmd("audit_coverage", { page }));
    all.push(...r.rows);
    if (all.length >= r.total) break;
  }
  assert.ok(all.length >= 80, `catalogue has ${all.length} tables`);
  assert.deepEqual(all.filter((r) => r.protection === "missing").map((r) => r.table), [], "every catalogued table exists");
  assert.deepEqual(all.filter((r) => r.protection === "gap").map((r) => r.table), [], "no consequential table is untraceable");
  const gapsOnly = auditCoverageSchema.parse(await cmd("audit_coverage", { protection: "gap" }));
  assert.equal(gapsOnly.total, 0);
  const fin = auditCoverageSchema.parse(await cmd("audit_coverage", { domain: "financial", search: "payment" }));
  assert.ok(fin.rows.length > 0 && fin.rows.every((r) => r.domain === "financial" && r.table.includes("payment")));

  // A newly traced table (price floors had neither a guard nor a history) now keeps previous and new values.
  const traced = all.find((r) => r.table === "price_floors");
  assert.equal(traced.protection, "history"); assert.deepEqual(traced.history, ["audit_row_change"]);
  const trig = (await f.db.query("select count(*)::int n from pg_trigger where tgname='p15_audit_history'")).rows[0].n;
  assert.ok(trig > 10, `${trig} tables gained the history trigger`);

  // A change to it is written with the previous and new values, actor, role and time; the audit row cannot be edited.
  const floor = f.next();
  await f.seed("insert into price_floors(id,company_id,alloy,floor_per_kg,status,reason,set_by) values($1,$2,'6063',240,'active','Opening floor for 6063',$3)", [floor, i.company, i.owner]);
  await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [i.owner]);
  await f.raw("update price_floors set floor_per_kg=255 where id=$1", [floor]);
  const log = (await f.db.query(`select actor_user_id, actor_role, previous_value, new_value, module_name, created_at from audit_logs_enterprise
    where entity_id=$1 and action_type='update_price_floors' order by created_at desc limit 1`, [floor])).rows[0];
  assert.ok(log, "the change is in the audit trail");
  assert.equal(log.actor_user_id, i.owner); assert.equal(log.actor_role, "owner"); assert.equal(log.module_name, "financial");
  assert.equal(Number(log.previous_value.floor_per_kg), 240); assert.equal(Number(log.new_value.floor_per_kg), 255);
  assert.deepEqual(Object.keys(log.new_value), ["floor_per_kg"], "only the changed field is recorded");
  await refused(f.raw("update audit_logs_enterprise set new_value='{}'::jsonb where entity_id=$1", [floor]), /./);

  // Write-once evidence keyed without a row id is append-only.
  for (const table of ["cycle_count_adjustments", "finance_purchase_match_approvals"]) assert.equal(all.find((r) => r.table === table).protection, "append_only");

  // A disabled trigger protects nothing: the table becomes a gap and the checks fail instead of passing silently.
  await f.db.exec("alter table public.price_floors disable trigger p15_audit_history; alter table public.audit_logs_enterprise disable trigger user;");
  const weakened = auditCoverageSchema.parse(await cmd("audit_coverage", { search: "price_floors" }));
  assert.equal(weakened.rows.find((r) => r.table === "price_floors").protection, "gap");
  const checks = securityChecksSchema.parse(await cmd("security_checks")).checks;
  assert.equal(checks.find((c) => c.key === "consequential_traceability").state, "fail");
  assert.ok(checks.find((c) => c.key === "consequential_traceability").objects.includes("price_floors"));
  assert.equal(checks.find((c) => c.key === "audit_append_only").state, "fail");
  assert.ok(checks.find((c) => c.key === "audit_append_only").objects.includes("audit_logs_enterprise"));
});

test("P15 security: governance reads are owner and admin only; inputs are validated", async () => {
  for (const actor of [i.sales, i.accounts, i.production, i.factory]) await refused(cmd("security_checks", {}, actor), /not|permission|denied|allowed/i);
  await refused(cmd("audit_coverage", { domain: "marketing" }), /Unknown domain/);
  await refused(cmd("audit_coverage", { protection: "maybe" }), /Unknown protection/);
  await refused(cmd("unknown"), /Unknown governance command/);
  assert.equal((await f.db.query("select has_function_privilege('anon','public.governance_command(text,jsonb)','execute') a")).rows[0].a, false);
  assert.ok(securityChecksSchema.parse(await cmd("security_checks", {}, i.admin)).checks.length > 0);
});
