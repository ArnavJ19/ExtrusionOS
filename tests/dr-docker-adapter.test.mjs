import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import test from "node:test";
import { pgClient, start } from "../scripts/dr/lib.mjs";

const containerId = "a".repeat(64);
const replacementId = "b".repeat(64);
const localUrl = "postgresql://postgres@localhost:5432/fs_replay";

function state(id = containerId, overrides = {}) {
  return {
    Id: id,
    State: { Running: true, ...overrides.state },
    Config: { Labels: { "codex.fs-replay": "true", ...overrides.labels } },
    NetworkSettings: { Ports: overrides.ports ?? null },
    HostConfig: { PortBindings: overrides.portBindings ?? null, NetworkMode: overrides.networkMode },
  };
}

function options(inspectContainer = () => state(), extra = {}) {
  return {
    env: { EOS_PG_DOCKER_CONTAINER: "fs-corepilot-test", EOS_DOCKER_BIN: "docker" },
    inspectContainer,
    verifiedContainers: new Map(),
    ...extra,
  };
}

test("Docker client mode validates local-only URLs and pins the inspected container ID", () => {
  const inspectCalls = [];
  const config = options((docker, container) => {
    inspectCalls.push([docker, container]);
    return state();
  });

  const client = pgClient("psql", ["-X", "--dbname", localUrl], config);
  assert.equal(client.command, "docker");
  assert.ok(client.argv.includes(containerId));
  assert.equal(client.argv.includes("fs-corepilot-test"), false);
  assert.deepEqual(inspectCalls, [["docker", "fs-corepilot-test"]]);
});

test("Docker client mode rejects remote URLs, URL options, and connection flags", () => {
  for (const url of [
    "postgresql://postgres@db.example/fs_replay",
    "postgresql://postgres@localhost/fs_replay?host=db.example",
    "postgresql://postgres@localhost:5433/fs_replay",
    "postgresql://postgres@localhost/fs_replay#override",
  ]) {
    assert.throws(() => pgClient("psql", ["--dbname", url], options()), /local PostgreSQL container|connection overrides/);
  }

  assert.throws(() => pgClient("psql", ["--host=db.example", "--dbname", localUrl], options()), /cannot override/);
  assert.throws(() => pgClient("psql", ["-h", "db.example", "--dbname", localUrl], options()), /cannot override/);
  assert.throws(() => pgClient("psql", ["--dbname", localUrl, "--dbname", localUrl], options()), /single database URL/);
});

test("Docker client mode rejects unsafe container names, state, labels, and published ports", () => {
  const dashName = options();
  dashName.env.EOS_PG_DOCKER_CONTAINER = "-fs-corepilot-test";
  assert.throws(() => pgClient("psql", ["--dbname", localUrl], dashName), /simple container name/);

  const invalidStates = [
    state(containerId, { state: { Running: false } }),
    state(containerId, { labels: { "codex.fs-replay": "false" } }),
    state(containerId, { ports: { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "55432" }] } }),
    state(containerId, { portBindings: { "5432/tcp": [{ HostIp: "0.0.0.0", HostPort: "55432" }] } }),
    state(containerId, { networkMode: "host" }),
    state(containerId, { networkMode: "container:another-postgres" }),
    state("short-id"),
  ];
  for (const invalid of invalidStates) {
    assert.throws(() => pgClient("psql", ["--dbname", localUrl], options(() => invalid)), /running codex.fs-replay=true/);
  }
});

test("Docker client mode re-inspects and rejects a container-name identity change", () => {
  const states = [state(containerId), state(replacementId)];
  const config = options(() => states.shift());
  assert.ok(pgClient("psql", ["--dbname", localUrl], config).argv.includes(containerId));
  assert.throws(() => pgClient("psql", ["--dbname", localUrl], config), /identity changed/);
});

test("archive-only pg_restore commands do not require a database URL", () => {
  const client = pgClient("pg_restore", ["--list", "C:\\dr\\archive.dump"], options());
  assert.equal(client.inputPath, "C:\\dr\\archive.dump");
  assert.ok(client.argv.includes(containerId));
  assert.equal(client.argv.includes("--list"), true);
});

test("a missing restore archive rejects cleanly without an unhandled stream error", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.stdin.destroy();
    setImmediate(() => child.emit("close", 1));
    return true;
  };

  const missingPath = join(tmpdir(), `missing-dr-archive-${process.pid}.dump`);
  const launched = start("pg_restore", ["--dbname", localUrl, missingPath], null, options(undefined, {
    spawnClient: () => child,
    createReadStream,
  }));
  await assert.rejects(launched.done, /Could not read the restore archive input/);
  assert.equal(child.killed, true);
});

test("a database password reaches the Docker client through its environment, never its arguments", () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  let launched = null;
  start("pg_dump", ["--format=custom"], "postgresql://postgres:hunter2@localhost:5432/fs_replay", options(undefined, {
    spawnClient: (command, argv, settings) => { launched = { command, argv, settings }; return child; },
  }));
  assert.equal(launched.command, "docker");
  assert.ok(launched.argv.includes("postgresql://postgres@localhost:5432/fs_replay"));
  assert.doesNotMatch(launched.argv.join(" "), /hunter2/);
  assert.equal(launched.settings.env.PGPASSWORD, "hunter2");
  assert.throws(() => start("pg_dump", [], "postgresql://postgres:hunter2@db.example/fs_replay", options()), /local PostgreSQL container/);
});
