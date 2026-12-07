import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { replayMigrationChain } from "./lib/migration-chain-replay.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const { db, files, failures } = await replayMigrationChain();
try {
  if (failures.length) throw new Error(JSON.stringify(failures));
  const { rows } = await db.query(`
    with app_tables as materialized (
      select c.oid, n.nspname as schema_name, c.relname as table_name
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
    ), business_edges as materialized (
      select k.conrelid, k.confrelid
      from pg_catalog.pg_constraint k
      join app_tables source on source.oid = k.conrelid
      join app_tables target on target.oid = k.confrelid
      where k.contype = 'f' and k.conrelid <> k.confrelid
        and source.table_name not in ('companies', 'app_users', 'roles')
        and target.table_name not in ('companies', 'app_users', 'roles')
    ), routine_words as materialized (
      select distinct token.parts[1] as name
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      cross join lateral regexp_matches(lower(p.prosrc), '[a-z_][a-z_0-9]*', 'g') token(parts)
      where n.nspname in ('public', 'private') and p.prokind in ('f', 'p')
    )
    select t.schema_name, t.table_name,
      exists (select 1 from business_edges b where t.oid in (b.conrelid, b.confrelid)) as business_foreign_key,
      exists (select 1 from pg_catalog.pg_depend d where d.refobjid = t.oid
        and d.refclassid = 'pg_catalog.pg_class'::regclass
        and d.classid in ('pg_catalog.pg_proc'::regclass, 'pg_catalog.pg_rewrite'::regclass)) as routine_or_view_dependency,
      exists (select 1 from routine_words w where w.name = lower(t.table_name)) as mentioned_in_routine
    from app_tables t
    order by t.schema_name, t.table_name
  `);
  const withoutForeignKey = rows.filter(row => !row.business_foreign_key);
  const withoutRoutine = rows.filter(row => !row.routine_or_view_dependency && !row.mentioned_in_routine);
  const candidates = withoutRoutine.filter(row => !row.business_foreign_key);
  const applicationMentions = new Map(candidates.map(row => [row.table_name, []]));
  for (const file of globSync(["app/**/*.{js,jsx,ts,tsx}", "components/**/*.{js,jsx,ts,tsx}", "lib/**/*.{js,jsx,ts,tsx}"], { cwd: root }).sort()) {
    const identifiers = new Set(readFileSync(resolve(root, file), "utf8").match(/\b[a-z_][a-z_0-9]*\b/g) ?? []);
    for (const [table, mentions] of applicationMentions) {
      if (identifiers.has(table)) mentions.push(file.replaceAll("\\", "/"));
    }
  }
  console.log(JSON.stringify({
    replayed_files: files.length,
    tables_reviewed: rows.length,
    without_business_foreign_key: withoutForeignKey.length,
    without_detected_routine_or_view: withoutRoutine.length,
    candidate_tables: candidates.map(row => ({
      name: `${row.schema_name}.${row.table_name}`,
      app_mentions: applicationMentions.get(row.table_name),
    })),
  }, null, 2));
} finally {
  await db.close();
}
