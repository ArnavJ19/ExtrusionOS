import { readFileSync, readdirSync } from "node:fs";
import { replayMigrationChain } from "./lib/migration-chain-replay.mjs";
const partsDir = "C:/Users/arnav/AppData/Local/Temp/claude/f78a2487de0b5fcb/0a5db0e7-acb4-44d3-bb0a-737c07d04861/scratchpad/olo-apply/";
const targets = ["20261120100000_order_lifecycle_orchestration.sql", "20261120200000_order_lifecycle_orchestration_batch2.sql", "20261122100000_order_lifecycle_orchestration_batch3.sql"];
// Catalogue fingerprint of everything in public/private: functions (body + config), tables/columns, constraints, triggers, policies, indexes, grants.
const FP = `select 'fn' k, n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' name, md5(p.prosrc||coalesce(array_to_string(p.proconfig,','),'')||p.provolatile::text||p.prosecdef::text||coalesce(array_to_string(p.proacl,','),'')) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')
 union all select 'col', table_schema||'.'||table_name||'.'||column_name, md5(data_type||coalesce(column_default,'')||is_nullable) from information_schema.columns where table_schema in ('public','private')
 union all select 'con', conrelid::regclass::text||'.'||conname, md5(pg_get_constraintdef(oid)) from pg_constraint where connamespace in ('public'::regnamespace,'private'::regnamespace)
 union all select 'tg', tgrelid::regclass::text||'.'||tgname, md5(pg_get_triggerdef(oid)||tgenabled::text) from pg_trigger where not tgisinternal and tgrelid::regclass::text not like 'storage.%' and tgrelid::regclass::text not like 'auth.%'
 union all select 'pol', schemaname||'.'||tablename||'.'||policyname, md5(coalesce(qual,'')||coalesce(with_check,'')||cmd||array_to_string(roles,',')) from pg_policies where schemaname in ('public','private')
 union all select 'idx', schemaname||'.'||indexname, md5(indexdef) from pg_indexes where schemaname in ('public','private')
 union all select 'acl', n.nspname||'.'||c.relname, md5(coalesce(array_to_string(c.relacl,','),'')||c.relrowsecurity::text) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','v')`;
async function fingerprint(db) { const r = await db.query(FP); return new Map(r.rows.map(x => [x.k + ":" + x.name, x.h])); }
const full = await replayMigrationChain({ syntheticCompanies: false });
if (full.failures.length) throw Error(JSON.stringify(full.failures));
const a = await fingerprint(full.db); await full.db.close();
// Same chain, but each target file replaced by its parts, each part in its own transaction (as apply_migration runs it).
const mod = await import("./lib/migration-chain-replay.mjs");
const { PGlite } = await import("@electric-sql/pglite");
const parts = readdirSync(partsDir).filter(f => f.endsWith(".sql")).sort();
const orig = mod.migrationFiles;
let usedParts = 0;
// Re-run the replay by hand with the substitution.
const supa = new URL("../supabase/", import.meta.url);
const harness = readFileSync(new URL("./lib/migration-chain-replay.mjs", import.meta.url), "utf8");
const platform = harness.slice(harness.indexOf("const platform = `") + 18, harness.indexOf("`;", harness.indexOf("const platform = `")));
const { pgcrypto } = await import("@electric-sql/pglite/contrib/pgcrypto"); const { uuid_ossp } = await import("@electric-sql/pglite/contrib/uuid_ossp");
const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } }); await db.exec(platform);
for (const f of ["schema.sql", "rls.sql"]) await db.exec(readFileSync(new URL(f, supa), "utf8"));
for (const f of orig()) {
  const i = targets.indexOf(f);
  if (i < 0) { await db.exec(readFileSync(new URL("migrations/" + f, supa), "utf8")); continue; }
  for (const p of parts.filter(x => x.startsWith("b" + (i + 1) + "_"))) {
    try { await db.exec("begin;\n" + readFileSync(partsDir + p, "utf8") + "\ncommit;"); usedParts++; }
    catch (e) { throw Error(p + ": " + e.message); }
  }
}
const b = await fingerprint(db); await db.close();
const diff = []; for (const [k, h] of a) if (b.get(k) !== h) diff.push(k); for (const k of b.keys()) if (!a.has(k)) diff.push("extra " + k);
console.log("parts applied", usedParts, "catalogue entries", a.size, "differences", diff.length, diff.slice(0, 10));
