import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  WORKSPACES, WORKSPACE_KEYS, defaultWorkspace, formatMetric, workspaceCommandSchema, workspacesForRole,
} from "../lib/workspaces/catalog.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";
import { APP_DESTINATIONS } from "../lib/navigation/app-destinations.ts";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const sql = read("supabase/migrations/20261215700000_phase13_workspaces_control_tower.sql");
const STAFF = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality"];

test("P13 §41: the 22 workspaces the directive names, each mirrored in private.p13_workspaces() with the same roles, defaults, departments and domains", () => {
  assert.equal(WORKSPACE_KEYS.length, 22);
  assert.deepEqual(WORKSPACES.map((w) => w.key), [...WORKSPACE_KEYS]);
  const arr = (list) => list.length ? `array\\[${list.map((x) => `'${x}'`).join(",")}\\]` : "array\\[\\]::text\\[\\]";
  WORKSPACES.forEach((w, n) => {
    const row = new RegExp(`\\('${w.key}', ${n + 1}, '${w.label.replace(/'/g, "''")}', ${arr(w.roles)}, ${arr(w.defaultFor)}, ${arr(w.departments)}, ${arr(w.domains)}, '${w.surface}'\\)`);
    assert.match(sql, row, `workspace ${w.key} differs between lib/workspaces/catalog.ts and the migration`);
    for (const r of w.defaultFor) assert.ok(w.roles.includes(r), `${w.key}: default role ${r} must be able to open it`);
  });
});

test("P13 §41: every staff role has exactly one default workspace it may open, and a broad role is not given every workspace of its department", () => {
  for (const role of STAFF) {
    const w = defaultWorkspace(role);
    assert.ok(w, `${role} has a default workspace`);
    assert.ok(w.roles.includes(role) && w.surface === "app");
    assert.equal(WORKSPACES.filter((x) => x.defaultFor.includes(role)).length, 1, `${role} has one default`);
  }
  // A production-role employee lands on the press, and reaches the furnace or saw workspace only by assignment.
  assert.equal(defaultWorkspace("production").key, "press_operator");
  assert.equal(defaultWorkspace("production", ["foundry_operator"]).key, "foundry_operator");
  assert.equal(defaultWorkspace("production", ["accounts"]).key, "press_operator", "an assignment the role cannot open is ignored");
  assert.ok(!workspacesForRole("sales").some((w) => ["accounts", "foundry_operator", "management"].includes(w.key)));
  assert.equal(defaultWorkspace("dealer_admin").surface, "portal");
});

test("P13 §41: every workspace destination is a real page, and only destinations the role may open are shown", () => {
  for (const w of WORKSPACES) for (const d of w.destinations) {
    const path = d.href.split("?")[0];
    const page = path.startsWith("/portal") ? `app${path}/page.tsx` : `app/(dashboard)${path}/page.tsx`;
    const dynamic = path.match(/^\/floor\/[a-z_]+$/) ? "app/(dashboard)/floor/[station]/page.tsx" : page;
    assert.ok(existsSync(new URL(dynamic, root)), `${w.key}: ${d.href} has no page`);
  }
  assert.equal(hasRouteAccess("/insights/control-tower", "factory_manager"), true);
  assert.equal(hasRouteAccess("/insights/control-tower", "sales"), false);
  assert.equal(hasRouteAccess("/settings/workspaces", "admin"), true);
  assert.equal(hasRouteAccess("/settings/workspaces", "factory_manager"), false);
  for (const role of STAFF) assert.equal(hasRouteAccess("/workspace/press_operator", role), true, `${role} reaches /workspace (the page checks the workspace)`);
  assert.equal(hasRouteAccess("/workspace", "dealer_staff"), false);
  assert.ok(APP_DESTINATIONS.some((d) => d.href === "/workspace") && APP_DESTINATIONS.some((d) => d.href === "/insights/control-tower"));
});

test("P13 §42: measured zero, not recorded, unavailable and restricted never read the same", () => {
  const shown = ["measured", "zero", "missing", "unavailable", "restricted"].map((state) => formatMetric({ state, value: state === "measured" ? 12 : state === "zero" ? 0 : null, unit: "count" }));
  assert.equal(new Set(shown).size, 5);
  assert.equal(formatMetric({ state: "zero", value: 0, unit: "kg" }), "0 kg");
  assert.equal(formatMetric({ state: "missing", value: null, unit: "kg" }), "Not recorded");
  assert.match(sql, /when p_status in \('not_measurable', 'unavailable'\) then 'unavailable'/);
  // Each metric source is wrapped so a failing source shows as unavailable, never as zero.
  assert.ok((sql.match(/exception when others then/g) ?? []).length >= 9);
  const keys = [...sql.matchAll(/private\.p13_metric\('([a-z_]+)'/g)].map((m) => m[1]);
  for (const key of ["todays_production", "planned_vs_actual", "machine_status", "press_utilization", "oee", "recovery", "metal_reconciliation", "bottlenecks", "orders_at_risk",
    "quality_holds", "material_shortages", "die_availability", "dispatch_readiness", "order_profitability", "metal_exposure", "receivables", "cash_flow", "pending_approvals", "major_exceptions"]) {
    assert.ok(keys.includes(key), `§42 metric ${key}`);
  }
});

test("P13 command schema: company and person never come from the client; assignment needs a reason", () => {
  const parse = (x) => workspaceCommandSchema.safeParse(x).success;
  assert.equal(parse({ command: "attention", workspace: "press_operator" }), true);
  assert.equal(parse({ command: "attention", workspace: "weather" }), false);
  assert.equal(parse({ command: "mine", company_id: "00000000-0000-4000-8000-000000000001" }), false);
  assert.equal(parse({ command: "assign", user_id: "00000000-0000-4000-8000-000000000001", workspace: "foundry_operator", reason: "x" }), false);
  assert.equal(parse({ command: "assign", user_id: "00000000-0000-4000-8000-000000000001", workspace: "foundry_operator", reason: "Runs the furnace" }), true);
  assert.equal(parse({ command: "control_tower", role: "owner" }), false);
});

test("P13 §44: every data table can scroll sideways inside its own box, so no page overflows a phone (AUD-007 class)", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const base = new URL(".", root).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const walk = (dir) => readdirSync(dir).flatMap((name) => { const p = join(dir, name); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : []; });
  const offenders = [...walk(join(base, "app")), ...walk(join(base, "components"))]
    .filter((file) => { const text = readFileSync(file, "utf8"); return text.includes("<table") && !/overflow-(x-)?(auto|scroll)/.test(text); })
    .map((file) => file.slice(base.length));
  assert.deepEqual(offenders, []);
  for (const page of ["app/(dashboard)/workspace/page.tsx", "app/(dashboard)/workspace/[key]/page.tsx", "app/(dashboard)/insights/control-tower/page.tsx", "app/(dashboard)/settings/workspaces/page.tsx"]) {
    assert.match(read(page), /<PageHeader /, `${page} uses the standard page header`);
  }
  // Shift handover is reachable from every floor station, in English and Hindi.
  assert.match(read("components/modules/floor/floor-app.tsx"), /href="\/production\/handover"/);
  assert.match(read("lib/i18n/floor-shop.ts"), /"sf\.handover": "शिफ्ट हैंडओवर"/);
});
