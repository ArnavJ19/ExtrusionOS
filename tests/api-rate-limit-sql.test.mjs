import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

test("the shared request limiter counts, blocks and resets inside one window", async () => {
  const { db, failures } = await replayMigrationChain();
  try {
    assert.deepEqual(failures, []);
    const call = async (identifier, limit = 2, windowSeconds = 60) =>
      (await db.query("select public.consume_api_rate_limit($1,$2,$3) as r", [identifier, limit, windowSeconds])).rows[0].r;
    await db.exec("set role service_role");
    const first = await call("health:203.0.113.7");
    assert.equal(first.allowed, true);
    assert.equal(first.remaining, 1);
    assert.ok(first.resetAt > Date.now() - 5_000, "resetAt is an epoch-millisecond timestamp, not a time of day");
    assert.equal((await call("health:203.0.113.7")).allowed, true);
    const blocked = await call("health:203.0.113.7");
    assert.deepEqual({ allowed: blocked.allowed, remaining: blocked.remaining }, { allowed: false, remaining: 0 });
    assert.equal((await call("health:198.51.100.2")).allowed, true, "identifiers are counted separately");
    await db.exec("reset role");
    await db.query("update private.api_rate_limits set reset_at = now() - interval '1 second' where identifier = 'health:203.0.113.7'");
    await db.exec("set role service_role");
    const reset = await call("health:203.0.113.7");
    assert.deepEqual({ allowed: reset.allowed, remaining: reset.remaining }, { allowed: true, remaining: 1 });
    await assert.rejects(() => call("", 2, 60), /Invalid rate limit parameters/);
    await db.exec("set role authenticated");
    await assert.rejects(() => call("health:x"), { code: "42501" });
  } finally {
    await db.close();
  }
});

test("no PL/pgSQL function declares a variable that shadows a SQL datetime keyword", () => {
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const latest = new Map();
  for (const file of readdirSync(dir).filter(name => name.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(file, dir), "utf8");
    for (const match of sql.matchAll(/function\s+([\w.]+)\s*\(([\s\S]*?)\$\$\s*;?/gi)) latest.set(match[1].toLowerCase(), { file, body: match[2] });
  }
  const offenders = [...latest].filter(([, { body }]) => /^\s*(current_time|current_date|current_timestamp|localtime|localtimestamp)\s+(timestamptz|timestamp|date|time)/im.test(body))
    .map(([name, { file }]) => `${name} (${file})`);
  assert.deepEqual(offenders, []);
});
