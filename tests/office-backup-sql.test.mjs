import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { backupListSchema, continuityStatusSchema } from "../lib/continuity/continuity.ts";

// FS-45 (migration 20261228100000): the office computer's own receipts, the weekly pen drive reminder to the owner
// and the warning when a night was missed.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => {
  await f.start();
  // The function records for the one real company, the first created; the fixture adds a foreign company beside it.
  await f.seed("update companies set created_at=now()-interval '1 year' where id=$1", [i.company]);
});
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload, actor = i.owner) => f.ap("continuity_command", command, payload ?? {}, actor);
const signal = async (key) => continuityStatusSchema.parse(await cmd("status")).signals.find((s) => s.key === key);
const hoursAgo = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
const rows = async (sql, params) => (await f.db.query(sql, params)).rows;
let n = 0;
const receipt = (over = {}) => ({ kind: "database", taken_at: hoursAgo(2), sha256: (++n).toString(16).padStart(64, "0"), size_bytes: 5_000_000, tool: "backup-database.mjs",
  medium: "cloud_folder", location_label: "Google Drive (company account)", ...over });
const record = async (over) => (await rows("select private.record_office_backup($1) id", [receipt(over)]))[0].id;
const watch = async () => (await rows("select private.ap_job_execute($1,'backup.watch',null) r", [i.company]))[0].r;
const open = () => rows("select recipient_role, notification_type, severity, title, body, action_link from notifications where company_id=$1 and condition_key like 'backup-%' and resolved_at is null order by title, recipient_role", [i.company]);
async function refused(work, pattern) {
  await f.db.exec("savepoint r"); try { await assert.rejects(work(), pattern); } finally { await f.db.exec("rollback to savepoint r"); }
}
/** Moves a receipt back in time, as if it had been recorded then (receipts themselves can never be edited). */
const backdate = (id, hours) => f.seed("update continuity_backups set taken_at=now()-make_interval(hours=>$2), recorded_at=now()-make_interval(hours=>$2) where id=$1", [id, hours]);

test("FS-45: the office computer records its own receipt once, and the register says who and where", async () => {
  const first = receipt();
  const id = (await rows("select private.record_office_backup($1) id", [first]))[0].id;
  assert.equal((await rows("select private.record_office_backup($1) id", [first]))[0].id, id, "a retry returns the same receipt");
  const pen = (await rows("select private.record_office_backup($1) id", [{ ...first, medium: "removable", location_label: "Owner's pen drive" }]))[0].id;
  assert.notEqual(pen, id, "the same archive on the pen drive is a second copy");
  const list = backupListSchema.parse(await cmd("backups", { kind: "database" }));
  assert.deepEqual(list.rows.map((r) => [r.medium, r.recorded_via, r.recorded_by]).sort(), [["cloud_folder", "office_computer", null], ["removable", "office_computer", null]]);
  assert.equal((await signal("database_backup")).state, "ok");
  assert.equal((await signal("removable_copy")).state, "ok");
  assert.ok((await rows("select count(*)::int n from audit_logs_enterprise where entity_id=$1", [id]))[0].n >= 1, "in the audit trail");
});

test("FS-45: a receipt without a checksum, with a password in the place, from the future or with extra fields is refused", async () => {
  await refused(() => record({ sha256: null }), /off_provider|sha256/);
  await refused(() => record({ location_label: "https://drive.test/x?token=abc" }), /location_label/);
  await refused(() => record({ taken_at: hoursAgo(-2) }), /future/);
  await refused(() => record({ medium: "other" }), /where the copy is kept/);
  await refused(() => record({ company_id: i.company }), /Unknown backup receipt/);
  for (const role of ["anon", "authenticated", "service_role"]) {
    assert.equal((await rows("select has_function_privilege($1,'private.record_office_backup(jsonb)','execute') a", [role]))[0].a, false, role);
  }
  // A person's receipt still needs the person.
  await refused(() => f.db.query("insert into continuity_backups(company_id,kind,taken_at,location_label,off_provider,encryption) values($1,'database',now(),'Somewhere',false,'provider_managed')", [i.company]), /recorder_check/);
});

test("FS-45: before the first nightly backup the owner is told once a week that it is not set up", async () => {
  assert.equal((await watch()).alerts, 1);
  assert.equal((await watch()).alerts, 0, "not again the same week");
  const [notice, ...rest] = await open();
  assert.equal(rest.length, 0);
  assert.equal(notice.recipient_role, "owner"); assert.match(notice.title, /not set up/); assert.equal(notice.action_link, "/settings/continuity/weekly");
  await record();
  assert.equal((await open()).length, 0, "the first backup closes it");
});

test("FS-45: the owner is asked every week for the pen drive copy, and the copy closes the reminder", async () => {
  await record();
  assert.equal((await watch()).alerts, 1);
  const [ask] = await open();
  assert.equal(ask.recipient_role, "owner"); assert.equal(ask.notification_type, "backup_due"); assert.match(ask.title, /pen drive/); assert.match(ask.body, /No pen drive copy has been recorded yet/);
  assert.equal((await watch()).alerts, 0, "one open reminder a week");
  const pen = await record({ medium: "removable", location_label: "Owner's pen drive" });
  assert.equal((await open()).length, 0);
  assert.equal((await watch()).alerts, 0, "nothing to ask for after the copy");

  // A week later it asks again and replaces the earlier reminder.
  await backdate(pen, 24 * 7 + 2);
  await f.seed("update notifications set condition_key='backup-weekly:2000-01-03:r:owner' where condition_key like 'backup-weekly:%'");
  assert.equal((await watch()).alerts, 1);
  assert.match((await open())[0].body, /last pen drive copy was made on/);
  assert.equal((await signal("removable_copy")).state, "warn");
  await backdate(pen, 24 * 15);
  assert.equal((await signal("removable_copy")).state, "fail");

  // A copy recorded by hand counts too.
  await cmd("backup.record", { kind: "database", taken_at: hoursAgo(3), location_label: "Owner's pen drive", off_provider: true, encryption: "aes-256-gcm", sha256: "f".repeat(64), medium: "removable" });
  assert.equal((await open()).length, 0);
  assert.equal((await signal("removable_copy")).state, "ok");
});

test("FS-45: a missed night warns owner and admin once a day, becomes critical after three days, and the next backup closes it", async () => {
  const night = await record(); await record({ medium: "removable", location_label: "Owner's pen drive" });
  await backdate(night, 20);
  assert.equal((await watch()).alerts, 0, "last night's backup is recent enough");
  await backdate(night, 34);
  assert.equal((await watch()).alerts, 2);
  let notices = await open();
  assert.deepEqual(notices.map((x) => x.recipient_role), ["admin", "owner"]);
  assert.ok(notices.every((x) => x.severity === "warning" && /missing/.test(x.title)));
  assert.equal((await watch()).alerts, 0, "once a day");
  await backdate(night, 24 * 4);
  await f.seed("update notifications set condition_key=replace(condition_key, private.business_today()::text, '2000-01-01') where condition_key like 'backup-missed:%'");
  assert.equal((await watch()).alerts, 2);
  notices = await open();
  assert.equal(notices.length, 2, "yesterday's warning is replaced"); assert.ok(notices.every((x) => x.severity === "critical"));
  await record();
  assert.equal((await open()).length, 0);
});

test("FS-45: the check runs with the other morning jobs", async () => {
  assert.deepEqual(await rows("select schedule from private.ap_job_registry() where job_key='backup.watch'"), [{ schedule: "morning" }]);
  const run = (await rows("select private.ap_job_once($1,'backup.watch',private.ap_job_window('manual',now()),'manual',$2) r", [i.company, i.owner]))[0].r;
  assert.equal(run.state, "succeeded", JSON.stringify(run));
});
