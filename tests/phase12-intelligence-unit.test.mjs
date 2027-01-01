import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  INTELLIGENCE_DOMAINS, INTELLIGENCE_READERS, INTELLIGENCE_READS, MONEY_KINDS, RECOMMENDATION_KINDS, freshness, intelligenceCommandSchema, recommendationSchema, respondWithin,
} from "../lib/intelligence/operational.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const sql = read("supabase/migrations/20261215600000_phase12_operational_intelligence.sql");
const parse = (input) => intelligenceCommandSchema.safeParse(input);

test("P12 the app's lists match the database catalog: 15 domains, 18 recommendation kinds, the same money kinds", () => {
  assert.equal(INTELLIGENCE_DOMAINS.length, 15);
  assert.equal(RECOMMENDATION_KINDS.length, 18);
  for (const d of INTELLIGENCE_DOMAINS) assert.match(sql, new RegExp(`\\('${d}', \\d+, '`), `domain ${d}`);
  const catalog = sql.slice(sql.indexOf("create function private.p12_catalog()"), sql.indexOf("create function private.p12_signals"));
  for (const kind of RECOMMENDATION_KINDS) assert.match(catalog, new RegExp(`\\('${kind}', '`), `kind ${kind}`);
  const money = [...catalog.matchAll(/\('([a-z_]+)', '[a-z]+', '[^']+', '[a-z_]+', \d+,[\s\S]*?, (true|false)\)/g)].filter((m) => m[2] === "true").map((m) => m[1]).sort();
  assert.deepEqual(money, [...MONEY_KINDS].sort());
});

test("P12 command schema validates filters and thresholds; company never comes from the client", () => {
  assert.equal(parse({ command: "signals", domain: "quality", severity: "high", page: "2" }).success, true);
  assert.equal(parse({ command: "signals", domain: "weather" }).success, false);
  assert.equal(parse({ command: "signals", company_id: "00000000-0000-4000-8000-000000000001" }).success, false);
  const base = { command: "settings.save", delay_horizon_days: 3, recovery_drop_points: 5, rejection_percent: 5, energy_ratio: 1.25, downtime_ratio: 2, downtime_min_minutes: 120,
    die_failures_90d: 2, ncr_repeat: 2, stagnant_days: 90, supplier_open_days: 14, idle_horizon_days: 2, overdue_grace_days: 0, reason: "Starting values" };
  assert.equal(parse(base).success, true);
  assert.equal(parse({ ...base, energy_ratio: 1 }).success, false);
  assert.equal(parse({ ...base, stagnant_days: 1000 }).success, false);
  assert.equal(parse({ ...base, reason: "x" }).success, false);
  assert.deepEqual([...INTELLIGENCE_READS].sort(), ["framework", "governance", "settings", "signals"]);
});

test("P12 a recommendation always carries the ten fields §38 requires", () => {
  const row = { kind: "excessive_scrap", domain: "production", title: "Rejected weight above the limit on a job", subject: "JOB-1", severity: "high", condition: "100 kg rejected",
    sources: [{ type: "production_job", id: "x", label: "JOB-1", href: "/production/x" }], impact: "100 kg rejected", impact_value: null, action: "Inspect", department: "quality",
    respond_within_hours: 24, respond_by: "2026-12-15T10:00:00Z", authorization: "Quality decides", confidence: "high", uncertainty: "Recorded", verification: "Cause recorded",
    href: "/production/x", observed_at: null };
  assert.equal(recommendationSchema.safeParse(row).success, true);
  for (const field of ["condition", "sources", "severity", "impact", "action", "department", "respond_within_hours", "authorization", "confidence", "verification"]) {
    const without = { ...row }; delete without[field];
    assert.equal(recommendationSchema.safeParse(without).success, false, `${field} is required`);
  }
  assert.equal(respondWithin(8), "8 h"); assert.equal(respondWithin(24), "1 day"); assert.equal(respondWithin(168), "7 days");
  assert.equal(freshness("2026-12-14T10:00:00Z", new Date("2026-12-14T10:05:00Z")), "5 min ago");
});

test("P12 routes: recommendations for every staff role, governance for owner and admin, never dealers", () => {
  for (const role of INTELLIGENCE_READERS) {
    assert.equal(hasRouteAccess("/insights/intelligence/recommendations", role), true, role);
    assert.equal(hasRouteAccess("/insights/intelligence", role), true, role);
  }
  assert.equal(hasRouteAccess("/insights/intelligence", "dealer_admin"), false);
  assert.equal(hasRouteAccess("/ai/governance", "admin"), true);
  assert.equal(hasRouteAccess("/ai/governance", "sales"), false);
  assert.equal(hasRouteAccess("/vendors/payment-releases", "accounts"), true);
  assert.equal(hasRouteAccess("/vendors/payment-releases", "viewer"), false);
  assert.equal(hasRouteAccess("/insights/cockpit", "production"), false, "the new prefix does not open other Insights pages");
});

test("P12 §39: assistant code calls no approval, payment, release, concession or write-off command", () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(new URL(dir, root))) {
      const p = join(dir, name);
      if (statSync(new URL(p, root)).isDirectory()) walk(p); else if (/\.tsx?$/.test(name)) files.push(p);
    }
  };
  walk("lib/ai"); walk("app/api/ai"); files.push("lib/data/factory-assistant-records.ts");
  const rpcs = new Set(); const commands = new Set();
  for (const file of files) {
    const source = read(file.replaceAll("\\", "/"));
    for (const m of source.matchAll(/\.rpc\("([a-z_]+)"/g)) rpcs.add(m[1]);
    for (const m of source.matchAll(/p_command: "([a-z_.]+)"/g)) commands.add(m[1]);
    assert.doesNotMatch(source, /\.from\("[a-z_]+"\)\s*\.(update|delete)\(/, `${file} changes no business record directly`);
    assert.doesNotMatch(source, /approval_inbox_command|commercial_control_command|record_expense_payment|fs_authority|authority_enforce/, file);
  }
  assert.deepEqual([...rpcs].sort(), ["get_factory_die_corrections", "get_factory_die_recovery", "record_quotation_assistant_analysis", "shift_handover_command"]);
  assert.deepEqual([...commands].sort(), ["handover.load"], "the only command the assistant runs is a read");
});

test("P12 pages reach the database only through the server action and never send a company id", () => {
  for (const file of ["app/(dashboard)/insights/intelligence/page.tsx", "app/(dashboard)/insights/intelligence/recommendations/page.tsx", "app/(dashboard)/ai/governance/page.tsx",
    "components/modules/intelligence/thresholds-form.tsx"]) {
    const source = read(file);
    assert.doesNotMatch(source, /intelligence_command/, `${file} calls the action, not the RPC`);
    assert.doesNotMatch(source, /company_id/, file);
  }
  const governance = read("app/(dashboard)/ai/governance/page.tsx");
  assert.doesNotMatch(governance, /\{process\.env\.[A-Z_]+\}/, "no secret is rendered");
  const action = read("lib/actions/operational-intelligence.ts");
  assert.match(action, /intelligenceCommandSchema\.safeParse/);
  assert.match(action, /context\.dealerId/);
  assert.match(action, /This feature is not available yet/);
});
