import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { EXCEPTION_CODES, EXCEPTION_TITLES, EXCEPTION_MUTATIONS, exceptionCommandSchema, affectedText } from "../lib/workflow/exception-register.ts";

// Order lifecycle orchestration Phase 8 — the full integration audit. The migration's catalogue must match the
// directive's thirty exception workflows; every row of the section 41 alert matrix and every section 45 acceptance
// scenario points at the automated test that proves it (checked here, so the map cannot drift from the tests).
const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const migration = read("supabase/migrations/20261127100000_order_lifecycle_orchestration_phase8.sql");
const titlesOf = file => [...read(file).matchAll(/^test\((["'])(.+?)\1/gm)].map(m => m[2]);
const P = "tests/order-lifecycle-orchestration";

/** [test file, a phrase of the test title] — the test must exist and its title contain the phrase. */
const proves = (file, phrase) => ({ file, phrase });
const ALERT_MATRIX = {
  "Quotation sent → assigned sales: follow up": proves("tests/autopilot-batch5-sql.test.mjs", "AP-071 the morning job schedules follow-ups"),
  "Follow-up overdue → sales / supervisor: record outcome": proves(`${P}-phase8-sql.test.mjs`, "alert matrix: quotation accepted"),
  "Quotation accepted → finance: monitor PO/payment": proves(`${P}-phase8-sql.test.mjs`, "alert matrix: quotation accepted"),
  "PO mismatch → sales + finance: resolve discrepancy": proves(`${P}-phase8-sql.test.mjs`, "commercial: PO mismatch with the quotation"),
  "Finance clearance completed → production planning: plan order": proves(`${P}-phase8-sql.test.mjs`, "finance clearance"),
  "Order enters top 5 → foundry / billet team: allocate billets": proves(`${P}-sql.test.mjs`, "rank 6 to 5 opens one billet task"),
  "Billet shortage detected → procurement + foundry: resolve supply": proves(`${P}-sql.test.mjs`, "material risk: a shortfall after higher-priority demand"),
  "Billet receipt available → billet team: inspect and allocate": proves(`${P}-phase8-sql.test.mjs`, "billet receipt"),
  "Order enters top 3 → die team: prepare die": proves(`${P}-sql.test.mjs`, "rank 10 to rank 2 gets billet and die work"),
  "Custom die received → tool room / QA: inspect and trial": proves(`${P}-phase8-sql.test.mjs`, "die received"),
  "Custom die trial failure → die team + production + QA: correct defect": proves(`${P}-phase8-sql.test.mjs`, "custom die trial failure and approval"),
  "Custom die trial approved → production planning: release die": proves(`${P}-phase8-sql.test.mjs`, "custom die trial failure and approval"),
  "All production gates passed → production: start approved run": proves(`${P}-sql.test.mjs`, "ready is announced once"),
  "Production interrupted → production manager: resolve stoppage": proves(`${P}-phase5-sql.test.mjs`, "runs: start and interruption notify"),
  "Production completed → QA/QC: first-stage inspection": proves(`${P}-phase5-sql.test.mjs`, "runs: a completed run gives QA one initial QC task"),
  "First QC passed → ageing / next operation: process material": proves(`${P}-phase5-sql.test.mjs`, "ageing: release, cycle"),
  "First QC failed → QA + production: hold and investigate": proves(`${P}-batch2-sql.test.mjs`, "containment: a failed sample holds the lot"),
  "Ageing completed → QA/QC: final inspection": proves(`${P}-phase5-sql.test.mjs`, "ageing: release, cycle, overdue, deviation and review"),
  "Final QC passed → next operation / packaging: accept released material": proves(`${P}-phase6-sql.test.mjs`, "packaging release: an ageing route is released to packaging by the final QC"),
  "Final QC failed → QA + production manager + factory manager + owner: contain and resolve": proves(`${P}-phase8-sql.test.mjs`, "final QC rejection until dispositioned"),
  "Remelt approval required → factory manager / owner: approve or reject": proves(`${P}-batch2-sql.test.mjs`, "remelt: nobody below the factory manager"),
  "Remelt approved → foundry: receive scrap": proves(`${P}-batch2-sql.test.mjs`, "foundry weigh-in"),
  "Packaging completed → dispatch + admin + finance + factory manager: prepare shipment": proves(`${P}-phase8-sql.test.mjs`, "packaging completed"),
  "Dispatch clearance required → finance: verify release": proves(`${P}-batch3-sql.test.mjs`, "payment before dispatch blocks the gate"),
  "Material dispatched → sales + finance + logistics: monitor delivery": proves(`${P}-phase8-sql.test.mjs`, "dispatch and delivery: missing e-way bill"),
  "Delivery overdue → dispatch + sales: follow up": proves(`${P}-batch2-sql.test.mjs`, "delivery: overdue confirmation goes to dispatch"),
  "Delivery confirmed → sales: verify acceptance": proves(`${P}-batch2-sql.test.mjs`, "delivery opens the customer acceptance follow-up"),
  "Customer rejection → QA + sales + factory manager: investigate and resolve": proves(`${P}-phase7-sql.test.mjs`, "complaint: logged formally, everyone told at once"),
  "Payment overdue → finance: collect payment": proves(`${P}-phase7-sql.test.mjs`, "payment follow-up: a due invoice gives finance a task"),
  "Order fully closed → relevant management: review completion": proves(`${P}-phase7-sql.test.mjs`, "closure: acceptance pending, operationally fulfilled")
};
const ACCEPTANCE = {
  1: proves("tests/autopilot-batch5-sql.test.mjs", "AP-071 the morning job schedules follow-ups, raises a task"),
  2: proves(`${P}-phase8-sql.test.mjs`, "alert matrix: quotation accepted"),
  3: proves(`${P}-batch3-sql.test.mjs`, "credit terms change nothing; payment before dispatch blocks the gate until accounts confirm a payment"),
  4: proves(`${P}-batch3-sql.test.mjs`, "advances and order payments cover the requirement"),
  5: proves(`${P}-phase8-sql.test.mjs`, "commercial: PO mismatch with the quotation"),
  6: proves(`${P}-phase8-sql.test.mjs`, "a commercially unapproved order cannot start production"),
  7: proves(`${P}-phase8-sql.test.mjs`, "authorised credit terms start without an advance"),
  8: proves(`${P}-sql.test.mjs`, "rank 6 to 5"),
  9: proves(`${P}-sql.test.mjs`, "rank 10 to rank 2"),
  10: proves(`${P}-sql.test.mjs`, "reruns never duplicate"),
  11: proves(`${P}-sql.test.mjs`, "in-house cast billets are allocated before outsourced ones"),
  12: proves("tests/manual-billet-allocation.test.mjs", "manual billet allocation uses actual requirement and production lineage"),
  13: proves(`${P}-sql.test.mjs`, "material risk: a shortfall after higher-priority demand opens one shortage task"),
  14: proves(`${P}-sql.test.mjs`, "opens one shortage task before rank 5"),
  15: proves("tests/manual-billet-allocation-actions.test.mjs", "manual billet actions and SQL boundaries preserve one allocation"),
  16: proves(`${P}-sql.test.mjs`, "die preparation: checks, evidence"),
  17: proves(`${P}-phase8-sql.test.mjs`, "die and production: die not available"),
  18: proves(`${P}-phase8-sql.test.mjs`, "custom die trial failure and approval"),
  19: proves(`${P}-phase8-sql.test.mjs`, "custom die trial failure and approval"),
  20: proves(`${P}-sql.test.mjs`, "start guard: off by default; when enforced, an unprepared or unheated die cannot start"),
  21: proves(`${P}-phase8-sql.test.mjs`, "a revoked clearance withdraws the ready announcement"),
  22: proves(`${P}-phase8-sql.test.mjs`, "a completed run keeps its die, press, profile and billet references"),
  23: proves(`${P}-phase5-sql.test.mjs`, "QC route control: off by default; when on, ageing loads need first-stage QC"),
  24: proves(`${P}-batch2-sql.test.mjs`, "containment: 700 accepted, 200 rejected, 100 still held"),
  25: proves(`${P}-phase5-sql.test.mjs`, "ageing: release, cycle, overdue, deviation and review tasks"),
  26: proves(`${P}-phase5-sql.test.mjs`, "final QC: QA records accepted and rejected kilograms"),
  27: proves(`${P}-batch2-sql.test.mjs`, "containment: a failed sample holds the lot, opens an NCR and a QA task"),
  28: proves(`${P}-batch2-sql.test.mjs`, "child lots, partial fulfilment"),
  29: proves(`${P}-sql.test.mjs`, "partial QC acceptance is not completion"),
  30: proves(`${P}-batch2-sql.test.mjs`, "remelt: nobody below the factory manager scraps rejected material"),
  31: proves(`${P}-batch2-sql.test.mjs`, "approval, foundry weigh-in and reconciliation"),
  32: proves(`${P}-batch2-sql.test.mjs`, "stops packaging and new approvals"),
  33: proves(`${P}-phase8-sql.test.mjs`, "rework until reinspection"),
  34: proves(`${P}-phase6-sql.test.mjs`, "packaging release: an ageing route is released to packaging"),
  35: proves(`${P}-phase6-sql.test.mjs`, "with the receipt control on only received bundles load"),
  36: proves("tests/autopilot-batch4-sql.test.mjs", "AP-018 a bundle loaded on one vehicle cannot be loaded on another"),
  37: proves(`${P}-batch3-sql.test.mjs`, "payment before dispatch blocks the gate"),
  38: proves(`${P}-phase7-sql.test.mjs`, "shipment tracking: updates move the shipment through its states"),
  39: proves(`${P}-phase7-sql.test.mjs`, "delivery discrepancy: a partial POD opens a sales task"),
  40: proves(`${P}-phase7-sql.test.mjs`, "complaint: logged formally"),
  41: proves(`${P}-phase7-sql.test.mjs`, "closed with finance open, settled, finally closed"),
  42: proves("tests/costing-rate-sql.test.mjs", "rates are commercial: production, dealers and other companies cannot read them"),
  43: proves(`${P}-batch2-sql.test.mjs`, "remelt: a proposer cannot approve their own request"),
  44: proves("tests/department-handoff-sql.test.mjs", "reprocessing the same release event never creates a second handoff"),
  45: proves(`${P}-sql.test.mjs`, "queue: ranks come from press slots"),
  46: proves(`${P}-phase5-sql.test.mjs`, "QC route control: every guarded release takes one per-job lock before reading its total"),
  47: proves(`${P}-phase8-sql.test.mjs`, "reliability: a failing exception evaluation never blocks the business change"),
  48: proves(`${P}-batch2-sql.test.mjs`, "change control: an approved order change withdraws stale billet work"),
  49: proves(`${P}-phase8-sql.test.mjs`, "only the owning department acknowledges and records actions"),
  50: proves(`${P}-phase7-sql.test.mjs`, "the guard refuses open obligations")
};

test("the catalogue in the migration lists the directive's thirty exception workflows in order, each with all eight attributes", () => {
  const block = migration.slice(migration.indexOf("insert into public.olo_exception_types"), migration.indexOf("-- Register and its history"));
  const rows = [...block.matchAll(/^\('([a-z_]+)', (\d+), '([^']+)', '([a-z]+)', '([a-z_]+)', '\{([a-z_,]*)\}', '(low|medium|high|critical)',/gm)];
  assert.deepEqual(rows.map(r => r[1]), [...EXCEPTION_CODES]);
  assert.deepEqual(rows.map(r => Number(r[2])), Array.from({ length: 30 }, (_, n) => n + 1));
  for (const r of rows) assert.equal(r[3], EXCEPTION_TITLES[r[1]], `${r[1]} has the screen title`);
  // Owner, severity, action plan, approval, due time, escalation, resolution and detection are NOT NULL with length checks.
  for (const column of ["owner_department text not null", "severity text not null", "action_plan text not null", "approval text not null", "due_hours integer not null",
    "escalation text not null", "resolution text not null", "detection text not null"]) assert.ok(block.length && migration.includes(column), column);
  // Affected records and quantities live on each occurrence.
  for (const column of ["order_id uuid", "production_job_id uuid", "dispatch_id uuid", "affected_kg numeric", "affected_count integer", "approval_status text", "due_at timestamptz not null",
    "escalation_level smallint", "resolution_evidence jsonb"]) assert.ok(migration.includes(column), column);
});

test("every exception type has a classifier in the scan, and none closes because another status moved", () => {
  const scan = migration.slice(migration.indexOf("create or replace function private.olo_exception_scan"), migration.indexOf("-- Evaluation: open, update and close register records"));
  for (const code of EXCEPTION_CODES) assert.ok(scan.includes(`'${code}'`), `${code} is classified`);
  // A record whose source vanished stays open and is flagged; it is never closed by the engine without a resolution.
  const evaluate = migration.slice(migration.indexOf("create or replace function private.olo_evaluate_exceptions"), migration.indexOf("-- Alert matrix rows no module raised"));
  assert.match(evaluate, /set source_missing_at = clock_timestamp\(\) where id = e\.id/);
  assert.doesNotMatch(evaluate.slice(evaluate.indexOf("stays open")), /set status = 'resolved'/);
  assert.match(migration, /A closed exception is not reopened/);
  assert.match(migration, /Exception records are kept; they cannot be deleted/);
});

test("alert matrix (section 41): each of the thirty rows points at the test that proves it", () => {
  assert.equal(Object.keys(ALERT_MATRIX).length, 30);
  for (const [row, { file, phrase }] of Object.entries(ALERT_MATRIX)) {
    assert.ok(existsSync(new URL(file, root)), `${row}: ${file} exists`);
    assert.ok(titlesOf(file).some(t => t.includes(phrase)), `${row}: a test in ${file} covers "${phrase}"`);
  }
});

test("acceptance scenarios (section 45): each of the fifty points at the test that proves it", () => {
  assert.deepEqual(Object.keys(ACCEPTANCE).map(Number), Array.from({ length: 50 }, (_, n) => n + 1));
  for (const [n, { file, phrase }] of Object.entries(ACCEPTANCE)) {
    assert.ok(existsSync(new URL(file, root)), `${n}: ${file} exists`);
    assert.ok(titlesOf(file).some(t => t.includes(phrase)), `scenario ${n}: a test in ${file} covers "${phrase}"`);
  }
});

test("the commercial start guard and the eight new alert sources are in the migration", () => {
  assert.match(migration, /create trigger a_a_olo_p8_commercial_start before update of status on public\.production_jobs/);
  for (const type of ["olo_quote_accepted", "olo_finance_cleared", "olo_billet_receipt", "olo_die_received", "olo_die_trial_approved", "olo_packaging_completed", "olo_material_dispatched",
    "olo_followup_overdue"]) assert.ok(migration.includes(`'${type}'`), type);
});

test("commands: the screen request schema mirrors the database command; unknown keys are refused", () => {
  assert.equal(exceptionCommandSchema.safeParse({ command: "list", view: "open", page: 1, sort: "severity", direction: "desc", code: "press_breakdown", severity: "critical", department: "production" }).success, true);
  assert.equal(exceptionCommandSchema.safeParse({ command: "list", view: "everything" }).success, false);
  assert.equal(exceptionCommandSchema.safeParse({ command: "list", status: "resolved" }).success, false, "no way to filter on a field the command does not take");
  assert.equal(exceptionCommandSchema.safeParse({ command: "resolve", id: "0e800000-0000-4000-8000-000000000001" }).success, false, "people cannot resolve a record");
  assert.equal(exceptionCommandSchema.safeParse({ command: "close_unverified", id: "0e800000-0000-4000-8000-000000000001", note: "short" }).success, false);
  assert.deepEqual([...EXCEPTION_MUTATIONS].sort(), ["acknowledge", "close_unverified", "note", "refresh"]);
  for (const c of ["catalogue", "board", "list", "get", "acknowledge", "note", "close_unverified", "refresh"]) assert.ok(migration.includes(`p_command = '${c}'`) || migration.includes(`'${c}'`), c);
  assert.equal(affectedText({ affected_kg: 800, affected_count: 1, affected_unit: "job(s) on the machine" }, kg => `${kg} kg`), "800 kg · 1 job(s) on the machine");
  assert.equal(affectedText({ affected_kg: null, affected_count: null, affected_unit: null }, kg => `${kg} kg`), "");
});

test("screens: overview by severity (10 per group), database with server-side pagination, filters and sorting, detail; staff only", () => {
  const overview = read("app/(dashboard)/orders/exceptions/page.tsx");
  const database = read("app/(dashboard)/orders/exceptions/database/page.tsx");
  const detail = read("app/(dashboard)/orders/exceptions/[id]/page.tsx");
  assert.match(overview, /command: "board"/);
  assert.match(overview, /View database/);
  assert.match(migration, /order by e\.due_at < now\(\) desc, e\.due_at, e\.opened_at limit 10/, "each severity group shows at most 10");
  assert.match(database, /command: "list", view, page, sort, direction/);
  for (const f of ["code", "severity", "department", "order_id"]) assert.ok(database.includes(`p.set("${f}"`), `${f} filter kept across pages`);
  assert.match(migration, /offset \(v_page - 1\) \* 10 limit 10/, "the database pages at 10 rows on the server");
  assert.match(detail, /command: "get", id/);
  for (const page of [overview, database, detail]) assert.match(page, /context\.dealerId \|\| !hasRouteAccess\("\/orders\/exceptions", context\.role\)/);
  const permissions = read("lib/auth/route-permissions.ts");
  const line = permissions.split("\n").find(l => l.includes('"/orders/exceptions"'));
  assert.ok(line && !/dealer/.test(line), "the register is for internal staff only");
  assert.match(read("lib/realtime/live.ts"), /"olo_exceptions"[,\]][^;]*as const/, "the register refreshes live");
  assert.match(read("app/(dashboard)/orders/[id]/lifecycle/page.tsx"), /orderExceptionsSchema/);
  assert.match(read("app/(dashboard)/orders/lifecycle/page.tsx"), /href="\/orders\/exceptions"/);
});

test("Hindi: the lifecycle labels for exceptions exist in both languages with the same placeholders", () => {
  const src = read("lib/i18n/floor-delivery-closure.ts");
  for (const key of ["olo.lc.exceptionsBoard", "olo.lc.exceptions", "olo.lc.exceptionLine", "olo.lc.exceptionNone"]) {
    assert.equal(src.split(`"${key}"`).length - 1, 2, `${key} in English and Hindi`);
  }
  assert.match(src, /"olo\.lc\.exceptionLine": "\{owner\} · नियत समय \{at\}"/);
});
