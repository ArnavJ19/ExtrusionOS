import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";

// Rebuilds a database from nothing: Supabase platform stand-ins, the declared baseline
// (schema.sql, rls.sql), then every migration in file-name order. Local and in-memory only.
const supabaseDir = new URL("../../supabase/", import.meta.url);
export const baselineFiles = ["schema.sql", "rls.sql"];
export const migrationFiles = () => readdirSync(new URL("migrations/", supabaseDir)).filter(name => name.endsWith(".sql")).sort();
const migrationSource = file => readFileSync(new URL(file, supabaseDir), "utf8");
const extensions = { pgcrypto, pg_trgm, uuid_ossp };

export const postgresPlatform = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create role supabase_admin; create role authenticator;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create schema auth; create schema storage; create schema extensions; create schema private;
  grant usage on schema auth to anon, authenticated, service_role;
  create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
  set search_path = "$user", public, extensions;
  create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb, created_at timestamptz default now());
  create table auth.sessions(
    id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now(), refreshed_at timestamp, not_after timestamptz,
    aal text, user_agent text, ip inet
  );
  create table auth.mfa_factors(id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade);
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $$;
  create function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role') $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.email() returns text language sql stable as $$ select auth.jwt()->>'email' $$;
  create table storage.buckets(id text primary key, name text, owner uuid, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
    name text, owner uuid, metadata jsonb, path_tokens text[] generated always as (string_to_array(name, '/')) stored,
    created_at timestamptz default now(), updated_at timestamptz default now());
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  create function storage.filename(name text) returns text language sql immutable as $$ select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)] $$;
  create function storage.extension(name text) returns text language sql immutable as $$ select reverse(split_part(reverse(name), '.', 1)) $$;
`;
export const platform = postgresPlatform;

// The production chain allows one company (Omalco; 20261109000000_single_tenant_omalco.sql). Isolation tests still
// need a second, synthetic company to prove RLS and company scoping, so by default the replayed copy suspends that
// one guard after the chain is applied. Pass { syntheticCompanies: false } to test the guard itself.
const suspendSingleCompanyGuard = `do $$ begin
  if exists (select 1 from pg_trigger where tgname = 'trg_enforce_single_company' and tgrelid = 'public.companies'::regclass) then
    alter table public.companies disable trigger trg_enforce_single_company;
  end if;
end $$;`;

function replayFingerprint(files) {
  const hash = createHash("sha256").update(platform).update(suspendSingleCompanyGuard);
  for (const file of files) hash.update(file).update("\0").update(migrationSource(file)).update("\0");
  return hash.digest("hex");
}

export async function buildMigrationTestTemplate(path) {
  const files = [...baselineFiles, ...migrationFiles().map(name => `migrations/${name}`)];
  const fingerprint = replayFingerprint(files);
  const replay = await replayMigrationChain({ testTemplate: null });
  try {
    if (replay.failures.length) throw Error(JSON.stringify(replay.failures));
    if (fingerprint !== replayFingerprint(replay.files)) throw Error("Migration source changed while preparing the test database.");
    const archive = await replay.db.dumpDataDir("gzip");
    writeFileSync(path, Buffer.from(await archive.arrayBuffer()), { flag: "wx" });
    writeFileSync(`${path}.sha256`, fingerprint, { flag: "wx" });
  } finally {
    await replay.db.close();
  }
}

export async function replayMigrationChain({
  stopOnFailure = true, syntheticCompanies = true, throughMigration = null,
  testTemplate = process.env.EXTRUSIONOS_TEST_MIGRATION_TEMPLATE
} = {}) {
  const migrations = migrationFiles();
  if (throughMigration && !migrations.includes(throughMigration)) throw new Error(`Unknown replay boundary: ${throughMigration}`);
  const files = [...baselineFiles, ...migrations.filter(name => !throughMigration || name <= throughMigration).map(name => `migrations/${name}`)];
  if (testTemplate && stopOnFailure && syntheticCompanies && !throughMigration) {
    if (readFileSync(`${testTemplate}.sha256`, "utf8") !== replayFingerprint(files)) {
      throw Error("Migration source changed after preparing the test database. Restart this test run.");
    }
    const db = new PGlite({ extensions, loadDataDir: new Blob([readFileSync(testTemplate)]) });
    try {
      await db.exec('set search_path = "$user", public, extensions');
      return { db, files, applied: files.length, failures: [] };
    } catch (error) {
      await db.close();
      throw error;
    }
  }
  const db = new PGlite({ extensions });
  await db.exec(platform);
  const failures = [];
  let applied = 0;
  for (const file of files) {
    try {
      await db.exec(migrationSource(file));
      applied++;
    } catch (error) {
      failures.push({ file, message: error.message, detail: error.detail });
      try { await db.exec("rollback"); } catch {}
      if (stopOnFailure) break;
    }
  }
  if (syntheticCompanies && !failures.length) await db.exec(suspendSingleCompanyGuard);
  return { db, files, applied, failures };
}
