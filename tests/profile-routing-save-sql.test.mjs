import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCommercialFixture } from "../scripts/lib/commercial-upgrade-fixture.mjs";

const migration = readFileSync(new URL("../supabase/migrations/20261228133000_fix_profile_routing_save.sql", import.meta.url), "utf8");
let f;
test.before(async () => { f = await createCommercialFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.db.exec("begin"); await f.actor(); await f.db.exec("set local role authenticated"); });
test.afterEach(async () => { await f.db.exec("rollback"); });

const save = (steps, profile = f.ids.profile) => f.db.query("select public.replace_profile_routing_atomic($1,$2)", [profile, JSON.stringify(steps)]);
const saved = async () => (await f.db.query(`select step_order, stage_name, is_required, department, estimated_duration_hours::float8 as hours, notes
  from public.profile_routing_steps where profile_id=$1 order by step_order`, [f.ids.profile])).rows;
async function refused(work, pattern) {
  await f.db.exec("savepoint refused");
  await assert.rejects(work, pattern);
  await f.db.exec("rollback to savepoint refused");
}

test("routing steps save in the order given, with trimmed text and defaults", async () => {
  await save([
    { stage_name: " Stretching ", is_required: true, department: "Press", estimated_duration_hours: 1.5, notes: " Check twist " },
    { stage_name: "Ageing", is_required: false, department: " ", estimated_duration_hours: null, notes: null },
    { stage_name: "Cutting" }
  ]);
  assert.deepEqual(await saved(), [
    { step_order: 1, stage_name: "Stretching", is_required: true, department: "Press", hours: 1.5, notes: "Check twist" },
    { step_order: 2, stage_name: "Ageing", is_required: false, department: null, hours: null, notes: null },
    { step_order: 3, stage_name: "Cutting", is_required: true, department: null, hours: null, notes: null }
  ]);
});

test("saving again replaces every earlier step, and a refused save keeps them", async () => {
  await save([{ stage_name: "Stretching" }, { stage_name: "Ageing" }, { stage_name: "Cutting" }]);
  await save([{ stage_name: "Cutting" }, { stage_name: "Stretching" }]);
  const current = await saved();
  assert.deepEqual(current.map(s => [s.step_order, s.stage_name]), [[1, "Cutting"], [2, "Stretching"]]);
  await refused(() => save([{ stage_name: "Packing" }, { stage_name: " " }]), /valid stage and duration/);
  await refused(() => save([]), /between 1 and 50 steps/);
  await f.actor(f.ids.sales);
  await refused(() => save([{ stage_name: "Packing" }]), /Permission denied/);
  await f.actor();
  assert.deepEqual(await saved(), current);
});

test("applying the repair again changes nothing", async () => {
  await f.db.exec("reset role");
  const body = async () => (await f.db.query("select prosrc from pg_proc where oid='private.replace_profile_routing_atomic(uuid,jsonb)'::regprocedure")).rows[0].prosrc;
  const before = await body();
  assert.doesNotMatch(before, /with ordinality as step\(\s+stage_name text/, "the form PostgreSQL refuses is gone");
  await f.db.exec(migration.replace(/^begin;$/m, "").replace(/^commit;$/m, ""));
  assert.equal(await body(), before);
});
