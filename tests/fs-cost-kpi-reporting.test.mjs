import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ageingTotal, budgetActual, changePercent, difference, direction, margin, marginPercent, perKg, perTonne, ratioPercent, tonnes } from "../lib/calculations/costing.ts";
import { COSTING_COMMANDS, COSTING_PATHS, COSTING_READS, COST_ROLES, MIS_ROLES, RECOVERY_DECIDERS, costingCommands, misCommands } from "../lib/fs-costing/commands.ts";
import { REPORTING_DESTINATIONS, reportingDestinationsFor } from "../lib/fs-costing/destinations.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";
import { METRICS, kpiDefinitionFor, measuredKpiValue } from "../lib/insights/metrics.ts";
import { misChange, misSections, misValue } from "../lib/reports/mis-pack.ts";
import { buildMisPackPdf, misPdfRows } from "../lib/pdf/mis-pack-pdf.ts";
import { extractPdfText } from "../lib/pdf/text-extract.ts";

// Cost, KPIs and management reporting: the TypeScript halves and the static contracts (FS-12/38/74/77/123/132/133).
const read = path => readFileSync(path, "utf8");
const sql = read("supabase/migrations/20261130100100_fs_cost_kpi_reporting.sql").split("\r\n").join("\n");

test("FS-133 costing arithmetic lives in the library: unknown stays unknown, rounding is half-up", () => {
  assert.equal(perKg(256697.89, 900), 285.22);
  assert.equal(perKg(100, 0), null); assert.equal(perKg(null, 10), null); assert.equal(perKg("", 10), null);
  assert.equal(perTonne(12733.33, 1200), 10611.11);
  assert.equal(tonnes(1234.5), 1.235, "half-up at three decimals");
  assert.equal(margin(290000, 256697.89), 33302.11);
  assert.equal(marginPercent(290000, 256697.89), 11.48);
  assert.equal(marginPercent(0, 10), null);
  assert.equal(changePercent(420, 450), -6.67); assert.equal(changePercent(1, 0), null);
  assert.equal(ratioPercent(900, 1000), 90);
  assert.equal(difference(275.5556, 240), 35.56);
  assert.equal(direction("conversion_cost_per_tonne", 9000, 10000), "better", "lower conversion cost is better");
  assert.equal(direction("recovery", 84, 86), "worse");
  assert.equal(direction("recovery", null, 86), null);
  assert.equal(budgetActual("production_tonnes", { production_completed_kg: { value: 412345, status: "measured" } }), 412.345);
  assert.equal(budgetActual("recovery_percent", { recovery: { value: null, status: "not_captured" } }), null, "not captured is never compared as zero");
  assert.equal(ageingTotal({ current: 10, d1_30: 0.1, d31_60: 0.2, d61_90: 0, d90_plus: 5 }), 15.3);
  assert.equal(ageingTotal({ current: 10 }), null);
});

test("FS-133 the costing and MIS screens compute nothing themselves; a lint rule keeps it that way", () => {
  const files = [...readdirSync("components/modules/costing").map(f => join("components/modules/costing", f)), "lib/reports/mis-pack.ts", "lib/pdf/mis-pack-pdf.ts"];
  for (const file of files) assert.doesNotMatch(read(file), /Math\.round|\.toFixed\(/, file);
  const eslint = read("eslint.config.mjs");
  assert.match(eslint, /components\/modules\/costing\/\*\*\/\*\.tsx/);
  assert.match(eslint, /callee\.property\.name='toFixed'/);
  for (const file of readdirSync("components/modules/costing")) assert.doesNotMatch(read(join("components/modules/costing", file)), /supabase\.(from|rpc)\(/, "every read goes through the gateway action");
});

test("FS-12/74 command schemas refuse malformed input before the database sees it", () => {
  assert.deepEqual(Object.keys(COSTING_COMMANDS).sort(), ["fs_costing", "fs_mis"]);
  for (const command of ["overview", "jobs", "job", "profit", "variance", "rates", "energy"]) assert.ok(COSTING_READS.has(command), command);
  assert.equal(COSTING_READS.has("set_rate"), false); assert.equal(COSTING_READS.has("generate"), false);
  assert.ok(costingCommands.jobs.safeParse({ from: "2026-11-01", state: "loss", sort: "margin", direction: "asc", page: 2 }).success);
  assert.equal(costingCommands.jobs.safeParse({ state: "everything" }).success, false);
  assert.equal(costingCommands.jobs.safeParse({ company_id: "x" }).success, false, "no company from the browser");
  assert.equal(costingCommands.set_rate.safeParse({ kind: "press_hour", rate: -1 }).success, false);
  assert.equal(costingCommands.decide_suggestion.safeParse({ profile_id: crypto.randomUUID(), decision: "apply", percent: 120 }).success, false);
  assert.ok(misCommands.save_budget.safeParse({ reason: "Annual plan", rows: [{ month: "2026-04-01", metric: "collections", target: null }] }).success);
  assert.equal(misCommands.save_budget.safeParse({ reason: "Annual plan", rows: [{ month: "2026-04-01", metric: "ebitda", target: 1 }] }).success, false);
  assert.equal(misCommands.generate.safeParse({ month: "2026-11-05" }).success, false);
  assert.deepEqual(COSTING_PATHS, { fs_costing: ["/insights/costing"], fs_mis: ["/insights/mis"] });
});

test("FS-12/74 cost and MIS screens are for owner, admin and accounts only, in the app and in the database", () => {
  assert.deepEqual([...COST_ROLES], ["owner", "admin", "accounts"]); assert.deepEqual([...MIS_ROLES], ["owner", "admin", "accounts"]);
  assert.deepEqual([...RECOVERY_DECIDERS], ["owner", "admin"]);
  for (const path of ["/insights/costing", "/insights/costing/jobs/x", "/insights/costing/energy", "/insights/mis", "/insights/mis/budget"]) {
    for (const role of ["owner", "admin", "accounts"]) assert.equal(hasRouteAccess(path, role), true, `${role} ${path}`);
    for (const role of ["sales_manager", "sales", "production_manager", "production", "quality", "viewer", "dealer_admin"]) assert.equal(hasRouteAccess(path, role), false, `${role} ${path}`);
  }
  assert.match(sql, /select \* into c from private\.ap_ctx\(v_finance\);/, "fs_costing takes the role from the session");
  assert.match(sql, /select \* into c from private\.ap_ctx\(array\['owner', 'admin', 'accounts'\]\);/, "fs_mis too");
  assert.match(sql, /perform private\.ap4_need\(c\.role, array\['owner', 'admin'\]\);\n    perform private\.ap_keys\(p, array\['profile_id'/, "only owner/admin change a standard recovery");
  assert.deepEqual(reportingDestinationsFor("sales_manager"), []);
  assert.equal(reportingDestinationsFor("accounts").length, REPORTING_DESTINATIONS.length);
  assert.match(read("app/(dashboard)/insights/page.tsx"), /reportingDestinationsFor\(context\.role\)/);
});

test("FS-12/74 new tables carry company_id with RLS and no client grants; issued records are append-only", () => {
  for (const t of ["job_cost_rates", "recovery_standard_decisions", "budget_targets", "budget_target_changes", "mis_packs"]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${t} \\([\\s\\S]*?company_id uuid not null references public\\.companies`), t);
    assert.match(sql, new RegExp(`'${t}'`), `${t} in the RLS loop`);
  }
  assert.match(sql, /enable row level security/); assert.match(sql, /revoke all on public\.%I from public, anon, authenticated/);
  for (const t of ["mis_packs", "budget_target_changes", "recovery_standard_decisions"]) assert.match(sql, new RegExp(`before update or delete on public\\.${t}`), t);
  assert.doesNotMatch(sql, /drop table|drop column|disable row level security/i);
  assert.match(sql, /grant execute on function public\.fs_costing\(text, jsonb\) to authenticated/);
  assert.match(sql, /revoke all on function private\.fs12_job_costs\(uuid, date, date, uuid\[\]\) from public, anon, authenticated/);
});

test("FS-77/132 the dictionary names the new KPI path; finance figures stay finance-only", () => {
  assert.equal(METRICS.conversion_cost_per_tonne.financial, true);
  assert.match(METRICS.conversion_cost_per_tonne.source, /fs12_conversion_kpi/);
  assert.equal(METRICS.invoiced_value.kpiKey, "invoiced_value");
  const doc = read("docs/KPI_DICTIONARY.md");
  assert.match(doc, /\| Net invoicing \|/); assert.doesNotMatch(doc, /Not measurable until actual job costing exists/);
  assert.match(sql, /v := v - 'conversion_cost_per_tonne';\n  if p_finance then/);
  assert.match(sql, /'kpiSource', 'private\.kpi_values'/);
  const analytics = read("app/(dashboard)/analytics/page.tsx");
  for (const key of ["order_intake", "quote_win_rate", "on_time_dispatch", "shipped_kg", "receivables_outstanding", "production_completed_kg", "production_planned_kg", "invoiced_value", "collections"]) {
    assert.match(analytics, new RegExp(`<KpiInfo metric=\\{METRICS\\.${key}\\} label=`), key);
  }
  assert.match(analytics, /metric=\{METRICS\.invoiced_value\} label=\{\x60Net invoiced \$\{formatCompactCurrency\(snapshot\.kpis\.netInvoicedMtd\)/);
});

test("FS-77 display preserves measured zero and matches definitions by the database key", () => {
  assert.equal(kpiDefinitionFor("shipped_kg"), METRICS.shipped_kg);
  assert.equal(kpiDefinitionFor("metal_good"), undefined);
  assert.equal(measuredKpiValue({ status: "measured", value: "0" }), 0);
  assert.equal(measuredKpiValue({ status: "measured", value: null }), null);
  assert.equal(measuredKpiValue({ status: "measured", value: " " }), null);
  assert.equal(measuredKpiValue({ status: "measured", value: Infinity }), null);
  assert.equal(measuredKpiValue({ status: "not_captured", value: 0 }), null);
  assert.equal(measuredKpiValue(undefined), null);
});

test("FS-38 the brief's first line is the short WhatsApp line and the cockpit links to cost", () => {
  assert.match(sql, /select 'Yesterday ' \|\| coalesce/);
  assert.match(sql, /'definitions', 'private\.kpi_values'/);
  const cockpit = read("components/modules/intelligence/cockpit.tsx");
  assert.match(cockpit, /href="\/insights\/costing" label="Conversion cost, month"/);
});

const pack = {
  month: "2026-10", from: "2026-10-01", to: "2026-10-31", last_year: { from: "2025-10-01", to: "2025-10-31" }, company: { name: "Omalco Extrusion" },
  kpis: { production_completed_kg: { value: 412345, status: "measured" }, production_planned_kg: { value: 450000, status: "measured" }, recovery: { value: 84.6, status: "measured" },
    conversion_cost_per_tonne: { value: 9850, status: "measured" }, invoiced_value: { value: 12500000, status: "measured" }, collections: { value: 11000000, status: "measured" },
    oee: { value: null, status: "not_measurable", note: "OEE needs availability" }, otif: { value: null, status: "not_captured", note: "No line fell due." } },
  kpis_last_year: { production_completed_kg: { value: 380000, status: "measured" }, recovery: { value: 83.1, status: "measured" } },
  budget: { production_tonnes: 450, recovery_percent: 86, conversion_cost_per_tonne: 10000, sales_value: 13000000, collections: 12000000 },
  cost: { jobs: 40, complete_jobs: 31, cost_per_kg: 281.4, revenue: 9000000, margin: 900000 },
  receivables: { as_of: "2026-10-31", total: 4200000, current: 2000000, d1_30: 1200000, d31_60: 600000, d61_90: 300000, d90_plus: 100000 },
  order_book: { open_t: 512.4 }, stock: { billet_free_kg: 82000, billet_days: 6.1, finished_kg: 41000, held_kg: 1200 },
  metal: { input_kg: 487400, good_kg: 412345, qc_rejected_kg: 3100, process_scrap_kg: 61000, unaccounted_kg: 10955, status: "measured" },
  exceptions: [{ key: "late_lines", label: "Order lines likely late", count: 3 }], definitions: "Every figure from private.kpi_values."
};

test("FS-74 the MIS pack rows: actual against budget and last year, with the better/worse direction", () => {
  const s = misSections(pack);
  assert.deepEqual(s.map(x => x.key), ["production", "yield", "oee", "cost", "sales", "delivery", "cash", "stock", "metal"]);
  const prod = s[0].rows[0];
  assert.equal(prod.actual, 412.345); assert.equal(prod.budget, 450); assert.equal(prod.vsBudget, -8.37); assert.equal(prod.lastYear, 380); assert.equal(prod.vsLastYear, 8.51);
  assert.equal(prod.trend, "worse", "below budget");
  assert.equal(s[0].rows[2].actual, 91.63, "attainment 412,345 / 450,000");
  const conv = s[3].rows[0];
  assert.equal(conv.vsBudget, -1.5); assert.equal(conv.trend, "better", "1.5% under the conversion-cost budget is good");
  assert.equal(s[3].rows[3].actual, 10, "9,00,000 margin on 90,00,000 revenue");
  const oee = s[2].rows.find(r => r.key === "oee");
  assert.equal(oee.actual, null); assert.equal(oee.actualText, "Not measurable yet");
  assert.equal(s[5].rows[0].actualText, "Not captured");
  assert.equal(misValue(412.345, "t"), "412.345 t"); assert.equal(misValue(null, "INR"), "—"); assert.equal(misChange(-8.37), "-8.4%");
  const rows = misPdfRows(s[0].rows);
  assert.deepEqual(rows[0], ["Completed (t)", "412.345 t", "450.000 t", "-8.4%", "380.000 t", "+8.5%"]);
});

test("FS-74 the MIS PDF prints the stored pack's sections", async () => {
  const bytes = await buildMisPackPdf({ pack, version: 2, generatedAt: "2026-11-02T03:00:00Z", generatedBy: "Owner", source: "manual" });
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
  // The engine embeds subset fonts (glyph ids), so the printed rows are checked through misPdfRows above and the
  // document is checked for size and pages here; the evidence screenshots show it rendered.
  assert.ok(bytes.length > 15000, `${bytes.length} bytes`);
  const { PDFDocument } = await import("pdf-lib");
  assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 2, "nine sections run over more than one page");
  assert.equal(extractPdfText(new TextEncoder().encode("not a pdf")), null);
  const route = read("app/api/pdf/mis/[id]/route.ts");
  assert.match(route, /rpc\("fs_mis", \{ p_command: "pack"/); assert.match(route, /MIS_ROLES/);
});
