import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i, istDay } from "../scripts/lib/fs-batch4-fixture.mjs";
import { seedCosting, seedRuns } from "../scripts/lib/fs-cost-kpi-seed.mjs";

// Cost, KPIs and management reporting (migration 20261130100000) on the replayed migration chain: the costing spine
// (FS-12), energy into job cost (FS-123), the KPI path (FS-77/132), the brief and cockpit (FS-38), budgets and the MIS
// pack (FS-74). Expected values are worked out by hand from scripts/lib/fs-cost-kpi-seed.mjs.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cost = (command, payload = {}, actor = i.owner) => f.call("fs_costing", command, payload, actor);
const mis = (command, payload = {}, actor = i.owner) => f.call("fs_mis", command, payload, actor);
const num = v => (v === null || v === undefined ? v : Number(v));
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const denied = e => e.code === "42501";
const says = text => e => e.message.includes(text);
const yesterday = () => ({ from: istDay(-1), to: istDay(-1) });

// ---------------------------------------------------------------------------------------------------------------- FS-12
test("FS-12 a completed job's actual cost, line by line, with each basis", async () => {
  const s = await seedCosting(f);
  const a = await cost("job", { job_id: s.jobA });
  assert.equal(num(a.good_kg), 900);
  assert.equal(num(a.input_kg), 1000); assert.equal(a.input_basis, "issued billets");
  assert.equal(num(a.metal_cost), 248000, "600 kg x 250 (lot) + 400 kg x 245 (approved billet rate)");
  assert.equal(a.metal_basis, "billet lot cost + standard billet rate");
  assert.equal(num(a.metal_rate), 248);
  assert.equal(num(a.press_hours), 1.25, "4 gaps of 900 s + the mean 900 s for the last push = 4500 s");
  assert.equal(num(a.conversion_cost), 5000); assert.equal(a.conversion_basis, "press hours x press rate");
  assert.equal(num(a.energy_cost), 3157.89, "4000 x 4500 / (4500 + 1200)");
  assert.equal(num(a.die_cost), 1800, "900 kg x 1,20,000 / 60,000 kg");
  assert.equal(num(a.finishing_cost), 0); assert.equal(a.finishing_basis, "mill finish");
  assert.equal(num(a.packing_cost), 240, "(15 - 3) units x 2000 / 100");
  assert.equal(num(a.freight_cost), 5000, "billed amount wins over the chosen amount");
  assert.equal(num(a.other_cost), 1000, "1180 less 180 GST");
  assert.equal(num(a.scrap_credit), 7500, "50 kg recoverable x 150");
  assert.equal(num(a.total_cost), 256697.89);
  assert.equal(a.complete, true); assert.deepEqual(a.missing, []);
  assert.equal(num(a.revenue), 290000, "3,00,000 invoiced less 10,000 credited, all of the order's good kg");
  assert.equal(num(a.margin), 33302.11);
  assert.equal(num(a.recovery_percent), 90);
  assert.equal(num(a.kg_per_press_hour), 720);
  const metal = a.lines.find(l => l.key === "metal");
  assert.equal(num(metal.per_kg), 275.5556); assert.equal(num(metal.estimate_per_kg), 240); assert.equal(num(metal.variance_per_kg), 35.5556);
  assert.equal(num(a.lines.find(l => l.key === "scrap_credit").amount), -7500);
  assert.equal(num(a.estimate.recovery_percent), 92);
  assert.equal(a.energy.length, 1); assert.equal(a.energy[0].basis, "press_time"); assert.equal(num(a.energy[0].kwh), 394.737);

  const b = await cost("job", { job_id: s.jobB });
  assert.equal(b.input_basis, "job record"); assert.equal(num(b.metal_cost), 80850, "330 kg x 245");
  assert.equal(num(b.conversion_cost), 1333.33); assert.equal(num(b.energy_cost), 842.11);
  assert.equal(b.die_cost, null); assert.equal(b.complete, false);
  assert.ok(b.missing.includes("die cost or rated life missing"));
  assert.ok(b.pending.includes("not dispatched yet: freight follows") && b.pending.includes("not invoiced yet"));
  assert.equal(b.margin, null, "an incomplete job has no margin, never one costed at zero");
  assert.equal(b.recovery_percent, null, "recovery needs issued billets (KPI dictionary), even though metal is costed from the job record");
});

test("FS-12 fallbacks are labelled: standard conversion rate without press time, missing rates named", async () => {
  const s = await seedCosting(f);
  await f.seed("delete from production_push_events where production_job_id=$1", [s.jobB]);
  let b = await cost("job", { job_id: s.jobB });
  assert.equal(num(b.conversion_cost), 11400, "300 kg x the approved conversion rate 38");
  assert.equal(b.conversion_basis, "standard conversion rate (no press time recorded)");
  assert.equal(b.energy_cost, null, "the day's reading is shared by press time, and B recorded none");
  assert.ok(b.missing.includes("no energy share for 1 press day(s): reading or press time missing"));
  await f.seed("update costing_rates set status='withdrawn' where company_id=$1", [i.company]);
  b = await cost("job", { job_id: s.jobB });
  assert.equal(b.metal_cost, null); assert.equal(b.conversion_cost, null);
  assert.ok(b.missing.includes("no billet cost (lot price or approved billet rate)"));
  assert.ok(b.missing.includes("no press rate or approved conversion rate"));
  await assert.rejects(() => cost("job", { job_id: f.next() }), says("Job not found"));
});

test("FS-12 overview, jobs database, profit by dimension and losses", async () => {
  const s = await seedCosting(f);
  const o = await cost("overview", yesterday());
  assert.ok(o.jobs >= 2 && o.incomplete_jobs >= 1);
  assert.ok(o.missing.some(m => m.reason === "die cost or rated life missing"));
  const list = await cost("jobs", { ...yesterday(), search: "FS12", sort: "job_number", direction: "asc" });
  assert.deepEqual(list.rows.map(r => r.job_number), ["JOB-FS12-A", "JOB-FS12-B"]);
  assert.equal(list.total_count, 2);
  assert.equal(num(list.rows[0].cost_per_kg), 285.22, "256697.89 / 900");
  assert.equal((await cost("jobs", { ...yesterday(), search: "FS12", state: "incomplete" })).rows[0].job_number, "JOB-FS12-B");
  const byOrder = await cost("profit", { ...yesterday(), dimension: "order" });
  const row = byOrder.rows.find(r => r.label === "SO-FS12-A");
  assert.equal(num(row.margin), 33302.11); assert.equal(num(row.margin_percent), 11.48);
  const b = byOrder.rows.find(r => r.label === "SO-FS12-B");
  assert.equal(b.incomplete_jobs, 1); assert.equal(b.margin, null);
  // A loss: the invoice reduced to 2,00,000 makes order A lose money and head the list.
  await f.seed("update invoices set subtotal=200000 where id=$1", [s.invoice]);
  const losses = await cost("overview", yesterday());
  assert.equal(losses.loss_orders[0].order_number, "SO-FS12-A");
  assert.equal(num(losses.loss_orders[0].margin), -66697.89, "1,90,000 - 2,56,697.89");
  assert.equal((await cost("jobs", { ...yesterday(), state: "loss" })).rows[0].job_number, "JOB-FS12-A");
  const byDie = await cost("profit", { ...yesterday(), dimension: "die" });
  assert.ok(byDie.rows.some(r => r.label === "D-FS12-A"));
  await assert.rejects(() => cost("profit", { dimension: "colour" }), says("Choose order"));
});

test("FS-12 recovery standard: ten measured runs suggest a new standard; applying it is recorded once", async () => {
  const profile = await f.profile({ code: "OM-REC-1" });
  await seedRuns(f, { profile });
  let v = await cost("variance", { from: istDay(-35), to: istDay(0) });
  let sug = v.suggestions.find(x => x.profile_id === profile);
  assert.equal(sug.runs, 10); assert.equal(num(sug.median_percent), 85.9, "median of 85.0, 85.2 .. 86.8");
  assert.equal(num(sug.suggested_percent), 85.9);
  await assert.rejects(() => cost("decide_suggestion", { profile_id: profile, decision: "apply" }, i.accounts), denied);
  const r = await cost("decide_suggestion", { profile_id: profile, decision: "apply", note: "Ten runs agree" });
  assert.equal(num(r.applied_percent), 85.9);
  assert.equal(num((await one("select recovery_target_percent p from aluminium_profiles where id=$1", [profile])).p), 85.9);
  v = await cost("variance", { from: istDay(-35), to: istDay(0) });
  assert.equal(v.suggestions.some(x => x.profile_id === profile), false, "no suggestion until ten new runs");
  await assert.rejects(() => cost("decide_suggestion", { profile_id: profile, decision: "dismiss" }), says("no recovery suggestion"));
  await assert.rejects(() => f.raw("update recovery_standard_decisions set note='x' where profile_id=$1", [profile]), says("kept as it was issued"));
});

test("FS-12 variance row: estimate against actual recovery, scrap and cost per kg", async () => {
  const s = await seedCosting(f);
  const v = await cost("variance", yesterday());
  const a = v.rows.find(r => r.job_id === s.jobA);
  assert.equal(num(a.recovery_actual), 90); assert.equal(num(a.recovery_estimate), 92);
  assert.equal(num(a.scrap_actual), 6, "60 kg process scrap / 1000 kg"); assert.equal(num(a.scrap_estimate), 6);
  assert.equal(num(a.kg_per_hour), 720);
  assert.equal(num(a.estimate_cost_per_kg), 286.5, "240 + 40 + 0 + 2 + 0.5 + 4 + 0");
  assert.equal(num(a.cost_per_kg), 285.22);
  assert.equal(v.rows.find(r => r.job_id === s.jobB).recovery_actual, null, "no issued billets: not captured, as on the KPI page");
});

test("FS-12 job cost rates: one open rate per press, no overlap, finance roles only", async () => {
  const press = await f.press({ name: "Press 9" });
  await cost("set_rate", { kind: "press_hour", machine_id: press, rate: 3500, effective_from: istDay(-5), note: "FY rate" });
  await cost("set_rate", { kind: "press_hour", machine_id: press, rate: 3800, effective_from: istDay(0) });
  const rows = (await f.db.query("select rate, effective_from::text f, effective_to::text t from job_cost_rates where machine_id=$1 order by effective_from", [press])).rows;
  assert.deepEqual(rows.map(r => [num(r.rate), r.f, r.t]), [[3500, istDay(-5), istDay(-1)], [3800, istDay(0), null]]);
  await assert.rejects(() => cost("set_rate", { kind: "press_hour", machine_id: press, rate: 1, effective_from: istDay(-2) }), says("already starts"));
  const r = await cost("rates");
  assert.equal(num(r.presses.find(p => p.machine_id === press).rate), 3800);
  await assert.rejects(() => cost("rates", {}, i.salesManager), denied);
  await assert.rejects(() => cost("rates", {}, i.production), denied);
  assert.equal((await cost("jobs", yesterday(), i.foreign)).rows.length, 0, "another company sees nothing");
});

// ---------------------------------------------------------------------------------------------------------------- FS-123
test("FS-123 an energy reading's production kg comes from completed jobs and its cost reaches the jobs", async () => {
  const s = await seedCosting(f);
  const e = await cost("energy", { month: istDay(-1).slice(0, 7) });
  const rd = e.readings.find(x => x.reading_id === s.reading);
  assert.equal(rd.machine_name, "Press 2 (1800 T)", "matched by press code");
  assert.equal(num(rd.entered_production_kg), 1000); assert.equal(num(rd.production_kg), 1200, "900 + 300 completed on that press that day");
  assert.equal(num(rd.cost_per_kg), 3.3333);
  assert.deepEqual(rd.jobs.map(j => [j.job_number, num(j.cost)]), [["JOB-FS12-A", 3157.89], ["JOB-FS12-B", 842.11]]);
  // With no pushes recorded that day the reading is shared by completed kg.
  await f.seed("delete from production_push_events where production_job_id = any($1)", [[s.jobA, s.jobB]]);
  const e2 = await cost("energy", { month: istDay(-1).slice(0, 7) });
  assert.deepEqual(e2.readings.find(x => x.reading_id === s.reading).jobs.map(j => [j.basis, num(j.cost)]), [["completed_kg", 3000], ["completed_kg", 1000]]);
  // A reading naming no known press is reported, not allocated.
  await f.seed("insert into energy_readings(company_id,machine_id,reading_date,energy_type,consumption,unit,total_cost) values($1,'Compressor',$2,'electricity',50,'kWh',400)", [i.company, istDay(-1)]);
  const e3 = await cost("energy", { month: istDay(-1).slice(0, 7) });
  assert.equal(e3.unmatched_readings, 1);
  assert.equal(e3.readings.find(x => x.machine_text === "Compressor").unallocated, "press_not_matched");
  // A press-day without a reading makes energy missing on the job.
  await f.seed("delete from energy_readings where id=$1", [s.reading]);
  const a = await cost("job", { job_id: s.jobA });
  assert.equal(a.energy_cost, null); assert.ok(a.missing.includes("no energy share for 1 press day(s): reading or press time missing"));
});

test("PR #18 review: an energy share without a rate, or one unpriced finishing job, keeps the job's cost incomplete", async () => {
  const s = await seedCosting(f);
  // Without the day's reading a closed shift meter gives the kWh; with no electricity rate its cost is unknown, not zero.
  await f.seed("delete from energy_readings where id=$1", [s.reading]);
  await f.seed(`insert into press_meter_readings(company_id,machine_id,shift_day,shift_name,opening_kwh,closing_kwh,window_start,window_end,opened_by,closed_by,closed_at)
    values($1,$2,$3::date,'A',1000,1400,($3::date + time '06:00') at time zone 'Asia/Kolkata',($3::date + time '14:00') at time zone 'Asia/Kolkata',$4,$4,now())`, [i.company, s.press, s.day, i.owner]);
  let a = await cost("job", { job_id: s.jobA });
  assert.equal(a.energy_cost, null); assert.equal(a.complete, false); assert.ok(Number(a.energy_kwh) > 0, "the kWh are known");
  assert.ok(a.missing.includes("no electricity rate for 1 energy share(s)"), a.missing.join("; "));
  await f.seed("insert into job_cost_rates(company_id,kind,machine_id,rate,effective_from,created_by) values($1,'electricity_kwh',null,8,current_date-7,$2)", [i.company, i.owner]);
  a = await cost("job", { job_id: s.jobA });
  assert.equal(num(a.energy_cost), Math.round(Number(a.energy_kwh) * 8 * 100) / 100, "priced once the electricity rate is set");
  // Two finishing jobs, only one with a vendor bill: no partial finishing cost.
  const billed = f.next();
  await f.seed("update production_jobs set finishing_type='anodizing' where id=$1", [s.jobA]);
  await f.seed("insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,sent_date,input_weight_kg,status) values($1,$2,$3,$4,'anodizing',current_date-1,450,'sent_to_vendor'),($5,$2,$3,$4,'anodizing',current_date-1,450,'sent_to_vendor')",
    [billed, i.company, s.orderA, s.jobA, f.next()]);
  await f.seed(`insert into expense_ledger(company_id,expense_number,expense_category,description,total_amount,tax_amount,approval_status,source_record_id,created_by,invoice_date,currency)
    values($1,'EXP-FS12-FIN','job_work','Anodizing half of JOB-FS12-A',11800,1800,'approved',$2,$3,current_date,'INR')`, [i.company, billed, i.accounts2]);
  a = await cost("job", { job_id: s.jobA });
  assert.notEqual(a.energy_cost, null);
  assert.equal(a.finishing_cost, null); assert.equal(a.finishing_basis, null); assert.equal(a.complete, false);
  assert.ok(a.missing.includes("1 finishing job(s) without vendor bill or finishing rate"), a.missing.join("; "));
});

// ---------------------------------------------------------------------------------------------------------------- FS-77 / FS-132
test("FS-77 conversion cost per tonne is measured once every job has press, energy and die cost", async () => {
  const s = await seedCosting(f);
  const before = await f.ap("fs_kpi", "values", yesterday(), i.owner);
  assert.equal(before.conversion_cost_per_tonne.status, "not_captured");
  assert.match(before.conversion_cost_per_tonne.note, /of \d+ completed job/);
  await f.seed("update dies set die_cost=60000, die_life_tons=30 where id=$1", [s.dieB]);
  const k = await f.ap("fs_kpi", "values", yesterday(), i.owner);
  const jobs = (await f.db.query("select count(*) n from production_jobs where company_id=$1 and status='completed' and (completed_at at time zone 'Asia/Kolkata')::date=$2", [i.company, istDay(-1)])).rows[0].n;
  if (Number(jobs) === 2) {
    assert.equal(k.conversion_cost_per_tonne.status, "measured");
    assert.equal(num(k.conversion_cost_per_tonne.value), 10611.11, "(5000 + 3157.89 + 1800 + 1333.33 + 842.11 + 600) / 1.2 t");
  }
  assert.equal(num(k.invoiced_value.value), num(k.invoiced_value.numerator) - num(k.invoiced_value.denominator));
  assert.equal("invoiced_value" in (await f.ap("fs_kpi", "values", yesterday(), i.salesManager)), false, "finance figures stay with finance roles");
});

test("FS-132 analytics and the dashboard read their overlapping figures from kpi_values", async () => {
  await seedCosting(f);
  const today = istDay(0), monthStart = `${today.slice(0, 8)}01`;
  const k = await f.ap("fs_kpi", "values", { from: monthStart, to: today }, i.owner);
  const a = (await f.asUser("select public.get_advanced_analytics_snapshot($1, 6) s", [today], i.owner))[0].s;
  const d = (await f.asUser("select public.get_dashboard_snapshot($1) s", [today], i.owner))[0].s;
  assert.equal(a.dataQuality.kpiSource, "private.kpi_values"); assert.equal(d.kpiSource, "private.kpi_values");
  assert.equal(num(a.kpis.netInvoicedMtd), num(k.invoiced_value.value));
  assert.equal(num(a.kpis.collectionsMtd), num(k.collections.value));
  assert.equal(num(a.kpis.dispatchWeightMtd), num(k.shipped_kg.value));
  assert.equal(num(d.monthlyOrderValue), num(k.order_intake.value));
  await assert.rejects(() => f.asUser("select private.fs77_analytics_base(current_date, 6)", [], i.owner), denied);
});

test("FS-77 analytics distinguishes rates with no eligible records from measured zero", async () => {
  const today = istDay(0), monthStart = `${today.slice(0, 8)}01`;
  const snapshot = async (actor = i.owner) =>
    (await f.asUser("select public.get_advanced_analytics_snapshot($1, 6) s", [today], actor))[0].s;
  const empty = await snapshot();
  assert.deepEqual(empty.dataQuality.rateStatus, { quoteWinRate: "not_captured", dispatchOnTime: "not_captured" });
  assert.equal(num(empty.kpis.quoteConversionRateMtd), 0, "previous snapshot consumers still receive numeric fields");
  assert.equal(num(empty.kpis.dispatchOnTimeRate), 0);

  const order = await f.order({ kg: 400 });
  await f.shipment({ order: order.order, line: order.line, kg: 401.25, expectedOffset: -3 });
  await f.quote({ status: "sent", daysAgo: 0 });
  const kpis = await f.ap("fs_kpi", "values", { from: monthStart, to: today }, i.owner);
  const result = await snapshot();
  assert.equal(kpis.quote_win_rate.status, "measured");
  assert.equal(kpis.on_time_dispatch.status, "measured");
  assert.deepEqual(result.dataQuality.rateStatus, { quoteWinRate: "measured", dispatchOnTime: "measured" });
  assert.equal(num(result.kpis.quoteConversionRateMtd), 0);
  assert.equal(num(result.kpis.dispatchOnTimeRate), 0);
  const sales = await snapshot(i.salesManager);
  assert.equal(sales.dataQuality.financeDetail, false);
  assert.deepEqual(sales.overdueInvoiceList, []);
  const salesKpis = await f.ap("fs_kpi", "values", { from: monthStart, to: today }, i.salesManager);
  assert.equal("invoiced_value" in salesKpis, false);
});

// ---------------------------------------------------------------------------------------------------------------- FS-38
test("FS-38 the morning brief and the cockpit use the dictionary's figures for yesterday", async () => {
  await seedCosting(f);
  await f.seed("delete from owner_daily_digests where company_id=$1", [i.company]);
  const c = await f.ap("fs_cockpit", "today", {}, i.owner);
  const k = await f.ap("fs_kpi", "values", yesterday(), i.owner);
  assert.equal(c.yesterday.definitions, "private.kpi_values");
  assert.equal(num(c.yesterday.production_kg), num(k.production_completed_kg.value));
  assert.equal(num(c.yesterday.recovery_percent ?? null), num(k.recovery.value ?? null));
  assert.equal(num(c.yesterday.dispatch_kg), num(k.shipped_kg.value));
  assert.equal(num(c.yesterday.invoiced), num(k.invoiced_value.value));
  assert.equal(num(c.yesterday.collections), num(k.collections.value));
  const firstLine = c.sent_message.split("\n")[0];
  assert.ok(firstLine.length <= 280, `the WhatsApp line fits the event summary (${firstLine.length})`);
  assert.match(firstLine, /^Yesterday .* t at /);
  assert.ok(c.message.includes("by the KPI dictionary"));
  assert.ok(c.conversion_cost.status, "the cockpit shows this month's conversion cost per tonne");
  // The brief event carries the same text, so the WhatsApp message says what the cockpit says.
  const ev = await one("select summary from domain_events where event_type='brief.ready' and company_id=$1 order by occurred_at desc limit 1", [i.company]);
  if (ev) assert.equal(ev.summary, c.sent_message.slice(0, 280));
});

// ---------------------------------------------------------------------------------------------------------------- FS-74
test("FS-74 budgets are entered by month with a reason, and every change is kept", async () => {
  const b = await mis("budget");
  assert.equal(b.months.length, 12); assert.ok(b.months[0].endsWith("-04-01"));
  const month = `${istDay(0).slice(0, 8)}01`;
  await mis("save_budget", { reason: "Annual plan approved", rows: [{ month, metric: "production_tonnes", target: 450 }, { month, metric: "recovery_percent", target: 86 }] });
  await mis("save_budget", { reason: "Revised after press 2 overhaul", rows: [{ month, metric: "production_tonnes", target: 420 }] });
  const after = await mis("budget", { fy_start: b.financial_year.starts_on });
  assert.equal(num(after.targets.find(t => t.metric === "production_tonnes" && t.month === month).target), 420);
  assert.deepEqual(after.changes.filter(c => c.metric === "production_tonnes").map(c => [num(c.previous_target), num(c.new_target)]), [[450, 420], [null, 450]]);
  await assert.rejects(() => mis("save_budget", { reason: "x", rows: [{ month, metric: "production_tonnes", target: 1 }] }), says("Reason"));
  await assert.rejects(() => mis("save_budget", { reason: "Bad recovery", rows: [{ month, metric: "recovery_percent", target: 120 }] }), says("between"));
  await assert.rejects(() => mis("budget", {}, i.salesManager), denied);
});

test("FS-74 the MIS pack: every figure from kpi_values, against budget and last year, kept as issued", async () => {
  const s = await seedCosting(f);
  const month = `${istDay(0).slice(0, 8)}01`;
  await mis("save_budget", { reason: "Annual plan approved", rows: [{ month, metric: "production_tonnes", target: 450 }, { month, metric: "sales_value", target: 5000000 }] });
  const g = await mis("generate", { month: istDay(0).slice(0, 7) });
  const p = await mis("pack", { id: g.id });
  const k = await f.ap("fs_kpi", "values", { from: month, to: istDay(0) }, i.owner);
  assert.equal(p.version, 1); assert.equal(p.source, "manual");
  for (const key of ["production_completed_kg", "recovery", "shipped_kg", "collections", "invoiced_value", "otif", "quote_win_rate"]) {
    assert.deepEqual(p.data.kpis[key]?.value ?? null, k[key]?.value ?? null, key);
  }
  assert.equal(num(p.data.budget.production_tonnes), 450);
  assert.equal(num(p.data.production.completed_t), Math.round(num(k.production_completed_kg.value)) / 1000);
  assert.ok(p.data.kpis_last_year, "last year's month is in the pack");
  assert.ok(p.data.cost.jobs >= 0 && "complete_cost" in p.data.cost);
  // Ageing at today equals the open balances on the invoices.
  const open = await one("select coalesce(sum(balance_due),0) b from invoices where company_id=$1 and deleted_at is null and status not in ('draft','cancelled') and balance_due > 0", [i.company]);
  assert.equal(num(p.data.receivables.total), num(open.b));
  assert.equal(num(p.data.receivables.total), ["current", "d1_30", "d31_60", "d61_90", "d90_plus"].reduce((t, b) => Math.round((t + num(p.data.receivables[b])) * 100) / 100, 0));
  // Owners and accounts are told; a second run is version 2; packs never change.
  assert.ok(await one("select 1 from notifications where entity_reference=$1", [`mis:${g.id}:owner`]));
  const g2 = await mis("generate", { month: istDay(0).slice(0, 7) });
  assert.equal((await mis("pack", { id: g2.id })).version, 2);
  assert.equal((await mis("packs")).rows[0].id, g2.id);
  await assert.rejects(() => f.raw("update mis_packs set source='scheduled' where id=$1", [g.id]), says("kept as it was issued"));
  await assert.rejects(() => mis("generate", { month: "2999-01" }), says("this month or an earlier"));
  await assert.rejects(() => mis("pack", { id: g.id }, i.foreign), says("not found"));
  void s;
});

test("FS-74 the scheduled pack is issued once, on the first working day only", async () => {
  const month = (await one("select to_char(date_trunc('month', private.business_today()) - interval '1 month', 'YYYY-MM-DD') m")).m;
  const first = await one("select private.fs74_generate($1, $2::date, 'scheduled', null) id", [i.company, month]);
  assert.ok(first.id);
  assert.equal((await one("select private.fs74_generate($1, $2::date, 'scheduled', null) id", [i.company, month])).id, null);
  const job = (await one("select private.fs74_monthly_job($1) r", [i.company])).r;
  const isFirstWorking = (await one(`select private.factory_is_working_day($1, private.business_today()) w,
    not exists (select 1 from generate_series(date_trunc('month', private.business_today())::date, private.business_today() - 1, interval '1 day') d where private.factory_is_working_day($1, d::date)) f`, [i.company]));
  if (isFirstWorking.w && isFirstWorking.f) assert.equal(job.proposals, 0, "already issued this month");
  else assert.equal(job.details.skipped, "not the first working day");
  assert.ok((await one("select 1 from private.ap_job_registry() where job_key='mis.monthly_pack' and schedule='morning'")));
});
