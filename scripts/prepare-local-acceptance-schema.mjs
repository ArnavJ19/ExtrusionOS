import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { assertLocalAcceptanceTarget, localRows, localSql, sqlIdentifier as ident,
  sqlLiteral as literal, sqlRelation as relation } from "./lib/local-acceptance-db.mjs";

// A catalog reconstruction tests current behavior, not historical migration execution.
assert.equal(process.argv.length, 3, "Usage: prepare-local-acceptance-schema.mjs metadata-only-catalog.json");
assertLocalAcceptanceTarget();
assert.equal(localRows("select count(*)::int as count from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind='r'")[0].count, 0,
  "The acceptance business schema must be empty; existing fixtures are never overwritten.");
const source = readFileSync(process.argv[2], "utf8");
const catalog = JSON.parse(source);
const own = (value) => ["public", "private"].includes(value.schema);
const tables = catalog.tables.filter((value) => own(value) && value.kind === "r");
assert.equal(tables.filter((table) => table.schema === "public").length, 175, "Review a changed public catalog before reconstructing it.");
assert.equal(tables.filter((table) => table.schema === "private").length, 7, "Review a changed private catalog before reconstructing it.");
const statements = ["begin; set local check_function_bodies=off; create schema if not exists private;"];
const enumSource = readFileSync(new URL("../supabase/migrations/0030_systems_configurator_phase_1.sql", import.meta.url), "utf8");
const enumStatements = [...enumSource.matchAll(/CREATE TYPE public\.([a-z_]+) AS ENUM\s*\(([\s\S]*?)\);/g)].map(([sql]) => `${sql};`);
assert.equal(enumStatements.length, 14);
statements.push(...enumStatements);
for (const table of tables) {
  const columns = catalog.columns.filter((column) => column.schema === table.schema && column.table === table.name);
  statements.push(`create table ${relation(table.schema, table.name)} (${columns.map((column) => {
    assert.equal(column.identity, "");
    const expression = column.generated ? ` generated always as (${column.default}) stored`
      : column.default ? ` default ${column.default}` : "";
    return `${ident(column.name)} ${column.type}${expression}${column.not_null ? " not null" : ""}`;
  }).join(",\n")});`);
}
statements.push(...catalog.functions.filter(own).map((value) => `${value.definition};`));
for (const constraint of catalog.constraints.filter((value) => own(value) && ["p", "u", "c", "x"].includes(value.type))) {
  statements.push(`alter table ${relation(constraint.schema, constraint.table)} add constraint ${ident(constraint.name)} ${constraint.definition};`);
}
for (const constraint of catalog.constraints.filter((value) => own(value) && value.type === "f")) {
  statements.push(`alter table ${relation(constraint.schema, constraint.table)} add constraint ${ident(constraint.name)} ${constraint.definition};`);
}
const constraintNames = new Set(catalog.constraints.filter(own).map((value) => `${value.schema}.${value.name}`));
statements.push(...catalog.indexes.filter((value) => own(value) && !constraintNames.has(`${value.schema}.${value.name}`)).map((value) => `${value.definition};`));
localSql(statements.join("\n") + "\ncommit;");

// View dependencies can span several masking projections; no definition is rewritten.
let pending = catalog.views.filter(own);
while (pending.length) {
  const remaining = [];
  for (const view of pending) {
    const options = catalog.tables.find((table) => table.schema === view.schema && table.name === view.name)?.options;
    try {
      localSql(`set check_function_bodies=off; create view ${relation(view.schema, view.name)}${options?.length ? ` with (${options.join(",")})` : ""} as ${view.definition}`);
    } catch (error) {
      remaining.push({ ...view, failure: error.message });
    }
  }
  if (remaining.length === pending.length) throw new Error(`Unresolved view dependencies: ${remaining.map((view) => `${view.name}: ${view.failure}`).join("\n")}`);
  pending = remaining;
}

const finish = ["begin; grant usage on schema private to anon, authenticated;"];
for (const table of tables) {
  if (table.rls) finish.push(`alter table ${relation(table.schema, table.name)} enable row level security;`);
  if (table.force_rls) finish.push(`alter table ${relation(table.schema, table.name)} force row level security;`);
}
for (const trigger of catalog.triggers.filter(own)) {
  finish.push(`${trigger.definition};`);
  const mode = { O: "enable", D: "disable", R: "enable replica", A: "enable always" }[trigger.enabled];
  assert.ok(mode, "Unknown trigger mode.");
  finish.push(`alter table ${relation(trigger.schema, trigger.table)} ${mode} trigger ${ident(trigger.name)};`);
}
for (const policy of catalog.policies.filter((value) => ["public", "private", "storage"].includes(value.schemaname))) {
  finish.push(`create policy ${ident(policy.policyname)} on ${relation(policy.schemaname, policy.tablename)} as ${policy.permissive} for ${policy.cmd}
    to ${policy.roles.map((role) => role === "public" ? "public" : ident(role)).join(",")}${policy.qual ? ` using (${policy.qual})` : ""}${policy.with_check ? ` with check (${policy.with_check})` : ""};`);
}

function grants(acl, objectKind, object, column = null) {
  assert.ok(acl, "Explicit saved ACL is required.");
  // aclexplode preserves PostgreSQL's privilege and grant-option semantics.
  return `do $acl$ declare r record; begin
    for r in select x.*, case when grantee=0 then 'PUBLIC' else quote_ident(pg_get_userbyid(grantee)) end recipient
      from aclexplode(${literal(acl)}::aclitem[]) x loop
      execute 'grant ' || r.privilege_type || ${literal(column ? ` (${ident(column)})` : "")} || ' on ${objectKind} ' || ${literal(object)} || ' to ' || r.recipient || case when r.is_grantable then ' with grant option' else '' end;
    end loop; end $acl$;`;
}
for (const table of catalog.tables.filter(own)) {
  const object = relation(table.schema, table.name);
  finish.push(`revoke all on table ${object} from public,anon,authenticated,service_role;`);
  if (table.acl) finish.push(grants(table.acl, "table", object));
}
for (const column of catalog.columns.filter((value) => own(value) && value.acl)) {
  finish.push(grants(column.acl, "table", relation(column.schema, column.table), column.name));
}
for (const fn of catalog.functions.filter(own)) {
  const object = `${relation(fn.schema, fn.name)}(${fn.identity_args})`;
  finish.push(`revoke all on function ${object} from public,anon,authenticated,service_role;`);
  finish.push(grants(fn.acl, "function", object));
}
for (const file of ["0036_phase_5_to_10_operational_hardening.sql", "0059_reports_storage_bucket.sql",
  "20260715020000_documents_storage_bucket.sql", "20260810040000_storage_and_catalog_policy_alignment.sql"]) {
  const sql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8");
  finish.push(...[...sql.matchAll(/insert into storage\.buckets\s*\([\s\S]*?;/gi)].map(([statement]) => statement));
}
finish.push("notify pgrst, 'reload schema'; commit;");
localSql(finish.join("\n"));
const repairs = ["20261020142106_posted_reservation_delivery_lifecycle.sql", "20261020162949_production_billet_material_normalization.sql"].map((file) => {
  const sql = readFileSync(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8");
  localSql(sql);
  return { file, sha256: createHash("sha256").update(sql).digest("hex") };
});
console.log(JSON.stringify({ status: "local_catalog_reconstructed", source_sha256: createHash("sha256").update(source).digest("hex"),
  tables: tables.length, views: catalog.views.filter(own).length, functions: catalog.functions.filter(own).length,
  policies: catalog.policies.length, native_auth_storage: true, historical_replay: false,
  local_forward_repairs: repairs }, null, 2));
