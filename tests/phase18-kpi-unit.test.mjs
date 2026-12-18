import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  KPI_ALIASES, KPI_DEPARTMENTS, KPI_DICTIONARY, KPI_ENGINES, KPI_FINANCE_ROLES, KPI_ROLE_DEPARTMENTS, KPI_UNITS,
  OPERATIONAL_SIGNALS, WORKSPACE_CANONICAL_OVERRIDES, canReadKpi, kpiEntry,
} from "../lib/kpi/dictionary.ts";
import { METRICS } from "../lib/insights/metrics.ts";
import { KPI_CATALOGUE, KPI_IDS } from "../lib/analytics/kpi-workspace.ts";
import { renderKpiDictionaryMarkdown } from "../scripts/kpi/dictionary-doc.mjs";

// Phase 18 (§53): one canonical KPI dictionary. These tests keep it complete, mirrored in SQL, and the only definition
// behind every older catalogue.
const migration = readFileSync(new URL("../supabase/migrations/20261216400000_phase18_kpi_dictionary.sql", import.meta.url), "utf8");
const controlTower = readFileSync(new URL("../supabase/migrations/20261215700000_phase13_workspaces_control_tower.sql", import.meta.url), "utf8");
const FIELDS = ["definition", "formula", "unit", "sources", "inclusion", "exclusion", "timeBasis", "owner", "evidence", "missingData", "version", "department"];

test("P18 §53: every KPI carries all twelve fields, a unique key, a known unit and engine", () => {
  const keys = KPI_DICTIONARY.map((e) => e.key);
  assert.equal(new Set(keys).size, keys.length, "keys are unique");
  for (const e of KPI_DICTIONARY) {
    for (const field of FIELDS) {
      const value = e[field];
      assert.ok(Array.isArray(value) ? value.length > 0 && value.every((s) => s.trim()) : typeof value === "string" && value.trim().length > 0, `${e.key}.${field}`);
    }
    assert.ok(KPI_UNITS.includes(e.unit), `${e.key} unit`);
    assert.ok(KPI_ENGINES.includes(e.engine), `${e.key} engine`);
    assert.ok(KPI_DEPARTMENTS.includes(e.department), `${e.key} department`);
    assert.match(e.version, /^[A-Z]+[0-9]+\.[0-9]+$/, `${e.key} version`);
    assert.ok(e.href.startsWith("/"), `${e.key} drills down`);
    if (e.minCoverage !== undefined) assert.ok(e.minCoverage > 0 && e.minCoverage <= 100, `${e.key} coverage`);
    assert.equal(e.label.trim(), e.label);
  }
});

test("P18 §53: the department metrics the directive names are all defined", () => {
  const required = {
    sales: ["rfq_conversion", "quotation_turnaround", "quotation_value", "contribution_margin", "followup_compliance", "customer_retention", "lost_business"],
    foundry: ["cast_recovery", "chemistry_first_pass", "dross_generation", "foundry_energy_per_kg", "billet_cost", "metal_reconciliation"],
    production: ["oee", "oee_availability", "oee_performance", "oee_quality", "kg_per_press_hour", "recovery", "breakdown_downtime_hours", "schedule_adherence", "capacity_utilisation"],
    quality: ["first_pass_yield", "rejection_rate", "process_capability", "complaints", "rework_decisions", "ncr_closure_days", "traceability_completeness"],
    maintenance: ["mtbf_hours", "mttr_hours", "pm_compliance", "breakdown_count", "maintenance_cost"],
    inventory: ["stock_accuracy", "stock_turnover", "stock_ageing", "stockouts", "reserved_kg", "count_variance_kg", "working_capital"],
    finance: ["receivables_over_90", "dso_days", "collection_efficiency", "cash_forecast_accuracy", "order_profitability", "contribution_per_kg", "metal_exposure_kg"],
    logistics: ["otif", "loading_accuracy", "freight_per_kg", "dispatch_turnaround", "delivery_discrepancies"],
  };
  for (const [department, keys] of Object.entries(required)) for (const key of keys) {
    assert.ok(kpiEntry(key), `${key} is defined`);
    // Measures used by two departments sit in one; the directive's list is about coverage, not placement.
    if (!["oee_quality", "breakdown_downtime_hours", "working_capital"].includes(key)) assert.equal(kpiEntry(key).department, department, key);
  }
  // Advanced metrics are not reported as reliable without coverage.
  for (const key of ["oee", "oee_availability", "oee_performance", "kg_per_press_hour", "first_pass_yield", "cast_recovery", "contribution_margin", "order_profitability"])
    assert.ok(kpiEntry(key).minCoverage >= 95, `${key} needs coverage`);
});

test("P18 §53: private.p18_kpi_dictionary mirrors the TypeScript dictionary exactly", () => {
  const body = migration.slice(migration.indexOf("create or replace function private.p18_kpi_dictionary()"), migration.indexOf(") d(key, department, unit"));
  const rows = [...body.matchAll(/\('([a-z0-9_]+)', '([a-z]+)', '([^']+)', '([^']+)', '([a-z_0-9]+)', (true|false), (null|[0-9.]+)\)/g)]
    .map(([, key, department, unit, version, engine, financial, min]) => ({ key, department, unit, version, engine, financial: financial === "true", min: min === "null" ? null : Number(min) }));
  assert.deepEqual(rows, KPI_DICTIONARY.map((e) => ({ key: e.key, department: e.department, unit: e.unit, version: e.version, engine: e.engine, financial: e.financial, min: e.minCoverage ?? null })));
});

test("P18 §53: role departments and money access are the same in TypeScript and SQL", () => {
  const sql = migration.slice(migration.indexOf("create or replace function private.p18_kpi_departments"), migration.indexOf("create or replace function private.p18_min"));
  const parsed = Object.fromEntries([...sql.matchAll(/when '([a-z_]+)' then array\[([^\]]+)\]/g)].map(([, role, list]) => [role, list.split(",").map((s) => s.trim().replaceAll("'", ""))]));
  assert.deepEqual(parsed, Object.fromEntries(Object.entries(KPI_ROLE_DEPARTMENTS).map(([role, list]) => [role, [...list]])));
  assert.match(migration, /v_finance boolean := p_role in \('owner', 'admin', 'accounts'\)/);
  assert.deepEqual([...KPI_FINANCE_ROLES], ["owner", "admin", "accounts"]);
  assert.equal(canReadKpi("sales_manager", kpiEntry("contribution_margin")), false, "money needs a finance role");
  assert.equal(canReadKpi("sales_manager", kpiEntry("rfq_conversion")), true);
  assert.equal(canReadKpi("dispatch_manager", kpiEntry("rfq_conversion")), false, "department not readable");
  assert.equal(canReadKpi("production", kpiEntry("oee")), false, "operators have no KPI departments");
});

test("P18 §53: every older KPI name maps to exactly one canonical KPI with a compatible unit", () => {
  assert.deepEqual(Object.keys(KPI_ALIASES.metrics).sort(), Object.keys(METRICS).sort(), "lib/insights/metrics.ts");
  assert.deepEqual(Object.keys(KPI_ALIASES.workspace).sort(), [...KPI_IDS].sort(), "the KPI workspace");
  const unit = { kg: ["kg"], "%": ["%"], INR: ["INR"], count: ["count"], days: ["days"], hours: ["hours"], kWh: ["kWh"], "kWh/t": ["kWh/t"], "INR/t": ["INR/t"] };
  for (const [name, key] of Object.entries(KPI_ALIASES.metrics)) {
    assert.ok(kpiEntry(key), `${name} → ${key}`);
    assert.ok(unit[METRICS[name].unit].includes(kpiEntry(key).unit), `${name} unit ${METRICS[name].unit} vs ${kpiEntry(key).unit}`);
  }
  for (const [id, key] of Object.entries(KPI_ALIASES.workspace)) {
    const ws = KPI_CATALOGUE.find((k) => k.id === id);
    assert.ok(kpiEntry(key), `${id} → ${key}`);
    assert.ok(unit[ws.unit].includes(kpiEntry(key).unit), `${id} unit ${ws.unit} vs ${kpiEntry(key).unit}`);
  }
  // Every control tower metric is either a canonical KPI or a named operational signal (a count of work, not a KPI).
  const towerKeys = [...new Set([...controlTower.matchAll(/private\.p13_metric\('([a-z_]+)'/g)].map((m) => m[1]))];
  for (const key of towerKeys) assert.ok(key in KPI_ALIASES.controlTower || OPERATIONAL_SIGNALS.includes(key), `control tower ${key}`);
  for (const key of Object.values(KPI_ALIASES.controlTower)) assert.ok(kpiEntry(key), key);
});

test("P18 §53: the KPI workspace takes every shared figure from the canonical computation", () => {
  const map = JSON.parse(migration.match(/v_map constant jsonb := '(\{[\s\S]*?\})';/)[1]);
  assert.deepEqual(Object.keys(map).sort(), [...WORKSPACE_CANONICAL_OVERRIDES].sort());
  for (const [id, key] of Object.entries(map)) {
    assert.equal(KPI_ALIASES.workspace[id], key, `${id} maps to the same canonical key`);
    assert.ok(["kpi_values", "p18"].includes(kpiEntry(key).engine), `${key} is computed by the database path`);
  }
  // Every workspace id not overridden is defined only by the workspace (or is a live balance the workspace owns).
  for (const id of KPI_IDS.filter((x) => !WORKSPACE_CANONICAL_OVERRIDES.includes(x)))
    assert.equal(kpiEntry(KPI_ALIASES.workspace[id]).engine, "workspace", `${id} has one computation`);
});

test("P18 §53: corrected definitions are versioned and the shared computations match their words", () => {
  for (const key of ["shipped_kg", "on_time_dispatch", "receivables_outstanding", "receivables_overdue", "oee", "oee_availability", "oee_performance"])
    assert.equal(kpiEntry(key).version, "P18.1", key);
  assert.match(migration, /delivery_status not in \('pending', 'returned', 'damaged'\)/);
  assert.match(migration, /sum\(greatest\(balance_due, 0\)\)/);
  assert.match(kpiEntry("shipped_kg").exclusion, /returned and damaged/);
  // The control tower's order profitability is the canonical one, never "measured" without a value.
  assert.match(migration, /p18_profit\(p_company, v_month, v_today\) -> ''order_profitability'' ->> ''status''/);
  // Coverage gate: a figure below its minimum coverage says so instead of a number.
  assert.match(migration, /'insufficient_coverage'/);
});

test("P18 §53: the readable dictionary is generated from the same source", () => {
  const doc = readFileSync(new URL("../docs/final-development/17_KPI_DICTIONARY.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(doc, renderKpiDictionaryMarkdown(KPI_DICTIONARY));
});

test("P18 §53: the dictionary pages admit exactly the roles that have KPI departments", async () => {
  const { hasRouteAccess } = await import("../lib/auth/route-permissions.ts");
  for (const role of ["owner", "admin", "accounts", "sales_manager", "production_manager", "factory_manager", "inventory_manager", "dispatch_manager", "quality", "sales", "production", "dispatch", "viewer"]) {
    assert.equal(hasRouteAccess("/insights/kpis/dictionary", role), role in KPI_ROLE_DEPARTMENTS, role);
    assert.equal(hasRouteAccess("/insights/kpis/dictionary/oee", role), role in KPI_ROLE_DEPARTMENTS, role);
  }
});

test("P18 §53: one formatting for screen and export; nothing unmeasured becomes a number", async () => {
  const { formatKpi, kpiDictionaryCsv } = await import("../lib/kpi/values.ts");
  assert.equal(formatKpi({ value: 1213.75, status: "measured" }, "kg"), "1,213.75 kg");
  assert.equal(formatKpi({ value: 2500000, status: "measured" }, "INR"), "INR 25,00,000");
  assert.equal(formatKpi({ value: 20, status: "measured" }, "%"), "20 %");
  assert.equal(formatKpi({ value: 55, status: "insufficient_coverage" }, "%"), "Not reliable: coverage too low");
  assert.equal(formatKpi({ value: null, status: "not_captured" }, "%"), "Not captured");
  const csv = kpiDictionaryCsv({ from: "2026-12-01", to: "2026-12-15", generated_at: "x", items: {
    oee: { value: null, numerator: null, denominator: null, coverage: 80, status: "insufficient_coverage", note: "=cmd", unit: "%", version: "P18.1", engine: "kpi_values", department: "production" },
  } });
  const lines = csv.split("\r\n");
  assert.equal(lines.length, KPI_DICTIONARY.length + 1);
  const oee = lines.find((l) => l.startsWith('"oee",'));
  assert.match(oee, /"insufficient_coverage","80"/);
  assert.match(oee, /"'=cmd"/, "formula injection is neutralised");
});

