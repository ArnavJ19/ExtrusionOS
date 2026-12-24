import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i, istDay } from "../scripts/lib/fs-batch4-fixture.mjs";
import { KPI_DICTIONARY, canReadKpi } from "../lib/kpi/dictionary.ts";
import { seedCosting } from "../scripts/lib/fs-cost-kpi-seed.mjs";

// Phase 18 (migration 20261216400000): one canonical KPI dictionary. Each KPI is computed once; every screen, report
// and export that shows it reads that computation, and advanced figures need measured coverage.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const today = () => istDay(0);
const period = () => ({ from: today(), to: today() });
const kpi = async (actor = i.owner, p = period()) => (await f.ap("kpi_command", "values", p, actor)).items;
const num = (v) => (v === null || v === undefined ? null : Number(v));
const denied = (e) => /42501|role has no KPI|staff account|permission/i.test(e.message);

async function asUser(actor, sql, params = []) {
  await f.db.exec("savepoint p18_user; set local role authenticated;");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    return (await f.db.query(sql, params)).rows;
  } finally { await f.db.exec("rollback to savepoint p18_user;"); }
}

/** A closed run segment on the press for the job, today in IST, `hours` long at `rate` kg per hour. */
async function segment(job, press, { start = "08:00", hours = 4, rate = 250 } = {}) {
  await f.seed(`insert into press_run_segments(company_id,production_job_id,machine_id,standard_kg_per_hour,starts_at,ends_at)
    values($1,$2,$3,$4,(private.business_today() + $5::time) at time zone 'Asia/Kolkata',(private.business_today() + $5::time + make_interval(hours => $6::int)) at time zone 'Asia/Kolkata')`,
  [i.company, job, press, rate, start, hours]);
  await f.seed("update production_jobs set machine_id=$2 where id=$1", [job, press]);
}

test("P18 §53: the dictionary each role may read, and no figure on the fixture fails to compute", async () => {
  const owner = await f.ap("kpi_command", "dictionary", {}, i.owner);
  assert.equal(owner.entries.length, KPI_DICTIONARY.length);
  assert.equal(owner.finance, true);
  const sales = await f.ap("kpi_command", "dictionary", {}, i.salesManager);
  assert.deepEqual(sales.departments, ["sales", "logistics"]);
  assert.deepEqual(sales.entries.map((e) => e.key).sort(), KPI_DICTIONARY.filter((e) => ["sales", "logistics"].includes(e.department)).map((e) => e.key).sort());
  await assert.rejects(() => f.ap("kpi_command", "dictionary", {}, i.production), denied);
  await assert.rejects(() => f.ap("kpi_command", "values", { from: "2025-01-01", to: today() }, i.owner), /up to 366 days/);
  await assert.rejects(() => f.ap("kpi_command", "values", { from: "15-12-2026" }, i.owner), /YYYY-MM-DD/);

  const items = await kpi();
  const computed = KPI_DICTIONARY.filter((e) => ["kpi_values", "p18"].includes(e.engine));
  assert.deepEqual(Object.keys(items).sort(), computed.map((e) => e.key).sort());
  for (const e of computed) {
    const item = items[e.key];
    assert.notEqual(item.status, "unavailable", `${e.key}: ${item.note}`);
    assert.equal(item.version, e.version, e.key);
    assert.equal(item.unit, e.unit, e.key);
    if (item.status !== "measured") assert.equal(item.value, null, `${e.key}: no number without a measurement`);
  }
  assert.equal(items.working_capital.status, "not_measurable");

  // Money is restricted, other departments are absent, for a sales manager.
  const sm = await kpi(i.salesManager);
  for (const e of KPI_DICTIONARY.filter((x) => ["kpi_values", "p18"].includes(x.engine))) {
    if (!["sales", "logistics"].includes(e.department)) assert.equal(e.key in sm, false, e.key);
    else if (e.financial) { assert.equal(sm[e.key].status, "restricted", e.key); assert.equal(sm[e.key].value, null); }
    else assert.equal(canReadKpi("sales_manager", e), true);
  }
  // Another company reads only its own records.
  const foreign = await kpi(i.foreign);
  assert.equal(num(foreign.production_completed_kg.value), 0);
});

test("P18 §53: OEE is measured from press run segments and the shift calendar, and is not reliable below 95 % coverage", async () => {
  const press = await f.press({ name: "Press P18" });
  await f.shifts(press, 1000); // two eight-hour shifts every weekday: 16 planned hours today
  const job = await f.job({ kg: 800, input: 900 });
  await segment(job, press, { hours: 4, rate: 250 }); // 4 h run of a 1,000 kg standard

  let k = await kpi();
  assert.equal(k.oee_availability.status, "measured");
  assert.equal(num(k.oee_availability.value), 25, "4 run hours of 16 planned");
  assert.equal(num(k.oee_performance.value), 80, "800 kg against a 1,000 kg standard");
  assert.equal(num(k.oee_quality.value), 100);
  assert.equal(num(k.oee.value), 20, "25 % × 80 % × 100 %");
  assert.equal(num(k.kg_per_press_hour.value), 200);
  assert.equal(num(k.oee.coverage), 100);
  // The same OEE through fs_kpi (command center, analytics, MIS pack) and the dictionary.
  const fs = await f.ap("fs_kpi", "values", period(), i.owner);
  for (const key of ["oee", "oee_availability", "oee_performance", "oee_quality"]) assert.equal(num(fs[key].value), num(k[key].value), key);

  // A second completed job with no run segment drops coverage to 800 / 900 kg: not reliable, no number.
  await f.job({ kg: 100, input: 110 });
  k = await kpi();
  assert.equal(num(k.oee_availability.coverage), 88.9);
  for (const key of ["oee", "oee_availability", "oee_performance", "kg_per_press_hour"]) {
    assert.equal(k[key].status, "insufficient_coverage", key);
    assert.equal(k[key].value, null, key);
  }
  assert.match(k.oee_availability.note, /88\.9 % of its population; at least 95 % is needed/);

  // A press that ran without a shift calendar leaves availability not captured.
  const bare = await f.press({ name: "Press without calendar" });
  const job3 = await f.job({ kg: 2000, input: 2100 });
  await segment(job3, bare, { start: "14:00", hours: 2 });
  k = await kpi();
  assert.equal(k.oee_availability.status, "not_captured");
  assert.match(k.oee_availability.note, /without a shift calendar/);
});

test("P18 §53 review: recorded stops and breakdowns are not run time, and performance needs a standard rate", async () => {
  const press = await f.press({ name: "Press P18 stops" });
  await f.shifts(press, 1000); // 16 planned hours today
  const job = await f.job({ kg: 600, input: 700 });
  await segment(job, press, { start: "08:00", hours: 4, rate: 200 });
  // A one-hour die change and an overlapping half-hour breakdown inside the run: 1 h 15 min down, not double counted.
  await f.seed(`insert into press_stops(id,company_id,machine_id,production_job_id,reason,starts_at,ends_at,opened_by)
    values($5,$1,$2,$3,'die_change',(private.business_today() + time '09:00') at time zone 'Asia/Kolkata',(private.business_today() + time '10:00') at time zone 'Asia/Kolkata',$4)`, [i.company, press, job, i.production, f.next()]);
  await f.seed(`insert into breakdown_logs(company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,end_time,issue_description,status)
    values($1,$3,$2,'extrusion_press',private.business_today(),(private.business_today() + time '09:45') at time zone 'Asia/Kolkata',(private.business_today() + time '10:15') at time zone 'Asia/Kolkata','Puller jam','resolved')`, [i.company, press, String(press)]);
  let k = await kpi();
  assert.equal(num(k.oee_availability.numerator), 2.75, "4 h run less 1 h 15 min of stops");
  assert.equal(num(k.oee_availability.value), 17.19, "2.75 of 16 planned hours");
  assert.equal(num(k.oee_performance.value), 109.09, "600 kg against 2.75 h × 200 kg/h = 550 kg");
  assert.equal(num(k.kg_per_press_hour.value), 218.18);

  // A completed job whose segment has no standard rate keeps availability measured but leaves performance unreliable.
  const unrated = await f.job({ kg: 800, input: 900 });
  await f.seed(`insert into press_run_segments(company_id,production_job_id,machine_id,starts_at,ends_at)
    values($1,$2,$3,(private.business_today() + time '13:00') at time zone 'Asia/Kolkata',(private.business_today() + time '15:00') at time zone 'Asia/Kolkata')`, [i.company, unrated, press]);
  await f.seed("update production_jobs set machine_id=$2 where id=$1", [unrated, press]);
  k = await kpi();
  assert.equal(k.oee_availability.status, "measured", "every completed kg has run segments");
  assert.equal(k.oee_performance.status, "insufficient_coverage");
  assert.equal(num(k.oee_performance.coverage), 42.9, "600 of 1,400 kg is rated");
  assert.equal(k.oee.status, "insufficient_coverage");
});

test("P18 §53 review: jobs costed at standard or estimated rates are not counted as actual margin", async () => {
  await seedCosting(f);
  const day = { from: istDay(-1), to: istDay(-1) };
  const k = (await f.ap("kpi_command", "values", day, i.owner)).items;
  const p11 = (await f.db.query("select sum(evidenced_jobs)::int ev, sum(estimated_jobs)::int est from private.p11_profit($1,'order',$2,$3)", [i.company, day.from, day.to])).rows[0];
  assert.ok(p11.est > 0, "the seeded costing uses a standard billet rate");
  assert.ok(num(k.contribution_margin.estimated_jobs) >= p11.est, "estimated jobs are reported, not hidden");
  for (const key of ["contribution_margin", "order_profitability", "contribution_per_kg"]) {
    assert.notEqual(k[key].status, "measured", `${key}: an estimate is not an actual margin`);
    assert.equal(k[key].value, null);
  }
  assert.ok(num(k.contribution_margin.coverage) < 100, "coverage counts only actual-cost jobs");
});

test("P18 §53: the KPI workspace, fs_kpi and the dictionary agree on every shared figure", async () => {
  const o1 = await f.order({ kg: 800 }), o2 = await f.order({ kg: 400 }), o3 = await f.order({ kg: 300 });
  await f.shipment({ order: o1.order, line: o1.line, kg: 812.5, expectedOffset: 2 });
  await f.shipment({ order: o2.order, line: o2.line, kg: 401.25, expectedOffset: -3 });
  const returned = await f.shipment({ order: o3.order, line: o3.line, kg: 300, expectedOffset: 1 });
  await f.seed("update dispatches set delivery_status='returned' where id=$1", [returned.dispatch]);
  await f.job({ kg: 1000, input: 1200, rejected: 50 });

  const k = await kpi();
  assert.equal(num(k.shipped_kg.value), 1213.75, "returned shipments are not shipped kg");
  assert.equal(num(k.on_time_dispatch.denominator), 2);
  const fs = await f.ap("fs_kpi", "values", period(), i.owner);
  const [{ v: ws }] = await asUser(i.owner, "select public.get_kpi_workspace($1::date,$1::date) v", [today()]);
  const pairs = { shipped_kg: "shipped_kg", dispatch_on_time: "on_time_dispatch", completed_kg: "production_completed_kg", planned_kg: "production_planned_kg",
    order_value: "order_intake", quote_conversion: "quote_win_rate", collections_net: "collections", invoiced_net: "invoiced_value",
    receivables: "receivables_outstanding", overdue_receivables: "receivables_overdue", quality_rework: "rework_decisions", out_of_stock: "stockouts" };
  for (const [id, key] of Object.entries(pairs)) {
    const metric = ws.metrics[id];
    if (!metric || metric.missing > 0) continue; // the workspace marks incomplete figures and does not show them
    const expected = k[key].status === "measured" ? num(k[key].value) : null;
    assert.equal(num(metric.value), expected, `${id} (workspace) = ${key} (dictionary)`);
    if (key in fs) assert.equal(num(fs[key].value), expected, `${key} (fs_kpi) = dictionary`);
  }
  assert.equal(num(ws.metrics.shipped_kg.value), 1213.75);
});

test("P18 §53: department KPIs count from their source records", async () => {
  const before = await kpi();
  // A job planned and completed today is on schedule; a job with a rejected first decision is not first-pass.
  const ok = await f.job({ kg: 500, input: 550 });
  await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,inspection_date,quantity_checked_kg,status) values($1,$2,$3,$4,private.business_today(),100,'approved')",
    [f.next(), i.company, ok, i.profile2]);
  await f.job({ kg: 400, input: 450, rejected: 40 });
  let k = await kpi();
  assert.equal(num(k.schedule_adherence.numerator) - num(before.schedule_adherence.numerator ?? 0), 2);
  assert.equal(num(k.first_pass_yield.numerator), 1);
  assert.equal(num(k.first_pass_yield.denominator), 2);
  assert.equal(num(k.first_pass_yield.coverage), 100);
  assert.equal(k.first_pass_yield.status, "measured");
  assert.equal(num(k.rejection_rate.value), 28.57, "40 of 140 checked kg");
  assert.equal(num(k.traceability_completeness.denominator), 2);

  // A repaired breakdown: two hours down.
  const press = await f.press({ name: "Press P18 breakdown" });
  await f.seed(`insert into breakdown_logs(company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,end_time,issue_description,status)
    values($1,$3,$2,'extrusion_press',private.business_today(),(private.business_today() + time '09:00') at time zone 'Asia/Kolkata',(private.business_today() + time '11:00') at time zone 'Asia/Kolkata','Container liner crack','resolved')`,
  [i.company, press, String(press)]);
  k = await kpi();
  assert.equal(num(k.breakdown_count.value) - num(before.breakdown_count.value), 1);
  assert.equal(num(k.mttr_hours.value), 2);
  assert.equal(num(k.breakdown_downtime_hours.value) - num(before.breakdown_downtime_hours.value), 2);
  assert.equal(k.maintenance_cost.status, "measured");

  // Contribution needs evidenced job costing; without it the figure is not reliable.
  assert.notEqual(k.contribution_margin.status, "measured");
  assert.equal(k.contribution_margin.value, null);
});
