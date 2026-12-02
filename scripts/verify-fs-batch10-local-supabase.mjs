import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { baselineFiles, migrationFiles } from "./lib/migration-chain-replay.mjs";

const { FS_LOCAL_SUPABASE_PROJECT_ID: project, FS_LOCAL_SUPABASE_URL: rawUrl,
  FS_LOCAL_SUPABASE_ANON_KEY: anonKey, FS_LOCAL_SUPABASE_SERVICE_KEY: serviceKey,
  FS_REPLAY_DOCKER_BIN: docker = "docker" } = process.env;
const url = new URL(rawUrl ?? "http://invalid");
assert(/^eos-fs10-[a-z0-9-]+$/.test(project ?? ""), "Use a disposable Supabase project with an eos-fs10- prefix");
assert(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && url.port && url.pathname === "/"
  && !url.username && !url.password && !url.search && !url.hash, "Use a loopback Supabase API URL");
assert(anonKey && serviceKey, "Use only keys returned by Supabase CLI status for this disposable project");

const args = ["exec", "-i", `supabase_db_${project}`, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"];
function sql(input) {
  const result = spawnSync(docker, args, { input, encoding: "utf8", timeout: 180_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) {
    const file = result.stdout?.split(/\r?\n/).findLast(line => line.startsWith("Replay "));
    const reason = result.stderr?.split(/\r?\n/).filter(line => /^(ERROR|DETAIL|HINT|CONTEXT):/.test(line)).slice(-12).join("\n");
    throw Error([file, reason || result.error?.message || "Local Supabase command failed"].filter(Boolean).join("\n"));
  }
  return result.stdout.trim();
}
if (process.argv.includes("--verify-existing")) {
  assert.equal(sql("select to_regclass('public.stock_opening_count_reviews') is not null;"), "t", "Replay Batch 10 before verifying the stack");
} else {
  assert.equal(sql("select count(*) from pg_tables where schemaname='public';"), "0", "Local Supabase replay requires an empty application schema");
  const dir = new URL("../supabase/", import.meta.url);
  const pathNames = [...baselineFiles, ...migrationFiles().map(file => `migrations/${file}`)];
  try {
    sql(`create schema if not exists private;
      set search_path=public,extensions;
      ${pathNames.map(file => `\\echo Replay ${file}\n${readFileSync(new URL(file, dir), "utf8")}`).join("\n")}
      notify pgrst, 'reload schema';`);
  } catch (error) {
    throw Error(`Local Auth and Storage platform replay failed. ${error.message}`);
  }
  console.log(`Local Supabase PostgreSQL replayed ${pathNames.length} application SQL files.`);
}

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(url.origin, serviceKey, options);
const company = randomUUID();
const foreignCompany = randomUUID();
const actors = [
  { key: "owner", role: "owner", company }, { key: "viewer", role: "viewer", company },
  { key: "production", role: "production", company }, { key: "inactive", role: "owner", company, inactive: true },
  { key: "foreign", role: "owner", company: foreignCompany }
];
const password = `Local-Only-${randomUUID()}`;
for (const actor of actors) {
  actor.email = `${actor.key}-${randomUUID()}@example.test`;
  const created = await admin.auth.admin.createUser({ email: actor.email, password, email_confirm: true });
  assert.ifError(created.error);
  actor.id = created.data.user.id;
}

const heat = randomUUID();
const foreignHeat = randomUUID();
sql(`begin; set local session_replication_role=replica;
  insert into public.companies(id,name) values('${company}','FS10 Local Test'),('${foreignCompany}','FS10 Foreign Test');
  insert into public.app_users(id,company_id,email,full_name,role,is_active) values ${actors.map(a =>
    `('${a.id}','${a.company}','${a.email}','FS10 ${a.key}','${a.role}',${!a.inactive})`).join(",")};
  insert into public.foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,status) values
    ('${heat}','${company}','FS10-LOCAL-HEAT','FS10-F1',1,'6063','F',1000,152,1,'planned'),
    ('${foreignHeat}','${foreignCompany}','FS10-FOREIGN-HEAT','FS10-F1',1,'6063','F',1000,152,1,'planned');
  commit;`);

const clients = {};
for (const actor of actors) {
  const client = createClient(url.origin, anonKey, options);
  const signed = await client.auth.signInWithPassword({ email: actor.email, password });
  assert.ifError(signed.error);
  assert.ok(signed.data.session?.access_token);
  const identity = await client.auth.getUser();
  assert.ifError(identity.error);
  assert.equal(identity.data.user?.id, actor.id);
  clients[actor.key] = client;
}

const { owner, viewer, production, foreign, inactive } = clients;
const anon = createClient(url.origin, anonKey, options);
const argsForHeat = { p_kind: "heat", p_reference: heat, p_page: 1 };
for (const authorized of [owner, viewer, production]) {
  const result = await authorized.rpc("get_metal_trace", argsForHeat);
  assert.ifError(result.error);
  assert.equal(result.data.id, heat);
}
for (const refused of [foreign, inactive, anon]) assert.ok((await refused.rpc("get_metal_trace", argsForHeat)).error);
const approval = { p_request: randomUUID(), p_stage: "extrusion", p_kg: 0.25, p_percent: 0.5, p_reference: "Synthetic FS10 tolerance approval" };
assert.ok((await viewer.rpc("approve_metal_tolerance", approval)).error);
assert.equal((await owner.rpc("approve_metal_tolerance", approval)).data, 1);
assert.equal((await owner.rpc("get_metal_balance", { p_stage: "extrusion" })).data?.policy?.revision, 1);
assert.equal((await foreign.rpc("get_metal_balance", { p_stage: "extrusion" })).data?.policy, null);
assert.ok((await viewer.from("stock_opening_count_reviews").select("request_id")).error);

let checks = 0;
for (const bucket of ["documents", "technical-drawings", "maintenance-bills"]) {
  const name = `${company}/fs10-acceptance/${randomUUID()}.pdf`;
  const alias = `${company}/fs10-acceptance/${randomUUID()}.pdf`;
  const outside = `${foreignCompany}/fs10-acceptance/${randomUUID()}.pdf`;
  const first = "%PDF-1.4\nFS10 synthetic count sheet\n%%EOF\n";
  const replacement = `${first}Verified measurement fixture\n`;
  const payload = value => new Blob([value], { type: "application/pdf" });
  const store = owner.storage.from(bucket);
  assert.ifError((await store.upload(name, payload(first))).error);
  const authorizedRead = await viewer.storage.from(bucket).download(name);
  assert.ifError(authorizedRead.error);
  assert.equal(await authorizedRead.data.text(), first);
  for (const denied of [foreign, inactive, anon]) assert.ok((await denied.storage.from(bucket).download(name)).error, `${bucket} denied read`);
  assert.ok((await owner.storage.from(bucket).upload(outside, payload(first))).error);
  assert.ok((await viewer.storage.from(bucket).upload(alias, payload(first))).error);
  assert.ok((await store.move(name, outside)).error);
  assert.ifError((await store.upload(name, payload(replacement), { upsert: true })).error);
  assert.ifError((await store.copy(name, alias)).error);
  const copied = await store.download(alias);
  assert.ifError(copied.error);
  assert.equal(await copied.data.text(), replacement);
  await viewer.storage.from(bucket).remove([name]);
  assert.ifError((await store.download(name)).error);
  assert.ifError((await store.remove([name, alias])).error);
  assert.ok((await store.download(name)).error);
  checks += 13;
}
console.log(`Local Auth signed in ${actors.length} users. Signed-in RPC and ${checks} Storage transfer assertions passed across three private buckets.`);
