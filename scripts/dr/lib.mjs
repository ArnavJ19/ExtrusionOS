// Phase 17 (§52): helpers shared by the backup and restore scripts. PostgreSQL client programs are taken from
// EOS_PSQL, EOS_PG_DUMP and EOS_PG_RESTORE when set (full paths on Windows), otherwise from PATH.
import { spawn, spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";

export function program(name) { return process.env[`EOS_${name.toUpperCase()}`] || name; }

const verifiedDockerContainers = new Map();
const localPostgresHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const connectionOverrideFlags = new Set([
  "--host", "--hostaddr", "--port", "--username", "--service", "--service-file", "--conninfo", "-h", "-p", "-U", "-d",
]);

function inspectDockerContainer(docker, container) {
  const inspected = spawnSync(docker, ["inspect", "--format={{json .}}", container], { encoding: "utf8", windowsHide: true });
  if (inspected.error || inspected.status !== 0) throw new Error("The configured disposable PostgreSQL container could not be inspected.");
  try { return JSON.parse(inspected.stdout.trim()); }
  catch { throw new Error("Docker returned an invalid container inspection result."); }
}

function validatedContainerId(state) {
  const ports = [state.NetworkSettings?.Ports, state.HostConfig?.PortBindings].filter(Boolean);
  const networkMode = state.HostConfig?.NetworkMode ?? state.NetworkSettings?.NetworkMode ?? "bridge";
  const hasPublishedPorts = ports.some((bindings) => Object.values(bindings).some((value) =>
    value !== null && (!Array.isArray(value) || value.length > 0)));
  if (state.State?.Running !== true || state.Config?.Labels?.["codex.fs-replay"] !== "true" || hasPublishedPorts
    || ["host"].includes(networkMode) || /^container:/i.test(networkMode)
    || typeof state.Id !== "string" || !/^[a-f0-9]{64}$/i.test(state.Id)) {
    throw new Error("Docker client mode requires the same running codex.fs-replay=true container with no published ports.");
  }
  return state.Id;
}

function dockerDatabaseName(raw) {
  let dbUrl;
  try { dbUrl = new URL(raw); }
  catch { throw new Error("Docker DR database URLs must point to the local PostgreSQL container."); }

  let username;
  let database;
  try {
    username = decodeURIComponent(dbUrl.username);
    const path = dbUrl.pathname;
    if (!path.startsWith("/") || path.slice(1).includes("/")) throw new Error();
    database = decodeURIComponent(path.slice(1));
  } catch {
    throw new Error("Docker DR database URLs must use one valid database name.");
  }
  if (!["postgres:", "postgresql:"].includes(dbUrl.protocol) || !localPostgresHosts.has(dbUrl.hostname)
    || dbUrl.search !== "" || dbUrl.hash !== "" || !["", "5432"].includes(dbUrl.port)
    || !["", "postgres"].includes(username)) {
    throw new Error("Docker DR database URLs must use the local PostgreSQL container without connection overrides.");
  }
  return database;
}

function hasConnectionOverride(arg) {
  const option = arg.split("=", 1)[0];
  return connectionOverrideFlags.has(option) || /^-(?:h|p|U|d).+/.test(arg);
}

export function pgClient(name, argv, options = {}) {
  const env = options.env ?? process.env;
  const container = env.EOS_PG_DOCKER_CONTAINER;
  if (!container || !["psql", "pg_dump", "pg_restore"].includes(name)) return { command: program(name), argv, inputPath: null };
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(container)) throw new Error("EOS_PG_DOCKER_CONTAINER must be a simple container name or id.");

  const docker = env.EOS_DOCKER_BIN || "docker";
  const inspect = options.inspectContainer ?? inspectDockerContainer;
  const state = inspect(docker, container);
  const containerId = validatedContainerId(state);
  const verified = options.verifiedContainers ?? verifiedDockerContainers;
  const previousId = verified.get(container);
  if (previousId && previousId !== containerId) throw new Error("The inspected Docker container identity changed during this DR run.");
  verified.set(container, containerId);

  const forwarded = [...argv];
  if (forwarded.some(hasConnectionOverride)) {
    throw new Error("Docker DR client arguments cannot override the local database connection.");
  }
  let inputPath = null;
  const dbIndexes = forwarded.map((arg, index) => arg === "--dbname" || arg.startsWith("--dbname=") ? index : -1).filter((index) => index >= 0);
  if (dbIndexes.length > 1) throw new Error("Docker DR client arguments must contain a single database URL.");
  if (dbIndexes.length === 1) {
    const dbIndex = dbIndexes[0];
    const raw = forwarded[dbIndex] === "--dbname" ? forwarded[dbIndex + 1] : forwarded[dbIndex].slice("--dbname=".length);
    if (typeof raw !== "string" || !raw || raw.startsWith("-")) throw new Error("Docker DR client requires a valid local database URL.");
    const database = dockerDatabaseName(raw);
    if (database !== "fs_replay" && !/^restore_drill_[a-z0-9_-]+$/i.test(database)) {
      throw new Error("Docker DR checks are restricted to fs_replay and fresh restore_drill_* databases.");
    }
  } else if (name !== "pg_restore") {
    throw new Error("Docker DR database clients require a local database URL.");
  }
  if (name === "pg_restore" && forwarded.length > 0 && !forwarded.at(-1).startsWith("-")) {
    inputPath = forwarded.at(-1);
    forwarded.pop();
  }

  return {
    command: docker,
    argv: ["exec", ...(name === "pg_restore" || name === "psql" ? ["-i"] : []), "--env", "PGPASSWORD", "--user", "postgres", containerId, name, ...forwarded],
    inputPath,
  };
}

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

/** The program to run on the database at `url`: inside the disposable container when one is configured, otherwise directly. */
function connect(name, argv, url, options = {}) {
  const docker = Boolean((options.env ?? process.env).EOS_PG_DOCKER_CONTAINER);
  if (docker) {
    // The password goes through PGPASSWORD here too; pgClient refuses anything but the local container.
    const address = url ? new URL(url) : null, password = address?.password ? connectionEnv(url).PGPASSWORD : null;
    if (address) address.password = "";
    return { ...pgClient(name, address ? ["--dbname", address.href, ...argv] : argv, options), env: password ? { ...process.env, PGPASSWORD: password } : process.env };
  }
  return { ...pgClient(name, argv, options), env: url ? withConnection(url) : process.env };
}

/** Runs a query and returns its single text cell (psql -At). */
export function psql(url, query) {
  const client = connect("psql", ["-X", "-qAt", "--set=ON_ERROR_STOP=on"], url);
  const r = spawnSync(client.command, client.argv, { input: query, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: client.env });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`psql failed: ${(r.stderr || "").split("\n").find(Boolean) ?? r.status}`);
  return r.stdout.trim();
}

/** Starts a PostgreSQL client program, on the database at `url` when given, and returns the child (stdout piped, stderr collected). */
export function start(name, argv, url = null, options = {}) {
  const client = connect(name, argv, url, options);
  const launch = options.spawnClient ?? spawn;
  const readStream = options.createReadStream ?? createReadStream;
  const child = launch(client.command, client.argv, { stdio: [client.inputPath ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true, env: client.env });
  child.stderrText = "";
  child.stderr.on("data", (d) => { child.stderrText += d; });
  let inputError = null;
  let inputDone = Promise.resolve();
  if (client.inputPath) {
    inputDone = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const source = readStream(client.inputPath);
      source.once("error", () => {
        inputError = new Error("Could not read the restore archive input.");
        source.destroy();
        if (!child.killed) child.kill();
        finish();
      });
      source.once("end", finish);
      child.stdin.on("error", (error) => {
        if (error.code !== "EPIPE") {
          inputError = new Error("Could not stream the restore archive to the PostgreSQL client.");
          source.destroy();
          if (!child.killed) child.kill();
        }
        finish();
      });
      source.pipe(child.stdin);
    });
  }
  const closed = new Promise((resolve, reject) => { child.on("error", reject); child.on("close", (code) => resolve(code)); });
  child.done = Promise.all([closed, inputDone]).then(([code]) => {
    if (inputError) throw inputError;
    return code;
  });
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
  const client = connect("psql", ["-X", "-qAt", "--set=ON_ERROR_STOP=on"], url);
  const child = spawn(client.command, client.argv, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: client.env });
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
