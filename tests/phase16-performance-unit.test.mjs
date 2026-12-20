import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { HEALTH_AREAS, HEALTH_SIGNAL_KEYS, PERFORMANCE_CHECK_KEYS, operationsHealthCommandSchema, operationsHealthSchema, orderSignals } from "../lib/operations/health.ts";
import { logRecord } from "../lib/observability/log.ts";
import { visibleInterval } from "../lib/hooks/visible-interval.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

// Phase 16 §49–51: the health contract mirrors the migration, logs are structured and redacted, background tabs stop
// polling, and the health pages are owner/admin only. Static checks and pure functions; no database, no network.
const read = (path) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/20261216200000_phase16_performance_observability.sql");

test("P16 §51: signal, area and check keys mirror the migration; the command contract refuses browser-supplied scope", () => {
  for (const key of HEALTH_SIGNAL_KEYS) assert.ok(migration.includes(`signal_key := '${key}'`), `${key} is a signal`);
  for (const area of HEALTH_AREAS) assert.ok(migration.includes(`area := '${area}'`), `${area} is an area`);
  for (const key of PERFORMANCE_CHECK_KEYS) assert.ok(migration.includes(`'${key}'`), `${key} is a check`);
  assert.equal(operationsHealthCommandSchema.safeParse({ command: "health", payload: { company_id: "x" } }).success, false, "no company from the browser");
  assert.equal(operationsHealthCommandSchema.safeParse({ command: "incident.open", payload: { title: "Press PLC offline", severity: "urgent" } }).success, false);
  assert.equal(operationsHealthCommandSchema.safeParse({ command: "incident.resolve", payload: { id: "00000000-0000-4000-8000-000000000001", note: "short" } }).success, false);
  assert.equal(operationsHealthSchema.safeParse({ signals: [{ key: "made_up", area: "database", label: "x", state: "ok", value: 1, detail: "x", href: null }], checks: [], thresholds: {}, read_at: "t" }).success, false);
  const ordered = orderSignals([{ state: "ok" }, { state: "fail" }, { state: "unknown" }, { state: "warn" }]).map((s) => s.state);
  assert.deepEqual(ordered, ["fail", "warn", "unknown", "ok"]);
});

test("P16 §51: log lines are one JSON object with deployment identity; sensitive keys and long values never reach them", () => {
  const record = logRecord("error", "cron.finished", { schedule: "hourly", ms: 812, token: "abc", customerPhone: "9876543210", note: "x".repeat(500), skipped: undefined });
  assert.equal(record.level, "error"); assert.equal(record.event, "cron.finished"); assert.equal(record.schedule, "hourly"); assert.equal(record.ms, 812);
  assert.equal(record.token, "[redacted]"); assert.equal(record.customerPhone, "[redacted]");
  assert.equal(record.note.length, 300); assert.ok(!("skipped" in record));
  assert.ok(typeof record.env === "string" && typeof record.ts === "string");
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(record)));
  for (const path of ["app/api/cron/[schedule]/route.ts", "app/api/cron/deliver/route.ts"]) assert.match(read(path), /logEvent\(/, `${path} logs its outcome`);
  for (const path of ["lib/enterprise/audit.ts", "lib/utils/rate-limit.ts", "lib/pcda/version.ts", "lib/actions/staff-security.ts"]) {
    assert.doesNotMatch(read(path), /console\.(error|log|warn)\(/, `${path} uses the structured logger`);
  }
});

test("P16 §49: data polling pauses in a background tab and catches up when shown", async () => {
  const listeners = {};
  const previous = globalThis.document;
  globalThis.document = { visibilityState: "visible", addEventListener: (n, fn) => { listeners[n] = fn; }, removeEventListener: (n) => { delete listeners[n]; } };
  let stop = () => {};
  try {
    let calls = 0;
    // Wait for ticks rather than a fixed time, so a loaded machine cannot miss the hidden tick. An assertion failure
    // must still clear the interval (finally), or the open timer keeps the test process alive for ever.
    const until = async (predicate) => { for (let i = 0; i < 500 && !predicate(); i += 1) await new Promise((r) => setTimeout(r, 10)); };
    let ticks = 0;
    stop = visibleInterval(() => { calls += 1; }, 10);
    const ticker = setInterval(() => { ticks += 1; }, 10);
    try {
      await until(() => calls >= 2);
      const visibleCalls = calls; assert.ok(visibleCalls >= 2, `polled ${visibleCalls} times while visible`);
      globalThis.document.visibilityState = "hidden";
      const hiddenFrom = ticks; await until(() => ticks >= hiddenFrom + 4);
      assert.equal(calls, visibleCalls, "no refresh while hidden");
      globalThis.document.visibilityState = "visible"; listeners.visibilitychange();
      assert.equal(calls, visibleCalls + 1, "one catch-up refresh when shown again");
    } finally { clearInterval(ticker); }
    stop(); stop = () => {}; assert.equal(listeners.visibilitychange, undefined);
  } finally { stop(); globalThis.document = previous; }

  for (const path of ["components/modules/dispatch-autopilot/labels.tsx", "components/modules/floor/floor-app.tsx", "components/modules/floor/help-call.tsx",
    "components/modules/floor/shift-jobs.tsx", "components/modules/press/floor-client.tsx", "components/modules/press/press-station.tsx",
    "components/modules/press/shift-performance.tsx", "components/modules/production/workstation.tsx"]) {
    const source = read(path);
    assert.match(source, /visibleInterval\(/, `${path} polls only while visible`);
    assert.doesNotMatch(source, /setInterval\(\s*\(\)\s*=>\s*\{?\s*void\s+(load|loadQueue|loadFloor|refresh)\(/, `${path} has no always-on data poll`);
  }
});

test("P16 §51: the health, latency and incident pages exist and are owner/admin only", () => {
  for (const path of ["/settings/system-health", "/settings/system-health/latency", "/settings/system-health/incidents"]) {
    assert.ok(existsSync(`app/(dashboard)${path}/page.tsx`), `${path} exists`);
    assert.equal(hasRouteAccess(path, "owner"), true);
    assert.equal(hasRouteAccess(path, "admin"), true);
    for (const role of ["sales", "accounts", "production", "viewer"]) assert.equal(hasRouteAccess(path, role), false, `${role} ${path}`);
  }
  assert.match(read("lib/actions/operations-health.ts"), /context\.dealerId \|\| !\(OPERATIONS_HEALTH_ROLES/);
});
