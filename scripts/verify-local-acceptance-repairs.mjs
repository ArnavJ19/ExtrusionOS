import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { assertLocalAcceptanceTarget, localAcceptanceProject, localRows, localSql, sqlLiteral, sqlRelation } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 3, "Usage: verify-local-acceptance-repairs.mjs results.json");
assertLocalAcceptanceTarget();
const report = { project: localAcceptanceProject, hosted: false, historical_replay: false, checks: [], migrations: [] };
function digest() {
  const tables = localRows("select schemaname,tablename from pg_tables where schemaname in ('public','private') order by schemaname,tablename");
  return localRows(tables.map(({ schemaname, tablename }) => `select ${sqlLiteral(schemaname)} as schema,${sqlLiteral(tablename)} as table,
    count(*)::integer as rows,md5(coalesce(string_agg(to_jsonb(r)::text,E'\\n' order by to_jsonb(r)::text),'')) as digest
    from ${sqlRelation(schemaname, tablename)} r`).join(" union all "));
}
function add(name, callback) { callback(); report.checks.push({ name, status: "passed" }); }
const before = digest();
for (const file of ["20261020142106_posted_reservation_delivery_lifecycle.sql", "20261020162949_production_billet_material_normalization.sql"]) {
  const source = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8");
  localSql(source);
  report.migrations.push({ file, sha256: createHash("sha256").update(source).digest("hex") });
}
add("both local forward scripts leave all public/private business rows unchanged", () => assert.deepEqual(digest(), before));
report.business_tables_compared = before.length;
const permissions = localRows(`select n.nspname as schema,p.proname,p.prosecdef,p.proconfig,
  has_function_privilege('authenticated',p.oid,'execute') client,
  has_function_privilege('anon',p.oid,'execute') anonymous
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid in (
    'private.closed_reservation_has_exact_dispatch_posting(uuid,uuid)'::regprocedure,
    'private.assert_dispatch_ready(uuid)'::regprocedure,
    'private.save_production_job_atomic(uuid,jsonb,uuid[])'::regprocedure)`);
add("all three repaired private implementations deny direct client execution and retain fixed search paths", () => {
  assert.equal(permissions.length, 3);
  for (const row of permissions) {
    assert.equal(row.schema, "private"); assert.equal(row.prosecdef, true);
    assert.deepEqual(row.proconfig, ["search_path=public, private"]);
    assert.equal(row.client, false); assert.equal(row.anonymous, false);
  }
});
const normalize = (source) => source.replace(/--[^\r\n]*/g, "").replace(/\s+/g, " ").trim();
const currentBody = localRows("select prosrc from pg_proc where oid='private.save_production_job_atomic(uuid,jsonb,uuid[])'::regprocedure")[0].prosrc;
const oldSource = readFileSync(new URL("../supabase/migrations/20260809000004_production_billet_release_and_compat.sql", import.meta.url), "utf8");
const oldBody = oldSource.slice(oldSource.indexOf("as $$") + 5, oldSource.indexOf("$$;", oldSource.indexOf("as $$") + 5));
add("native production writer differs from the previous authority only in alloy trimming", () => assert.equal(
  normalize(currentBody.replace("lower(btrim(coalesce(b.alloy, ''))) <> lower(btrim(v_req_alloy))", "lower(coalesce(b.alloy, '')) <> lower(v_req_alloy)")), normalize(oldBody)));
const preflight = readFileSync(new URL("../sql/audit-deployment-preflight.sql", import.meta.url), "utf8")
  .replace(/^--[^\r\n]*/gm, "").split(/;\s*(?=\r?\n|$)/).map((source) => source.trim()).filter(Boolean);
assert.equal(preflight.length, 17);
report.preflight = preflight.map((query, index) => {
  assert.match(query, /^(with|select)\b/i);
  const rows = localRows(query);
  if (index === 3) return { group: index + 1, status: "open", rows,
    reason: "Catalog reconstruction does not fabricate the original migration ledger or prove historical lineage." };
  assert.ok(rows.length > 0, `Preflight group ${index + 1} has no evidence.`);
  for (const row of rows) {
    for (const key of ["present", "attached", "enabled", "profile_helper_present", "request_rls", "ledger_rls", "authenticated_read", "closed_posting_guard", "update_delete_guard_attached"])
      if (row[key] !== undefined && row[key] !== null) assert.equal(row[key], true, `${index + 1}: ${row.signature ?? row.name ?? row.relation} ${key}`);
    if (row.tgenabled !== undefined) assert.ok(["O", "A"].includes(row.tgenabled));
    if (row.security_definer !== undefined) {
      const invoker = row.name === "get_operation_database_page" || row.signature === "public.validate_completed_packaging_materials()";
      assert.equal(row.security_definer, !invoker, `${index + 1}: ${row.signature ?? row.name} security_definer`);
    }
    for (const key of ["anonymous_execute", "request_read", "request_write", "authenticated_insert", "authenticated_column_insert", "authenticated_update", "authenticated_column_update", "authenticated_delete", "anonymous_insert"])
      if (row[key] !== undefined) assert.equal(row[key], false, `${index + 1}: ${key}`);
    if (row.authenticated_execute !== undefined) {
      const publicReader = index === 0 || index === 14 || row.signature === "public.get_finished_production_readiness(uuid)";
      assert.equal(row.authenticated_execute, publicReader, `${index + 1}: ${row.signature ?? row.name} authenticated_execute`);
    }
  }
  return { group: index + 1, status: "passed", rows };
});
report.status = "passed_with_historical_acceptance_open";
writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ status: report.status, business_tables_compared: report.business_tables_compared,
  repair_checks: report.checks.length, preflight_passed: report.preflight.filter((row) => row.status === "passed").length,
  preflight_open: report.preflight.filter((row) => row.status === "open").length, hosted: false }, null, 2));
