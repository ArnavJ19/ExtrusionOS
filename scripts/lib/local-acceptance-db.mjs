import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

export const localAcceptanceProject = "extrusionos-acceptance-20261020";
export const localAcceptanceContainer = `supabase_db_${localAcceptanceProject}`;
export const dockerExecutable = process.platform === "win32"
  ? join(process.env.ProgramFiles || "C:\\Program Files", "Docker", "Docker", "resources", "bin", "docker.exe")
  : "docker";

export function assertLocalAcceptanceTarget() {
  assert.equal(process.env.EXTRUSIONOS_LOCAL_ACCEPTANCE_CONFIRM, "isolated-local-supabase",
    "Set the explicit local acceptance confirmation before using disposable fixtures.");
  const result = spawnSync(dockerExecutable, ["inspect", "--format", "{{json .Config.Labels}}", localAcceptanceContainer], {
    encoding: "utf8", timeout: 15_000,
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr || "The dedicated local acceptance container must be running.");
  assert.equal(JSON.parse(result.stdout)["com.supabase.cli.project"], localAcceptanceProject);
}

export function localSql(sql, database = "postgres", user = "postgres") {
  assert.ok(["postgres", "extrusionos_full_replay"].includes(database), "Unexpected acceptance database.");
  assert.ok(["postgres", "supabase_admin"].includes(user), "Unexpected local database user.");
  const result = spawnSync(dockerExecutable, ["exec", "-i", localAcceptanceContainer,
    "psql", "-X", "-qAt", "-U", user, "-d", database, "-v", "ON_ERROR_STOP=1"], {
    input: sql, encoding: "utf8", timeout: 120_000, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "Local SQL failed.");
  return result.stdout.trim();
}

export function localRows(query, database = "postgres") {
  return JSON.parse(localSql(`select coalesce(json_agg(row_to_json(acceptance_row)), '[]'::json)
    from (${query.replace(/;\s*$/, "")}) acceptance_row;`, database));
}

export const sqlLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;
export const sqlIdentifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
export const sqlRelation = (schema, name) => `${sqlIdentifier(schema)}.${sqlIdentifier(name)}`;

export async function holdLocalLock(sql) {
  assertLocalAcceptanceTarget();
  const child = spawn(dockerExecutable, ["exec", "-i", localAcceptanceContainer,
    "psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "", failure = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("Local lock barrier timed out.")); }, 15_000);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.stderr.on("data", (data) => { failure += data; });
    child.stdout.on("data", (data) => {
      output += data;
      if (output.includes("ACCEPTANCE_BARRIER")) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (code) => { if (!output.includes("ACCEPTANCE_BARRIER")) { clearTimeout(timer); reject(new Error(failure || `Barrier exited ${code}.`)); } });
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.stdin.write(`begin;\n${sql};\n\\echo ACCEPTANCE_BARRIER\n`);
  await ready;
  return async () => { child.stdin.end("rollback;\n\\q\n"); await exited; };
}

export async function raceLocalRequests(entry, barrierSql, functionName, calls) {
  const release = await holdLocalLock(barrierSql);
  const pending = calls.map((run) => Promise.resolve().then(run));
  let blocked = [];
  try {
    for (let index = 0; index < 80; index++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      blocked = localRows(`select pid,wait_event_type,wait_event,pg_blocking_pids(pid) as blockers from pg_stat_activity
        where pid<>pg_backend_pid() and state='active' and wait_event_type='Lock'
        and query ilike ${sqlLiteral(`%${functionName}%`)}`);
      if (blocked.length >= calls.length) break;
    }
    assert.equal(new Set(blocked.map((row) => row.pid)).size, calls.length,
      "Every concurrent HTTP request must be observed in a separate blocked PostgreSQL backend.");
    entry.independent_backends = blocked;
  } finally {
    await release();
  }
  return Promise.all(pending);
}
