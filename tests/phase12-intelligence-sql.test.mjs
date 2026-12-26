import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { frameworkSchema, governanceSchema, signalsPageSchema, thresholdsSchema } from "../lib/intelligence/operational.ts";

// Phase 12 (migration 20261215600000): one operational intelligence framework over the existing jobs, proposals and
// exceptions; 18 deterministic detectors with the ten fields §38 requires; §39 governance. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const ic = (command, payload, actor = i.owner) => f.ap("intelligence_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const MONEY = ["unprotected_metal_exposure", "low_margin_quotations", "overdue_receivables", "broken_payment_promises"];
const FIELDS = ["condition", "sources", "severity", "impact", "action", "department", "respond_within_hours", "authorization", "confidence", "verification"];

async function allSignals(actor = i.owner, payload = {}) {
  const rows = []; let first;
  for (let page = 1; page < 30; page += 1) {
    const r = await ic("signals", { ...payload, page }, actor);
    signalsPageSchema.parse(r);
    first ??= r;
    rows.push(...r.rows);
    if (rows.length >= r.total) return { rows, total: r.total, first };
  }
  throw new Error("too many pages");
}

/** One record behind each detector that has a fixture source. */
async function seedConditions() {
  const press = f.next();
  await f.seed(`insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,'Press 7','extrusion_press','active',true)`, [press, i.company]);
  // Late order with billets short
  const late = await f.order({ kg: 500 });
  await f.seed(`update orders set expected_dispatch_date=current_date-5, current_stage='extrusion_planned', manufacturing_weight_kg=800, billets_short=4, billets_required=10 where id=$1`, [late.order]);
  // Low-margin quotation against a 10 % minimum
  const quote = await f.reviewQuote({ total: 100000 });
  await f.seed(`update quotes set estimated_profit_percent=2 where id=$1`, [quote]);
  await f.seed(`update company_settings set minimum_margin_percent=10 where company_id=$1`, [i.company]);
  // Recovery: three jobs at 85 % a month ago, two at 70 % this week on the same press; one with heavy rejection
  const jobs = [];
  for (const [good, days, rejected] of [[850, 30, 0], [850, 31, 0], [850, 32, 0], [700, 2, 0], [700, 3, 120]]) {
    const job = await f.job({ kg: good });
    await f.seed(`update production_jobs set machine_id=$2, completed_at=now()-make_interval(days=>$3::int), input_billet_weight=1000, output_good_weight=$4, rejected_weight=$5 where id=$1`,
      [job, press, days, good, rejected]);
    jobs.push(job);
  }
  // Energy: 0.5 kWh/kg before, 0.9 this week
  for (const days of [20, 25, 30, 35, 40]) await f.seed(`insert into energy_readings(id,company_id,machine_id,reading_date,energy_type,consumption,unit,production_kg)
    values($1,$2,'P7',current_date-$3::int,'electricity',500,'kWh',1000)`, [f.next(), i.company, days]);
  await f.seed(`insert into energy_readings(id,company_id,machine_id,reading_date,energy_type,consumption,unit,production_kg) values($1,$2,'P7',current_date-1,'electricity',900,'kWh',1000)`, [f.next(), i.company]);
  // Die failures: three in the last 45 days
  for (const days of [5, 15, 30]) await f.seed(`insert into die_failures(id,company_id,die_id,occurred_at,failure_mode,description,recorded_by) values($1,$2,$3,now()-make_interval(days=>$4::int),'crack','Bridge crack',$5)`,
    [f.next(), i.company, i.die, days, i.production]);
  // Downtime: five hours stopped this week, none before
  await f.seed(`insert into press_stops(id,company_id,machine_id,reason,starts_at,ends_at,opened_by) values($1,$2,$3,'power',now()-interval '2 days',now()-interval '2 days'+interval '300 minutes',$4)`,
    [f.next(), i.company, press, i.production]);
  // Two NCRs on one profile
  for (const n of [1, 2]) await f.seed(`insert into quality_ncrs(id,company_id,ncr_number,status,source_kind,source_id,profile_id,title,created_at) values($1,$2,$3,'open','job',$4,$5,'Dimension out',now()-make_interval(days=>$6::int))`,
    [f.next(), i.company, `NCR-P12-${n}`, jobs[n + 2], i.profile2, n * 5]);
  // A bundle available for 200 days with no position recorded
  await f.seed(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,quantity_pieces,total_weight_kg,status,bundle_number,created_at)
    values($1,$2,$3,'mill',6,20,1200,'available','B-OLD-1',now()-interval '200 days')`, [f.next(), i.company, i.profile2]);
  // A broken promise on an overdue invoice
  const inv = await one("select id, amount_paid, coalesce(credited_amount,0) credited from invoices where id=$1", [i.inv1]);
  await f.seed(`insert into collection_promises(id,company_id,invoice_id,employee_id,original_due_date,due_date,amount,baseline_paid,baseline_cash,baseline_credited)
    values($1,$2,$3,$4,current_date-3,current_date-1,5000,$5,0,$6)`, [f.next(), i.company, i.inv1, i.accounts, inv.amount_paid ?? 0, inv.credited]);
  // An open purchase order 30 days old with nothing received
  const po = f.next();
  await f.seed(`insert into purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,status,idempotency_key,request_hash,created_by,updated_by)
    values($1,$2,$3,'Billet Supplier','PO-P12-1',current_date-30,'open',$4,'h',$5,$5)`, [po, i.company, i.vendor, crypto.randomUUID(), i.accounts]);
  await f.seed(`insert into purchase_order_lines(id,company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent)
    values($1,$2,$3,1,'Billet 6063','7 inch','kg',5000,240,18)`, [f.next(), i.company, po]);
  // An open complaint
  await f.seed(`insert into customer_complaints(id,company_id,customer_id,description,logged_by,fingerprint,complaint_number,status,severity)
    values($1,$2,$3,'Scratches on visible face',$4,'fp-p12','CC-P12-1','open','high')`, [f.next(), i.company, i.customer2, i.sales]);
  // An exception past its due time and an overdue handoff task
  await f.seed(`insert into olo_exceptions(id,company_id,exception_number,code,source_type,source_id,cycle,status,severity,owner_department,title,summary,action_plan,approval,due_at)
    values($1,$2,'EX-2026-9912','production_delay','production_job',$3,1,'open','medium','production_planning','Job behind its slot','Behind','Replan','None',now()-interval '30 hours')`,
    [f.next(), i.company, jobs[3]]);
  await f.seed(`insert into tasks(id,company_id,title,status,handoff_key,handoff_team,handoff_quantity_kg,handoff_source_type,handoff_source_id,due_date)
    values($1,$2,'Hand bundles to dispatch','open','p12-handoff','dispatch',400,'packaging_job',$3,current_date-2)`, [f.next(), i.company, f.next()]);
  return { press, late, quote, jobs };
}

test("P12 framework: 15 domains place every existing job once, with its last run; roles and money are respected", async () => {
  const fw = await ic("framework", {}, i.production);
  frameworkSchema.parse(fw); // the page reads exactly this shape
  assert.equal(fw.domains.length, 15);
  const registry = (await f.db.query("select job_key from private.ap_job_registry()")).rows.map((r) => r.job_key).sort();
  const mapped = fw.domains.flatMap((d) => d.jobs.map((j) => j.job_key)).sort();
  assert.deepEqual(mapped, registry, "every scheduled job appears in exactly one domain");
  const detectors = fw.domains.flatMap((d) => d.detectors);
  assert.equal(detectors.length, 18);
  for (const d of detectors) {
    if (MONEY.includes(d.kind)) { assert.equal(d.restricted, true); assert.equal(d.count, null); } else assert.equal(d.restricted, false);
  }
  const owner = await ic("framework", {}, i.owner);
  assert.ok(owner.domains.flatMap((d) => d.detectors).every((d) => d.restricted === false && d.count !== null));
  await f.seed("update app_users set dealer_id=gen_random_uuid() where id=$1", [i.dealer]); // a working dealer login, refused by its role
  await refused(ic("framework", {}, i.dealer), /not permitted|role|denied/i);
  await refused(ic("governance", {}, i.production), /not permitted|role|denied/i);
  await refused(ic("settings.save", { reason: "Tighter thresholds", delay_horizon_days: 2 }, i.admin), /not permitted|role|denied/i);
  await refused(ic("signals", { domain: "weather" }), /Unknown domain/);
});

test("P12 detectors: each condition is found with all ten fields; money stays with finance roles", async () => {
  const seeded = await seedConditions();
  const { rows, first } = await allSignals(i.owner);
  const kinds = new Set(rows.map((r) => r.kind));
  for (const kind of ["orders_likely_delayed", "material_shortages", "low_margin_quotations", "abnormal_recovery", "excessive_scrap", "abnormal_energy", "die_failure_rate",
    "unusual_downtime", "repeated_quality_failures", "stock_discrepancies", "idle_capacity", "stagnant_inventory", "overdue_receivables", "broken_payment_promises",
    "supplier_delivery_risk", "customer_dissatisfaction", "unresolved_handoffs"]) assert.ok(kinds.has(kind), `${kind} detected`);
  assert.equal(first.rows.length, 10, "ten per page");
  assert.equal(new Set(rows.map((r) => `${r.kind}:${r.subject}:${r.sources[0].id}`)).size, rows.length, "pages neither repeat nor skip a recommendation");
  for (const r of rows) {
    for (const field of FIELDS) assert.ok(r[field] !== null && r[field] !== undefined && r[field] !== "", `${r.kind}.${field}`);
    assert.ok(Array.isArray(r.sources) && r.sources.length > 0 && r.sources.every((s) => s.id && s.href), `${r.kind} sources`);
    assert.ok(["critical", "high", "medium", "low"].includes(r.severity));
    assert.ok(["high", "medium", "low"].includes(r.confidence));
  }
  const delayed = rows.find((r) => r.kind === "orders_likely_delayed" && r.sources[0].id === seeded.late.order);
  assert.equal(delayed.severity, "critical"); assert.match(delayed.condition, /4 billets short/);
  const recovery = rows.find((r) => r.kind === "abnormal_recovery");
  assert.match(recovery.condition, /Recovery 70(\.0)? % over the last 14 days against 85(\.0)? %/);
  assert.ok(rows.some((r) => r.kind === "excessive_scrap" && r.sources[0].id === seeded.jobs[4]));
  assert.ok(rows.some((r) => r.kind === "idle_capacity" && r.sources[0].id === seeded.press));
  // Severity ordering: critical first
  const ranks = rows.map((r) => ["critical", "high", "medium", "low"].indexOf(r.severity));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  // Production staff see operational recommendations, never the money ones
  const floor = await allSignals(i.production);
  assert.equal(floor.first.restricted, true);
  assert.ok(floor.rows.length > 0 && floor.rows.every((r) => !MONEY.includes(r.kind)));
  assert.ok(floor.rows.every((r) => r.impact_value === null), "no amount reaches a role that does not read money, e.g. a delayed order's value");
  assert.ok(rows.some((r) => r.kind === "orders_likely_delayed" && r.impact_value !== null), "finance roles still see it");
  // Filters
  const quality = await allSignals(i.owner, { domain: "quality" });
  assert.ok(quality.rows.length > 0 && quality.rows.every((r) => r.domain === "quality"));
  const high = await allSignals(i.owner, { severity: "high" });
  assert.ok(high.rows.every((r) => r.severity === "high"));
  // Reading changes nothing
  const before = await one("select count(*)::int n from audit_logs");
  await ic("signals", {}, i.owner);
  assert.equal((await one("select count(*)::int n from audit_logs")).n, before.n);
});

test("P12 a payment promise is kept only by cash, as collections counts it; a credit note does not keep it", async () => {
  await seedConditions();
  const broken = async () => (await allSignals(i.owner, { kind: "broken_payment_promises" })).rows.filter((r) => r.sources[0].id === i.inv1);
  assert.equal((await broken()).length, 1);
  await f.seed(`update invoices set credited_amount=coalesce(credited_amount,0)+5000 where id=$1`, [i.inv1]);
  assert.equal((await broken()).length, 1, "a credit is not money received");
  await f.seed(`insert into payments(id,company_id,invoice_id,payment_date,amount,payment_method,payment_status) values($1,$2,$3,current_date,5000,'bank_transfer','PAID')`,
    [f.next(), i.company, i.inv1]);
  assert.equal((await broken()).length, 0, "cash received since the promise keeps it");
});

test("P12 thresholds are owner settings, audited, and change what is detected", async () => {
  await seedConditions();
  const s = await ic("settings", {}, i.admin);
  thresholdsSchema.parse(s);
  assert.equal(s.stagnant_days, 90); assert.equal(s.configured, false);
  const base = { delay_horizon_days: 3, recovery_drop_points: 5, rejection_percent: 5, energy_ratio: 1.25, downtime_ratio: 2, downtime_min_minutes: 120, die_failures_90d: 2,
    ncr_repeat: 2, supplier_open_days: 14, idle_horizon_days: 2, overdue_grace_days: 0 };
  await refused(ic("settings.save", { ...base, stagnant_days: 300, reason: "x" }), /reason/);
  await refused(ic("settings.save", { ...base, stagnant_days: 5, reason: "Too short a window" }), /check|violates/);
  const saved = await ic("settings.save", { ...base, stagnant_days: 300, ncr_repeat: 5, reason: "Only flag stock idle for 300 days" });
  assert.equal(saved.stagnant_days, 300); assert.equal(saved.configured, true);
  const { rows } = await allSignals(i.owner);
  assert.ok(!rows.some((r) => r.kind === "stagnant_inventory"));
  assert.ok(!rows.some((r) => r.kind === "repeated_quality_failures"));
  assert.ok((await one("select count(*)::int n from audit_logs where action='intelligence.settings_saved'")).n === 1);
});

test("P12 governance: assistant configuration and audit history, human review, and the decisions no model may take", async () => {
  await f.seed(`insert into factory_assistant_interactions(company_id,user_id,request_id,request_hash,mode,provider,status,prompt,result) values($1,$2,$3,repeat('a',64),'signals','local','completed','{}','{}'::jsonb),
    ($1,$2,$4,repeat('b',64),'intake','nvidia','failed','{}','{}'::jsonb)`, [i.company, i.owner, crypto.randomUUID(), crypto.randomUUID()]);
  const g = await ic("governance", {}, i.admin);
  governanceSchema.parse(g);
  assert.equal(g.assistant.requests_30d, 2); assert.equal(g.assistant.failed_30d, 1); assert.equal(g.assistant.external_30d, 1);
  assert.equal(g.proposals.decided_without_person, 0);
  assert.deepEqual(g.protected_decisions.map((d) => d.decision), ["Payments", "Financial write-offs", "Material release", "Failed chemistry", "Quality concessions",
    "Safety overrides", "Engineering parameter changes"]);
  for (const d of g.protected_decisions) assert.equal(d.in_place, true, `${d.decision} has its deterministic control`);
  assert.equal(typeof g.provider.ai_enabled, "boolean");
  assert.ok(g.safeguards.length >= 5);
  // Every detector and the governance read are definer functions not callable by app roles directly
  const direct = await one(`select has_function_privilege('authenticated','private.p12_signals(uuid)','execute') s, has_function_privilege('authenticated','private.p12_governance(uuid)','execute') g`);
  assert.equal(direct.s, false); assert.equal(direct.g, false);
});
