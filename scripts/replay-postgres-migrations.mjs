import { readFileSync } from "node:fs";
import { platform, baselineFiles, migrationFiles } from "./lib/migration-chain-replay.mjs";
import { localFsPostgres } from "./lib/fs-postgres-client.mjs";
import { verifyFsPostgres } from "./verify-fs-postgres.mjs";
import { verifyFsBatch2Postgres } from "./verify-fs-batch2-postgres.mjs";
import { verifyFsBatch3Postgres } from "./verify-fs-batch3-postgres.mjs";
import { verifyFsBatch4Postgres } from "./verify-fs-batch4-postgres.mjs";
import { verifyFsBatch5Postgres } from "./verify-fs-batch5-postgres.mjs";
import { verifyFsBatch6Postgres } from "./verify-fs-batch6-postgres.mjs";
import { verifyFsBatch7Postgres } from "./verify-fs-batch7-postgres.mjs";
import { verifyFsBatch8Postgres } from "./verify-fs-batch8-postgres.mjs";
import { verifyFsBatch9Postgres } from "./verify-fs-batch9-postgres.mjs";
import { verifyFsBatch10Postgres } from "./verify-fs-batch10-postgres.mjs";
import { verifyPhase19Postgres } from "./verify-phase19-postgres.mjs";
import { verifyCorePilotPeriodPostgres } from "./verify-core-pilot-period-postgres.mjs";

// Only a fresh, local database named fs_replay is accepted. Never targets hosted Supabase.
const pg = localFsPostgres();
const { sql } = pg;
const version = Number(sql("select current_setting('server_version_num');"));
if (version < 170000 || version >= 180000) throw Error(`PostgreSQL 17 required; server reports ${version}`);
if (sql("select count(*) from pg_class where relnamespace='public'::regnamespace and relkind in ('r','v','m');") !== "0") throw Error("Replay requires an empty database");
// Roles belong to the cluster, so a fresh database in a reused local test
// cluster can already have them. Keep existing roles and recreate schema only.
sql(platform.replace(/create role [a-z_]+(?: [a-z]+)*;/g, statement =>
  `do $role$ begin ${statement} exception when duplicate_object then null; end $role$;`));
// Supabase finds extensions through the search path of the database. Set it for the sessions that follow.
sql(`alter database fs_replay set search_path = "$user", public, extensions;`);
sql("create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key,name text not null);");
const supabase = new URL("../supabase/", import.meta.url);
for (const file of baselineFiles) sql(readFileSync(new URL(file, supabase), "utf8"));
const files = migrationFiles();
sql(files.map(file => {
  const version = file.slice(0, 14), name = file.slice(15, -4).replaceAll("'", "''");
  return `\\echo Replay ${file}\n${readFileSync(new URL(`migrations/${file}`, supabase), "utf8")}\n` +
    `insert into supabase_migrations.schema_migrations(version,name) values('${version}','${name}');`;
}).join("\n"));
sql(readFileSync(new URL("../sql/fs-schema-contracts.sql", import.meta.url), "utf8"));
console.log(`PostgreSQL ${version}: replayed ${baselineFiles.length} baselines and ${files.length} migrations; schema/security contracts passed.`);
if (!process.argv.includes("--batch-10-only")) {
  await verifyFsPostgres(pg);
  await verifyFsBatch2Postgres(pg);
  await verifyFsBatch3Postgres(pg);
  await verifyFsBatch4Postgres(pg);
  await verifyFsBatch5Postgres(pg);
  await verifyFsBatch6Postgres(pg);
  await verifyFsBatch7Postgres(pg);
  await verifyFsBatch8Postgres(pg);
  await verifyFsBatch9Postgres(pg);
}
await verifyFsBatch10Postgres(pg);
await verifyPhase19Postgres(pg);
await verifyCorePilotPeriodPostgres(pg);
