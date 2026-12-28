import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { CONTINUITY_SIGNAL_KEYS, backupListSchema, continuityStatusSchema, drillListSchema, drillSchema } from "../lib/continuity/continuity.ts";

// Phase 17 (migration 20261216300000): backup receipts and recovery drills, append-only, with a second-person review;
// continuity signals; the recovery objectives are reported met only by a confirmed restore drill within target.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload, actor = i.owner) => f.ap("continuity_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const signal = (status, key) => status.signals.find((s) => s.key === key);
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const sha = "a".repeat(64);

async function raw(sql, params = []) {
  await f.db.exec("savepoint p17_raw;");
  try { return await f.db.query(sql, params); } finally { await f.db.exec("rollback to savepoint p17_raw;"); }
}

async function asUser(actor, sql, params = []) {
  await f.db.exec("savepoint p17_user; set local role authenticated;");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    return await f.db.query(sql, params);
  } finally { await f.db.exec("rollback to savepoint p17_user;"); }
}

const databaseBackup = (over = {}) => cmd("backup.record", { kind: "database", taken_at: ago(120), location_label: "Office NAS, encrypted folder",
  off_provider: true, encryption: "aes-256-gcm", sha256: sha, size_bytes: 52_000_000, tool: "backup-database.mjs", ...over });
const restoreDrill = (backup, over = {}) => cmd("drill.record", { kind: "database_restore", backup_id: backup, failure_at: ago(100),
  recovered_data_at: ago(110), started_at: ago(95), finished_at: ago(30), outcome: "passed",
  checks: [{ name: "Row counts match the backup", passed: true }, { name: "Owner reads orders through RLS", passed: true }], ...over });

test("P17 §52: before any backup or drill every continuity check says so, and objectives are not demonstrated", async () => {
  const s = continuityStatusSchema.parse(await cmd("status", { required_functions: ["continuity_command", "orders_does_not_exist_fn"] }));
  assert.deepEqual([...new Set(s.signals.map((x) => x.key))].sort(), [...CONTINUITY_SIGNAL_KEYS].sort());
  assert.equal(s.objectives.rpo_minutes, 1440); assert.equal(s.objectives.rto_minutes, 480);
  assert.equal(s.objectives.status, "approved"); assert.equal(s.objectives.demonstrated, false);
  for (const key of ["objectives", "database_backup", "files_backup", "removable_copy", "database_restore_drill", "rollback_drill", "manual_factory_drill"]) assert.equal(signal(s, key).state, "fail", key);
  assert.deepEqual(s.compatibility, { checked: 2, missing: ["orders_does_not_exist_fn"] });
  assert.equal(signal(s, "schema_compatibility").state, "fail");
  const none = continuityStatusSchema.parse(await cmd("status"));
  assert.equal(signal(none, "schema_compatibility").state, "unknown");
  await refused(cmd("status", { required_functions: ["Drop table x"] }), /Invalid function name/);
});

test("P17 §52: backup receipts refuse credentials and unencrypted off-provider copies; they are kept and never edited", async () => {
  await refused(databaseBackup({ location_label: "s3://AKIA:secret@bucket/backups" }), /without credentials/);
  await refused(databaseBackup({ location_label: "https://x.blob.core.windows.net/b?sig=abc" }), /without credentials/);
  await refused(databaseBackup({ encryption: "provider_managed" }), /encrypted by the backup script/);
  await refused(databaseBackup({ sha256: undefined }), /SHA-256/);
  await refused(databaseBackup({ taken_at: new Date(Date.now() + 3600_000).toISOString() }), /future/);
  const provider = await cmd("backup.record", { kind: "database", taken_at: ago(60), location_label: "Supabase daily backup", off_provider: false, encryption: "provider_managed" });
  const s1 = continuityStatusSchema.parse(await cmd("status"));
  assert.equal(signal(s1, "database_backup").state, "fail", "a provider backup is not an off-provider copy");

  const { id } = await databaseBackup();
  const s2 = continuityStatusSchema.parse(await cmd("status"));
  assert.equal(signal(s2, "database_backup").state, "ok"); assert.equal(signal(s2, "database_backup").value, 2);
  const list = backupListSchema.parse(await cmd("backups", { kind: "database" }));
  assert.equal(list.total, 2); assert.equal(list.rows[0].id, provider.id, "newest first");

  await refused(asUser(i.owner, "update public.continuity_backups set location_label='edited' where id=$1", [id]), /permission denied/);
  await refused(raw("update public.continuity_backups set location_label='edited by service' where id=$1", [id]), /kept/);
  await refused(raw("delete from public.continuity_backups where id=$1", [id]), /kept/);
  const trail = (await f.db.query("select count(*)::int n from audit_logs_enterprise where entity_id=$1", [id])).rows[0].n;
  assert.ok(trail >= 1, "receipt is in the audit trail");
});

test("P17 §52: drills measure RPO and RTO, need a second person, and only a confirmed passed restore within target demonstrates the objectives", async () => {
  const { id: backup } = await databaseBackup();
  const files = await cmd("backup.record", { kind: "files", taken_at: ago(200), location_label: "Office NAS, files folder", off_provider: true, encryption: "aes-256-gcm", sha256: sha, object_count: 40 });
  await refused(restoreDrill(files.id), /restores a database backup/);
  await refused(restoreDrill(backup, { recovered_data_at: undefined }), /newest record/);
  await refused(restoreDrill(backup, { recovered_data_at: ago(90) }), /cannot be newer than the failure/);
  await refused(restoreDrill(backup, { started_at: ago(200) }), /failure comes before recovery/);
  await refused(restoreDrill(backup, { checks: [{ name: "Counts", passed: false }] }), /cannot be recorded as passed/);
  await refused(restoreDrill(backup, { checks: [] }), /between 1 and 30 checks/);
  await refused(cmd("drill.record", { kind: "manual_factory", backup_id: backup, failure_at: ago(60), started_at: ago(50), finished_at: ago(10), outcome: "passed", checks: [{ name: "Paper register entered", passed: true }] }), /Only a restore drill/);

  const drill = drillSchema.parse(await restoreDrill(backup));
  assert.equal(drill.rpo_minutes, 10); assert.equal(drill.rto_minutes, 65);
  assert.equal(drill.meets_objectives, false, "not yet reviewed");
  let s = continuityStatusSchema.parse(await cmd("status"));
  assert.equal(s.objectives.demonstrated, false);
  assert.equal(signal(s, "drills_unreviewed").state, "warn");
  assert.equal(signal(s, "database_restore_drill").state, "fail");

  await refused(cmd("drill.review", { id: drill.id, decision: "confirmed", note: "I checked the counts myself" }), /second person/);
  await refused(cmd("drill.review", { id: drill.id, decision: "confirmed", note: "ok" }, i.admin), /at least 10/);
  const reviewed = drillSchema.parse(await cmd("drill.review", { id: drill.id, decision: "confirmed", note: "Watched the restore; counts and RLS read matched" }, i.admin));
  assert.equal(reviewed.meets_objectives, true);
  await refused(cmd("drill.review", { id: drill.id, decision: "disputed", note: "Changing my mind later" }, i.admin), /already been reviewed/);
  s = continuityStatusSchema.parse(await cmd("status"));
  assert.equal(s.objectives.demonstrated, true); assert.equal(s.objectives.demonstrated_by, drill.id);
  assert.equal(signal(s, "objectives").state, "ok"); assert.equal(signal(s, "database_restore_drill").state, "ok");
  assert.equal(signal(s, "drills_unreviewed").state, "ok");

  // A restore from an old backup passes its checks but loses more than a day of data, beyond the approved limit.
  const slow = drillSchema.parse(await restoreDrill(backup, { started_at: ago(95), finished_at: ago(0), failure_at: ago(100), recovered_data_at: ago(1700) }));
  await cmd("drill.review", { id: slow.id, decision: "confirmed", note: "Restore was correct but slow" }, i.admin);
  const slowRead = drillListSchema.parse(await cmd("drills", { kind: "database_restore" })).rows.find((d) => d.id === slow.id);
  assert.equal(slowRead.rpo_minutes, 1600); assert.equal(slowRead.meets_objectives, false, "1,600 minutes of data lost exceeds one day");

  // Reviewed drills are kept: the review cannot be changed and nothing else can be edited.
  await refused(raw("update public.continuity_drills set review_note='rewritten afterwards' where id=$1", [drill.id]), /kept/);
  await refused(raw("update public.continuity_drills set outcome='failed' where id=$1", [drill.id]), /kept/);
});

test("P17 §52 review: registers search and sort on the server, and a drill can pick any backup, not only the first page", async () => {
  for (let n = 0; n < 12; n += 1) await databaseBackup({ taken_at: ago(300 + n * 60), location_label: n === 11 ? "Office safe USB drive" : `NAS share ${n}`, size_bytes: 1_000_000 * (n + 1) });
  await cmd("backup.record", { kind: "files", taken_at: ago(30), location_label: "Office NAS files folder", off_provider: true, encryption: "aes-256-gcm", sha256: "b".repeat(64), object_count: 0 });
  const page1 = backupListSchema.parse(await cmd("backups", {}));
  assert.equal(page1.rows.length, 10); assert.equal(page1.total, 13);
  assert.equal(backupListSchema.parse(await cmd("backups", { search: "safe usb" })).total, 1, "case-insensitive search of the location");
  assert.equal(backupListSchema.parse(await cmd("backups", { search: "50%_" })).total, 0, "LIKE wildcards are literal");
  assert.equal(backupListSchema.parse(await cmd("backups", { sort: "largest" })).rows[0].size_bytes, 12_000_000);
  assert.equal(backupListSchema.parse(await cmd("backups", { sort: "oldest" })).rows[0].location_label, "Office safe USB drive");
  // The drill form asks for up to 50 of one kind: the oldest database backup and the files backup are both selectable.
  const forDrill = backupListSchema.parse(await cmd("backups", { kind: "database", limit: 50 }));
  assert.equal(forDrill.rows.length, 12);
  assert.ok(forDrill.rows.some((b) => b.location_label === "Office safe USB drive"));
  assert.equal(backupListSchema.parse(await cmd("backups", { kind: "files", limit: 50 })).rows.length, 1);
  await refused(cmd("backups", { sort: "random" }), /sort|Invalid/);
  assert.ok(backupListSchema.parse(await cmd("backups", { limit: 500 })).rows.length <= 50, "the database caps a page at 50");

  const oldDb = forDrill.rows.find((b) => b.location_label === "Office safe USB drive");
  await restoreDrill(oldDb.id, { notes: "Quarterly restore from the safe copy" });
  await restoreDrill(forDrill.rows[0].id, { started_at: ago(95), finished_at: ago(15), notes: "Monthly restore" });
  assert.equal(drillListSchema.parse(await cmd("drills", { search: "safe copy" })).total, 1);
  assert.equal(drillListSchema.parse(await cmd("drills", { sort: "slowest" })).rows[0].notes, "Monthly restore");
});

test("P17 §52: shared-device sign-ins and offline conflicts show; the registers are owner/admin only and not reachable signed out", async () => {
  await f.seed(`insert into floor_operator_tokens(company_id,device_actor_id,operator_id,method,issued_at,expires_at)
    values($1,$2,$3,'pin',now()-interval '14 hours',now()+interval '10 minutes')`, [i.company, i.production, i.owner]);
  const s = continuityStatusSchema.parse(await cmd("status"));
  assert.equal(signal(s, "shared_device_sessions").state, "warn"); assert.equal(signal(s, "shared_device_sessions").value, 1);
  assert.equal(signal(s, "offline_conflicts").state, "ok");

  await databaseBackup();
  assert.equal((await asUser(i.owner, "select count(*)::int n from public.continuity_backups")).rows[0].n, 1);
  assert.equal((await asUser(i.sales, "select count(*)::int n from public.continuity_backups")).rows[0].n, 0);
  assert.equal((await asUser(i.foreign, "select count(*)::int n from public.continuity_backups")).rows[0].n, 0);
  for (const actor of [i.sales, i.accounts, i.production]) await refused(cmd("status", {}, actor), /not|permission|denied|allowed/i);
  await refused(cmd("drills", { kind: "picnic" }), /Unknown drill kind/);
  await refused(cmd("whatever"), /Unknown continuity command/);
  for (const t of ["continuity_backups", "continuity_drills"]) {
    assert.equal((await f.db.query(`select has_table_privilege('anon','public.${t}','select') a`)).rows[0].a, false);
    assert.equal((await f.db.query(`select has_table_privilege('authenticated','public.${t}','insert') a`)).rows[0].a, false);
  }
  assert.equal((await f.db.query("select has_function_privilege('anon','public.continuity_command(text,jsonb)','execute') a")).rows[0].a, false);
});
