import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { GATE_KEYS, GATE_GUIDANCE, acceptanceHistorySchema, acceptanceStatusSchema, verdicts } from "../lib/go-live/acceptance.ts";

// Phase 20 (migration 20261216500000): the 27 mandatory go-live gates. Nothing passes without live records or a
// result a second person confirmed; engineering results count only for the commit they name; results are kept.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload, actor = i.owner) => f.ap("acceptance_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const status = async (payload = {}, actor = i.owner) => acceptanceStatusSchema.parse(await cmd("status", payload, actor));
const gate = (s, key) => s.gates.find((g) => g.key === key);
const uuid = (n) => `20200000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const commitA = "a".repeat(40), commitB = "b".repeat(40);
let today;

async function raw(sql, params = []) {
  await f.db.exec("savepoint p20_raw;");
  try { return await f.db.query(sql, params); } finally { await f.db.exec("rollback to savepoint p20_raw;"); }
}
async function asUser(actor, sql, params = []) {
  await f.db.exec("savepoint p20_user; set local role authenticated;");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    return (await f.db.query(sql, params)).rows;
  } finally { await f.db.exec("rollback to savepoint p20_user;"); }
}
async function record(n, gate_key, over = {}, actor = i.owner) {
  if (!today) today = (await f.db.query("select private.business_today()::text d")).rows[0].d;
  return cmd("evidence.record", { id: uuid(n), previous_id: null, gate_key, outcome: "passed", checked_on: today,
    reference: "Register page 14, signed by the department head", ...over }, actor);
}
const confirm = (id, actor = i.admin) => cmd("evidence.review", { id, decision: "confirmed", note: "Checked the signed register page against the records" }, actor);

test("P20 §55: every gate is mandatory and none passes on an empty factory or by average", async () => {
  const s = await status();
  assert.deepEqual(s.gates.map((g) => g.key).sort(), [...GATE_KEYS].sort());
  assert.equal(s.gates.length, 27);
  assert.deepEqual(Object.keys(s.tracks).sort(), ["engineering", "factory", "finance", "manufacturing"]);
  assert.equal(s.release_authorised, false); assert.equal(s.engineering_passed, false); assert.equal(s.factory_accepted, false);
  assert.equal(s.release_ref, null);
  for (const g of s.gates) {
    if (g.basis !== "automatic") assert.ok(g.blockers.includes("No result recorded"), `${g.key} needs a recorded result`);
    if (g.basis !== "automatic") assert.ok(g.key in GATE_GUIDANCE, `${g.key} has guidance`); else assert.ok(!(g.key in GATE_GUIDANCE), g.key);
  }
  for (const key of ["fac_backup_drill", "fac_offline", "fin_payment_controls", "mfg_opening_stock", "fac_walkthroughs"]) {
    assert.equal(gate(s, key).measured, "fail", key); assert.notEqual(gate(s, key).state, "passed", key);
  }
  assert.equal(gate(s, "eng_migration_reconciliation").measured, "unknown", "no function list means not checked");
  const v = verdicts(s);
  assert.equal(v.release.authorised, false); assert.equal(v.release.blocking, s.gates.filter((g) => g.state !== "passed").length);
  // Only owner and admin, and only the signed-in company.
  await refused(cmd("status", {}, i.productionManager), /not permitted/);
  await refused(cmd("status", {}, i.accounts), /not permitted/);
  await refused(cmd("status", { release_ref: "abc" }), /40-character/);
  await refused(cmd("status", { required_functions: ["drop table x"] }), /Invalid function name/);
});

test("pilot pricing gate holds until independent approval bands cover all quote amounts and both quote classes", async () => {
  const read = async () => gate(await status(), "fin_pricing_policies");
  const rule = (transaction_type, min_amount, max_amount) => f.ap("fs_authority", "save_rule", {
    transaction_type, min_amount, max_amount, approver_roles: ["owner", "admin"],
    second_approver_from: null, second_approver_roles: null, reason: "Synthetic approval band for pilot verification",
  }, i.owner);
  assert.equal((await read()).measured, "fail");
  await f.seed("insert into pricing_rules(company_id,code,version,name,charge_type,unit_basis,amount,effective_from,status,created_by,approved_by,approved_at) " +
    "values($1,'pilot_price',1,'Synthetic pricing fixture','minimum_charge','kg',25,current_date-1,'approved',$2,$3,now())",
  [i.company, i.owner, i.admin]);
  assert.match((await read()).measured_detail, /low_margin_quote, quote/);
  await rule("low_margin_quote", 0, null);
  await rule("quote", 0, 5000);
  await rule("quote", 6000, null);
  const missing = await read();
  assert.equal(missing.measured, "fail", "the gap 5,000–6,000 still permits fallback approval");
  assert.match(missing.measured_detail, /Publish complete authority bands for quote/);
  const bridge = await rule("quote", 5000, 6000);
  const covered = await read();
  assert.equal(covered.measured, "ok");
  assert.notEqual(covered.state, "passed", "policy coverage does not replace reviewed acceptance evidence");
  await f.ap("fs_authority", "retire_rule", { id: bridge.id, reason: "Testing retirement reopens the gap" }, i.owner);
  assert.equal((await read()).measured, "fail");
});

test("P20 §55: results are validated, idempotent, guarded against stale writes and kept unchanged", async () => {
  await refused(record(1, "fac_backup_drill"), /measured from the live records/);
  await refused(record(1, "mfg_genealogy", { outcome: "not_applicable" }), /cannot be marked not applicable/);
  await refused(record(1, "eng_release_gates"), /40-character commit/);
  await refused(record(1, "mfg_genealogy", { release_ref: commitA }), /Only an engineering result/);
  await refused(record(1, "mfg_genealogy", { reference: "https://user:pw@files.example/x" }), /without credentials/);
  await refused(record(1, "mfg_genealogy", { reference: "line one\nline two" }), /one line/);
  await refused(record(1, "mfg_genealogy", { checked_on: "2999-01-01" }), /not in the future/);
  await refused(record(1, "mfg_genealogy", {}, i.quality), /not permitted/);

  const first = await record(1, "mfg_genealogy");
  const again = await record(1, "mfg_genealogy");
  assert.equal(again.id, first.id, "a retry with the same request records once");
  await refused(record(1, "mfg_genealogy", { reference: "A different trace sheet" }), /already recorded a different result/);
  await refused(record(2, "mfg_genealogy"), /newer result/);
  const second = await record(2, "mfg_genealogy", { previous_id: first.id, outcome: "failed", reference: "Trace broke at the ageing oven batch" });
  assert.equal(second.previous_id, first.id);

  const history = acceptanceHistorySchema.parse(await cmd("history", { gate_key: "mfg_genealogy" }));
  assert.equal(history.total, 2); assert.equal(history.rows[0].id, second.id, "newest first");
  await refused(cmd("history", { gate_key: "nope" }), /Unknown gate/);

  await refused(raw("update public.acceptance_evidence set reference='edited by service' where id=$1", [first.id]), /kept/);
  await refused(raw("delete from public.acceptance_evidence where id=$1", [first.id]), /kept/);
  await refused(asUser(i.owner, "update public.acceptance_evidence set reference='edited' where id=$1", [first.id]), /permission denied/);
  assert.equal((await asUser(i.owner, "select id from public.acceptance_evidence")).length, 2);
  assert.equal((await asUser(i.production, "select id from public.acceptance_evidence")).length, 0, "other roles read nothing");
  assert.equal((await asUser(i.foreign, "select id from public.acceptance_evidence")).length, 0, "another company reads nothing");
  const trail = (await f.db.query("select count(*)::int n from audit_logs_enterprise where entity_id=$1", [first.id])).rows[0].n;
  assert.ok(trail >= 1, "results are in the audit trail");
});

test("P20 §55: a result counts only after a second person confirms it; a dispute or a failure blocks the gate", async () => {
  const r = await record(1, "mfg_hold_recall");
  assert.equal(gate(await status(), "mfg_hold_recall").state, "awaiting_review");
  await refused(confirm(r.id, i.owner), /second person/);
  await refused(cmd("evidence.review", { id: r.id, decision: "confirmed", note: "ok" }, i.admin), /at least 10/);
  await confirm(r.id);
  assert.equal(gate(await status(), "mfg_hold_recall").state, "passed");
  await refused(confirm(r.id), /already been reviewed/);

  const d = await record(2, "mfg_workflows");
  await cmd("evidence.review", { id: d.id, decision: "disputed", note: "The foundry head has not accepted the heat workflow" }, i.admin);
  const s = await status();
  assert.equal(gate(s, "mfg_workflows").state, "failed");
  assert.ok(gate(s, "mfg_workflows").blockers.includes("A second person disputed the result"));

  const failed = await record(3, "fin_dispatch_clearance", { outcome: "failed", reference: "Credit-hold dispatch went through in test 3" });
  await confirm(failed.id);
  assert.equal(gate(await status(), "fin_dispatch_clearance").state, "failed", "a confirmed failure is still a failure");

  // An older result cannot be reviewed once a newer one replaces it.
  const old = await record(4, "fin_tally");
  const newer = await record(5, "fin_tally", { previous_id: old.id, outcome: "not_applicable", reference: "Tally retired; accounts in ExtrusionOS since April" });
  await refused(confirm(old.id), /newer result replaced/);
  await confirm(newer.id);
  assert.equal(gate(await status(), "fin_tally").state, "passed", "not applicable, confirmed, passes a gate that allows it");
});

test("P20 §55: engineering results count only for the build that reports the commit they verified", async () => {
  const r = await record(1, "eng_release_gates", { release_ref: commitA, reference: "CI run 1234: lint, typecheck, unit, PGlite, browser, build green" });
  await confirm(r.id);
  assert.equal(gate(await status({ release_ref: commitA }), "eng_release_gates").state, "passed");
  const other = gate(await status({ release_ref: commitB }), "eng_release_gates");
  assert.equal(other.state, "open"); assert.match(other.blockers.join(" "), /Recorded for commit aaaaaaaaaaaa, not for this build/);
  assert.match(gate(await status(), "eng_release_gates").blockers.join(" "), /does not report its commit/);
});

test("P20 §55: measured gates read the live records they name", async () => {
  // Migration reconciliation: the functions this build calls.
  const m = gate(await status({ required_functions: ["acceptance_command", "missing_function_x"] }), "eng_migration_reconciliation");
  assert.equal(m.measured, "fail"); assert.match(m.measured_detail, /missing_function_x/);
  assert.equal(gate(await status({ required_functions: ["acceptance_command"] }), "eng_migration_reconciliation").measured, "ok");

  // Integrity: an unresolved critical incident blocks; resolved does not.
  assert.equal(gate(await status(), "eng_integrity_defects").measured, "ok");
  await f.seed("insert into operational_incidents(company_id,title,severity,opened_by) values($1,'Ledger drift on bundle B-12','critical',$2)", [i.company, i.owner]);
  assert.equal(gate(await status(), "eng_integrity_defects").measured, "fail");

  // Payment controls: a published payment authority rule.
  await f.seed(`insert into authority_rules(company_id,transaction_type,approver_roles,reason,created_by,created_by_name)
    values($1,'payment',array['owner'],'Every supplier payment needs the owner',$2,'Owner')`, [i.company, i.owner]);
  assert.equal(gate(await status(), "fin_payment_controls").measured, "ok");

  // Backup drill: a passed database restore confirmed by a second person, through the Phase 17 register.
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const backup = await f.ap("continuity_command", "backup.record", { kind: "database", taken_at: ago(120), location_label: "Office NAS, encrypted folder",
    off_provider: true, encryption: "aes-256-gcm", sha256: "a".repeat(64) }, i.owner);
  const drill = await f.ap("continuity_command", "drill.record", { kind: "database_restore", backup_id: backup.id, failure_at: ago(100), recovered_data_at: ago(110),
    started_at: ago(95), finished_at: ago(30), outcome: "passed", checks: [{ name: "Row counts match the backup", passed: true }] }, i.owner);
  assert.equal(gate(await status(), "fac_backup_drill").measured, "fail", "unreviewed drill does not count");
  await f.ap("continuity_command", "drill.review", { id: drill.id, decision: "confirmed", note: "Watched the restore; counts matched" }, i.admin);
  assert.equal(gate(await status(), "fac_backup_drill").state, "passed");

  // Equipment: an enabled device that is not commissioned blocks; with no device the measured part holds.
  assert.equal(gate(await status(), "fac_equipment").measured, "ok");
  await f.seed(`insert into private.foundry_edge_devices(company_id,code,label,kind,calibration_until,token_digest,configured_by)
    values($1,'WB-01','Gate weighbridge','weighbridge',current_date-1,'\\x00'::bytea,$2)`, [i.company, i.owner]);
  const eq = gate(await status(), "fac_equipment");
  assert.equal(eq.measured, "fail"); assert.match(eq.measured_detail, /1 not commissioned, 1 past calibration/);
});

test("P20 §55: walkthroughs are needed for every required role and every role in use, including the new manager roles", async () => {
  const before = gate(await status(), "fac_walkthroughs");
  assert.equal(before.measured, "fail");
  const readiness = (await asUser(i.owner, "select public.get_go_live_readiness() r"))[0].r;
  const s = await status();
  const inUse = Object.entries(readiness.roles).filter(([, v]) => v.active > 0).map(([k]) => k);
  const needed = [...new Set([...s.required_roles, ...inUse])];
  assert.ok(needed.length >= s.required_roles.length);
  if (!today) today = (await f.db.query("select private.business_today()::text d")).rows[0].d;
  let n = 100;
  for (const role of needed) {
    await f.db.exec("savepoint p20_w; set local role authenticated;");
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [i.owner]);
    await f.db.query("select public.record_go_live_evidence($1,null,$2,true,$3::date,'Walkthrough sheet signed')", [uuid(n++), `role:${role}`, today]);
    await f.db.exec("release savepoint p20_w; reset role;");
  }
  assert.equal(gate(await status(), "fac_walkthroughs").measured, "ok");
  // The manager roles added on 7 Dec 2026 are accepted by the walkthrough register.
  const roles = (await f.db.query("select private.go_live_roles() r")).rows[0].r;
  for (const role of ["sales_manager", "dispatch_manager", "factory_manager"]) assert.ok(roles.includes(role), role);
  const counted = (await asUser(i.owner, "select public.get_go_live_readiness() r"))[0].r.roles;
  assert.ok(Object.keys(counted).some((k) => ["sales_manager", "dispatch_manager", "factory_manager"].includes(k)), "manager accounts are counted");
});
