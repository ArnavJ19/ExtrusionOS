import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { baselineFiles, migrationFiles, postgresPlatform } from "./migration-chain-replay.mjs";

export const databaseUrl = process.env.EOS_CONTRACT_DATABASE_URL;
export const supabaseDir = new URL("../../supabase/", import.meta.url);

export function localDatabase(url = databaseUrl) {
  const parsed = new URL(url ?? "");
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error("EOS_CONTRACT_DATABASE_URL must point to a disposable local PostgreSQL database.");
  }
  return url;
}

export function postgres(command, args, { input, inheritOutput = false } = {}) {
  const program = process.env[`EOS_${command.toUpperCase()}`] || command;
  const result = spawnSync(program, args, {
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", inheritOutput ? "inherit" : "pipe", "inherit"],
    windowsHide: true
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
  return result.stdout;
}

export function sql(input, url = databaseUrl, inheritOutput = false) {
  return postgres("psql", ["-X", "-qAt", "--set=ON_ERROR_STOP=on", "--dbname", localDatabase(url)], { input, inheritOutput })?.trim();
}

export function replay() {
  if (sql("select to_regclass('public.companies') is null") !== "t") {
    throw new Error("Start with an empty app database before replaying the contracts.");
  }
  if (sql("select to_regclass('auth.users') is null") === "t") {
    const platform = postgresPlatform.replace(/create role [a-z_]+(?: [a-z]+)*;/g, statement =>
      `do $role$ begin ${statement} exception when duplicate_object then null; end $role$;`);
    sql(platform);
  }
  else sql("create schema if not exists private");

  const files = [...baselineFiles, ...migrationFiles().map(name => `migrations/${name}`)];
  const input = files.map(file => `\\echo Applying ${file}\n${readFileSync(new URL(file, supabaseDir), "utf8")}\n`).join("\n");
  sql(`set client_min_messages = warning; set search_path = public, extensions;\n${input}`, databaseUrl, true);
  console.log(`Replayed ${files.length} baseline and migration files.`);
}
