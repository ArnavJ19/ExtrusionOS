// Phase 17 (§52): helpers shared by the backup and restore scripts. PostgreSQL client programs are taken from
// EOS_PSQL, EOS_PG_DUMP and EOS_PG_RESTORE when set (full paths on Windows), otherwise from PATH.
import { spawn, spawnSync } from "node:child_process";

export function program(name) { return process.env[`EOS_${name.toUpperCase()}`] || name; }

export function args(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const [k, v] = a.slice(2).split("=", 2);
    out[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true);
  }
  return out;
}

/**
 * The connection string as PG* environment variables, so the password never appears in the computer's process list.
 * A password with an unescaped "@" is accepted: the last "@" ends it.
 */
export function connectionEnv(url) {
  const match = /^postgres(?:ql)?:\/\/([^?]*)(?:\?(.*))?$/i.exec(String(url ?? "").trim());
  if (!match) throw new Error("The database address must start with postgresql://");
  const at = match[1].lastIndexOf("@"), login = at < 0 ? "" : match[1].slice(0, at), colon = login.indexOf(":");
  const plain = (value) => { try { return decodeURIComponent(value); } catch { return value; } };
  const host = new URL(`http://${match[1].slice(at + 1)}`), options = new URLSearchParams(match[2] ?? "");
  const name = host.hostname.replace(/^\[|\]$/g, ""), local = ["localhost", "127.0.0.1", "::1"].includes(name);
  const env = { PGHOST: name, PGPORT: host.port || "5432", PGDATABASE: plain(host.pathname.slice(1)) || "postgres",
    PGSSLMODE: options.get("sslmode") ?? (local ? "prefer" : "require"), PGCONNECT_TIMEOUT: "20", PGCLIENTENCODING: "UTF8" };
  if (login) { env.PGUSER = plain(colon < 0 ? login : login.slice(0, colon)); if (colon >= 0) env.PGPASSWORD = plain(login.slice(colon + 1)); }
  return env;
}
const withConnection = (url) => ({ ...process.env, ...connectionEnv(url) });

/** Runs a query and returns its single text cell (psql -At). */
export function psql(url, query) {
  const r = spawnSync(program("psql"), ["-X", "-qAt", "--set=ON_ERROR_STOP=on"], { input: query, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: withConnection(url) });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`psql failed: ${(r.stderr || "").split("\n").find(Boolean) ?? r.status}`);
  return r.stdout.trim();
}

/** Starts a PostgreSQL client program, on the database at `url` when given, and returns the child (stdout piped, stderr collected). */
export function start(name, argv, url) {
  const child = spawn(program(name), argv, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: url ? withConnection(url) : process.env });
  child.stderrText = "";
  child.stderr.on("data", (d) => { child.stderrText += d; });
  child.done = new Promise((resolve, reject) => { child.on("error", reject); child.on("close", (code) => resolve(code)); });
  return child;
}

export function localUrl(url, what) {
  const parsed = new URL(url ?? "");
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error(`${what} must be a disposable PostgreSQL database on this machine (localhost); a restore drill never writes to a shared database.`);
  }
  return url;
}

// Business tables whose counts and newest timestamps go into the manifest. The newest timestamp after a restore is
// the "recovered data" moment that measures the data lost (RPO).
export const KEY_TABLES = ["companies", "app_users", "customers", "quotes", "orders", "production_jobs", "billet_batches",
  "profile_stock_batches", "dies", "dispatches", "invoices", "payments", "audit_logs_enterprise"];

/**
 * Holds a read-only repeatable-read transaction open and exports its snapshot, so the manifest counts and pg_dump read
 * exactly the same database state. Needs a direct or session connection (not a transaction-mode pooler).
 */
export async function holdSnapshot(url) {
  const child = spawn(program("psql"), ["-X", "-qAt", "--set=ON_ERROR_STOP=on"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: withConnection(url) });
  let out = "", err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  child.stdin.write("begin isolation level repeatable read read only;\nselect 'SNAPSHOT:' || pg_export_snapshot();\n");
  const deadline = Date.now() + 30_000;
  while (!/SNAPSHOT:\S+/.test(out)) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      throw new Error(`Could not export a database snapshot (${err.split("\n").find(Boolean) ?? "timeout"}). Use the direct or session connection, not the transaction pooler.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const id = /SNAPSHOT:(\S+)/.exec(out)[1];
  return { id, release: async () => { child.stdin.end("commit;\n"); await closed; } };
}

/** Counts, newest created_at and migration ledger size of a database, as one JSON value; inside `snapshotId` when given. */
export function snapshot(url, snapshotId = null) {
  const parts = KEY_TABLES.map((t) => `select '${t}' t, case when to_regclass('public.${t}') is null then null else (xpath('/row/n/text()', query_to_xml('select count(*) n from public.${t}', false, true, '')))[1]::text::bigint end n,
    case when exists (select 1 from information_schema.columns where table_schema='public' and table_name='${t}' and column_name='created_at')
      then (xpath('/row/m/text()', query_to_xml('select max(created_at) m from public.${t}', false, true, '')))[1]::text end newest`);
  const query = `select json_build_object(
    'tables', (select json_object_agg(t, json_build_object('rows', n, 'newest', newest)) from (${parts.join(" union all ")}) x),
    'newest_record_at', (select max(newest::timestamptz) from (${parts.join(" union all ")}) y),
    'migrations', case when to_regclass('supabase_migrations.schema_migrations') is null then null else
      (xpath('/row/n/text()', query_to_xml('select count(*) n from supabase_migrations.schema_migrations', false, true, '')))[1]::text::int end,
    'public_tables', (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p')),
    'extensions', (select json_agg(extname order by extname) from pg_extension where extname <> 'plpgsql'),
    'server_version', current_setting('server_version'))`;
  if (snapshotId && !/^[0-9A-F-]+$/i.test(snapshotId)) throw new Error("Unexpected snapshot identifier.");
  const text = snapshotId
    ? psql(url, `begin isolation level repeatable read read only;\nset transaction snapshot '${snapshotId}';\n${query};\ncommit;`)
    : psql(url, query);
  return JSON.parse(text.split("\n").filter((line) => line.startsWith("{")).pop());
}

// COPY text rows from the dump's auth.users, reduced to the columns the local platform stub has. Values stay in COPY
// escaping, so they load byte-for-byte.
export function authUsersCopy(sql) {
  const header = /^COPY auth\.users \(([^)]*)\) FROM stdin;$/m.exec(sql);
  if (!header) return null;
  const cols = header[1].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
  const keep = ["id", "email", "raw_user_meta_data", "raw_app_meta_data", "created_at"].filter((c) => cols.includes(c));
  const idx = keep.map((c) => cols.indexOf(c));
  const body = sql.slice(header.index + header[0].length + 1);
  const end = body.startsWith("\\.") ? 0 : body.indexOf("\n\\.");
  const rows = body.slice(0, end < 0 ? body.length : end).split("\n").filter(Boolean).map((line) => { const f = line.split("\t"); return idx.map((i) => f[i]).join("\t"); });
  return { sql: `COPY auth.users (${keep.join(", ")}) FROM stdin;\n${rows.join("\n")}${rows.length ? "\n" : ""}\\.\n`, rows: rows.length };
}
