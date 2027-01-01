import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPhase4Fixture, ids } from "../scripts/lib/fs-phase4-fixture.mjs";

// Owner decisions of 28 Dec 2026: FS-65 (invoice weight basis) and FS-84 (8-year retention), recorded by migration
// 20261229100000_owner_decisions_28dec.sql. Expected values are the decisions themselves, not read back from the migration.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
// The fixture creates its company after the migration chain has run, so the migration found no company when the chain
// replayed. Run the migration file itself again inside this test's transaction, now that the company exists.
const migration = readFileSync(new URL("../supabase/migrations/20261229160000_owner_decisions_28dec_fix.sql", import.meta.url), "utf8");
const first = readFileSync(new URL("../supabase/migrations/20261229100000_owner_decisions_28dec.sql", import.meta.url), "utf8");
test.beforeEach(async () => {
  await f.start();
  await f.seed("update companies set name = 'Omalco Extrusion' where id = $1", [ids.company]);
  await f.seed(migration);
});
test.afterEach(async () => { await f.rollback(); });
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];

test("FS-65 invoices bill actual weighed kg with a 3% allowed difference, recorded as the owner's decision", async () => {
  const p = await one("select company_id, invoice_basis, default_tolerance_percent::float8 tol, decided_by_name, reason from public.weight_basis_policy");
  assert.ok(p, "policy row exists");
  assert.equal(p.company_id, ids.company, "recorded for Omalco, not another company");
  assert.equal(p.invoice_basis, "actual_weighed");
  assert.equal(p.tol, 3);
  assert.match(p.decided_by_name, /Owner/);
  assert.match(p.reason, /28 Dec 2026/);
  const ev = await one("select count(*)::int n from public.weight_basis_events where field in ('invoice_basis','default_tolerance_percent')");
  assert.equal(ev.n, 2, "both changes are in the audit trail");
});

test("FS-65 a tolerance the owner already saved is kept, and an unchanged tolerance is not logged as a change", async () => {
  await f.seed("update public.weight_basis_policy set invoice_basis = null, default_tolerance_percent = 5 where company_id = $1", [ids.company]);
  const before = await one("select count(*)::int n from public.weight_basis_events");
  await f.seed(migration);
  const p = await one("select invoice_basis, default_tolerance_percent::float8 tol from public.weight_basis_policy where company_id = $1", [ids.company]);
  assert.equal(p.invoice_basis, "actual_weighed");
  assert.equal(p.tol, 5, "the owner's 5% stays");
  const after = await one("select count(*)::int n from public.weight_basis_events");
  assert.equal(after.n - before.n, 1, "only the basis change is logged; the tolerance did not change");
});

const undecided = (tolerance) => f.seed(`update public.weight_basis_policy set invoice_basis = null, default_tolerance_percent = ${tolerance}, decided_by = null, decided_by_name = null where company_id = $1`, [ids.company]);
const tolerance = async () => (await one("select default_tolerance_percent::float8 tol from public.weight_basis_policy where company_id = $1", [ids.company])).tol;

test("FS-65 both files in order: a saved tolerance the first file replaced is put back once, with an audit entry", async () => {
  await undecided(5);
  await f.seed(first);
  assert.equal(await tolerance(), 3, "the first file replaces the saved 5%");
  const events = async () => (await one("select count(*)::int n from public.weight_basis_events")).n, before = await events();
  await f.seed(migration);
  assert.equal(await tolerance(), 5, "the saved 5% is back");
  assert.equal(await events() - before, 1);
  await f.seed(migration);
  assert.equal(await tolerance(), 5);
  assert.equal(await events() - before, 1, "a second run changes nothing");
});

test("FS-65 both files in order: 3% stays where nothing was saved, and where someone has decided since", async () => {
  await undecided("null");
  await f.seed(first); await f.seed(migration);
  assert.equal(await tolerance(), 3, "no earlier tolerance to put back");
  await undecided(5);
  await f.seed(first);
  await f.seed("update public.weight_basis_policy set decided_by = $2, decided_by_name = 'Owner in the app' where company_id = $1", [ids.company, ids.owner]);
  await f.seed(migration);
  assert.equal(await tolerance(), 3, "a later decision in the app is kept");
});

test("FS-84 business records are kept 8 years and nothing is purged automatically", async () => {
  const r = await one("select soft_delete_retention_days, export_retention_days, audit_log_retention_days, auto_purge_enabled from public.data_retention_settings");
  assert.ok(r, "retention row exists");
  assert.equal(r.soft_delete_retention_days, 2922);
  assert.equal(r.export_retention_days, 2922);
  assert.equal(r.audit_log_retention_days, 2922);
  assert.equal(r.auto_purge_enabled, false);
});
