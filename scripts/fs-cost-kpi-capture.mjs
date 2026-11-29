// Evidence for the cost, KPIs and management reporting workstream (FS-12/38/74/77/123/132/133): seeds a replayed local
// database with synthetic records (scripts/lib/fs-cost-kpi-seed.mjs), drives every screen in Chromium through the real
// server actions and SQL gateways, and writes screenshots to docs/evidence/FS_COST_KPI_REPORTING. No hosted database.
// Usage: node --no-warnings --experimental-strip-types scripts/fs-cost-kpi-capture.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createCostBrowserFixture } from "./lib/fs-cost-kpi-browser-fixture.mjs";
import { seedCosting, seedRuns } from "./lib/fs-cost-kpi-seed.mjs";
import { istDay } from "./lib/fs-batch4-fixture.mjs";

const OUT = "docs/evidence/FS_COST_KPI_REPORTING";
mkdirSync(OUT, { recursive: true });
const fx = await createCostBrowserFixture();
const { f, ids: i } = fx;
await fx.start();
const data = await fx.run(async () => {
  const s = await seedCosting(f);
  const profile = await f.profile({ code: "OM-4012", name: "Casement outer frame" });
  await seedRuns(f, { profile, startDaysAgo: 75 });
  // A reading that names no press, so the energy screen shows what is not allocated.
  await f.seed("insert into energy_readings(company_id,machine_id,reading_date,energy_type,consumption,unit,total_cost) values($1,'Compressor 2',$2,'electricity',120,'kWh',960)", [i.company, istDay(-1)]);
  const fy = (await f.db.query("select (private.business_financial_year() ->> 'starts_on') s")).rows[0].s;
  const month = `${istDay(0).slice(0, 8)}01`;
  const months = [...Array(12).keys()].map(n => { const d = new Date(`${fy}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); });
  await f.call("fs_mis", "save_budget", { reason: "Annual plan approved by the owner", rows: months.flatMap(m => [
    { month: m, metric: "production_tonnes", target: 450 }, { month: m, metric: "recovery_percent", target: 86 }, { month: m, metric: "conversion_cost_per_tonne", target: 9500 },
    { month: m, metric: "sales_value", target: 13000000 }, { month: m, metric: "collections", target: 12000000 }]).slice(0, 60) }, i.owner);
  await f.call("fs_mis", "save_budget", { reason: "Press 2 overhaul in the month", rows: [{ month, metric: "production_tonnes", target: 420 }] }, i.owner);
  return { ...s, profile, month };
});
const shots = [], errors = [], checks = [];
const browser = await chromium.launch();
async function page(width, height = 900, user = i.owner) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: width < 600 });
  const p = await context.newPage();
  p.on("pageerror", e => errors.push(`${p.url()}: ${e.message}`));
  p.on("console", m => { if (m.type() === "error") errors.push(`${p.url()}: ${m.text()}`); });
  p.user = user; return p;
}
const url = (screen, o = {}, user = i.owner) => `${fx.base}/?${new URLSearchParams({ screen, user, ...o })}`;
async function open(p, screen, ready, o = {}) { await p.goto(url(screen, o, p.user)); await p.getByText(ready, { exact: false }).first().waitFor({ timeout: 60000 }); await p.waitForTimeout(400); }
async function shot(p, name, fullPage = true) { const path = `${OUT}/${name}.png`; await p.screenshot({ path, fullPage }); shots.push(path); }
const check = (ok, what) => { checks.push(`${ok ? "ok" : "FAIL"} - ${what}`); if (!ok) errors.push(`check failed: ${what}`); };
async function noHorizontalScroll(p, name) { const wide = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); check(wide <= 1, `${name}: no sideways scroll at phone width (${wide}px)`); }
const text = p => p.evaluate(() => document.body.innerText);

// 1. Costing overview: what is costed, cost per kg, margin, conversion cost and what stops the rest being costed.
let p = await page(1280); await open(p, "overview", "What stops a job being costed"); await shot(p, "01-costing-overview-1280");
check((await text(p)).includes("die cost or rated life missing"), "the incomplete job's missing die cost is listed");
check((await text(p)).includes("Not captured"), "conversion cost per tonne says not captured while a job lacks die cost");

// 2. Job cost database: search, filter, sort, row to detail.
p = await page(1280); await open(p, "jobs", "Job cost database"); await p.getByLabel("Search").fill("FS12"); await p.getByText("JOB-FS12-B").waitFor(); await shot(p, "02-job-cost-database");
await p.getByLabel("Show").selectOption("incomplete"); await p.waitForTimeout(600); check(!(await text(p)).includes("JOB-FS12-A"), "the incomplete filter leaves out the fully costed job");
await shot(p, "02b-job-cost-database-incomplete", false);

// 3. Job A: every cost line with its basis, against the quotation line; energy share.
p = await page(1280); await open(p, "job", "Cost lines", { id: data.jobA }); await shot(p, "03-job-cost-detail-complete");
const a = await text(p);
check(a.includes("2,56,697.89"), "job A total is INR 2,56,697.89 as worked out by hand");
check(a.includes("billet lot cost + standard billet rate") && a.includes("press hours x press rate"), "each line says its basis");
check(a.includes("33,302.11"), "job A margin is INR 33,302.11");
p = await page(1280); await open(p, "job", "Cost lines", { id: data.jobB }); await shot(p, "03b-job-cost-detail-incomplete");
check((await text(p)).includes("Missing: die cost or rated life missing"), "job B names what is missing");
p = await page(390, 844); await open(p, "job", "Cost lines", { id: data.jobA }); await shot(p, "03c-job-cost-detail-390"); await noHorizontalScroll(p, "job cost detail");

// 4. Profit by order, profile and die; a loss after a lower invoice.
p = await page(1280); await open(p, "profit", "Actual profit"); await p.getByText("SO-FS12-A").waitFor(); await shot(p, "04-profit-by-order");
await p.getByRole("tab", { name: "Die" }).click(); await p.getByText("D-FS12-A").waitFor(); await shot(p, "04b-profit-by-die", false);

// 5. Estimate against actual, and the recovery standard after ten runs: applied by the owner.
p = await page(1280); await open(p, "variance", "Standard recovery to review"); await p.getByText("OM-4012").first().waitFor(); await shot(p, "05-estimate-vs-actual-and-suggestion");
await p.getByRole("button", { name: /Set standard to 85.9%/ }).click(); await p.getByText("standard recovery set to 85.9%").waitFor(); await shot(p, "05b-recovery-standard-applied", false);
const std = (await f.db.query("select recovery_target_percent p from aluminium_profiles where id=$1", [data.profile])).rows[0].p;
check(Number(std) === 85.9, `the profile's standard recovery is now ${std}%`);
p = await page(1280, 900, i.accounts); await open(p, "variance", "Estimate against actual", { decide: "0" }); check((await text(p)).includes("No profile has ten new measured runs"), "after the decision no suggestion remains");

// 6. Rates: set a press-hour rate for a press without one.
p = await page(1280); await open(p, "rates", "Rates in force today"); await shot(p, "06-costing-rates");

// 7. FS-123 energy: production kg from jobs against the entered value; the cost shared by press time; an unmatched reading.
p = await page(1280); await open(p, "energy", "Energy into job cost"); await p.getByText("JOB-FS12-A").first().waitFor(); await shot(p, "07-energy-into-job-cost");
const e = await text(p);
check(e.includes("1,200.000 kg") && e.includes("1,000.000 kg"), "the reading shows 1,200 kg from jobs beside the 1,000 kg entered");
check(e.includes("Compressor 2"), "the reading naming no press is reported, not allocated");
p = await page(390, 844); await open(p, "energy", "Energy into job cost"); await shot(p, "07b-energy-390"); await noHorizontalScroll(p, "energy");

// 8. Fix the record (die B's cost): the job is costed and conversion cost per tonne becomes measured everywhere.
await fx.run(() => f.seed("update dies set die_cost=60000, die_life_tons=30 where id=$1", [data.dieB]));
await fx.run(() => f.seed("delete from owner_daily_digests where company_id=$1", [i.company]));
p = await page(1280); await open(p, "kpis", "One definition per number"); await p.getByLabel("From", { exact: true }).fill(istDay(-1)); await p.getByLabel("To", { exact: true }).fill(istDay(-1)); await p.getByText("INR/t").first().waitFor(); await shot(p, "08-kpi-dictionary-conversion-cost");
p = await page(1280); await open(p, "overview", "Actual cost this period"); await shot(p, "08b-costing-overview-after-fix", false);

// 9. FS-38 owner cockpit: yesterday from the dictionary, the conversion-cost tile, the brief text.
p = await page(1280); await open(p, "cockpit", "Yesterday"); await shot(p, "09-owner-cockpit-1280");
const c = await text(p);
check(c.toLowerCase().includes("conversion cost, month"), "the cockpit shows this month's conversion cost per tonne");
p = await page(390, 844); await open(p, "cockpit", "Yesterday"); await shot(p, "09b-owner-cockpit-390"); await noHorizontalScroll(p, "cockpit");
const cockpit = await fx.run(() => f.call("fs_cockpit", "today", {}, i.owner));
const kpi = await fx.run(() => f.call("fs_kpi", "values", { from: istDay(-1), to: istDay(-1) }, i.owner));
check(Number(cockpit.yesterday.production_kg) === Number(kpi.production_completed_kg.value), `brief production ${cockpit.yesterday.production_kg} kg = KPI ${kpi.production_completed_kg.value} kg`);
check(Number(cockpit.yesterday.invoiced) === Number(kpi.invoiced_value.value), "brief invoicing = KPI net invoicing");
check(cockpit.sent_message.split("\n")[0].length <= 280, "the WhatsApp line fits the template");
writeFileSync(`${OUT}/09c-morning-brief.txt`, cockpit.sent_message);

// 10. FS-74 budget, MIS pack generation, the pack and its PDF.
p = await page(1280); await open(p, "budget", "Change history"); await shot(p, "10-budget-1280");
check((await text(p)).includes("Press 2 overhaul in the month"), "the budget change keeps its reason");
p = await page(1280); await open(p, "mis", "Monthly MIS packs"); await p.getByLabel("Month").fill(istDay(0).slice(0, 7));
await p.getByRole("button", { name: "Generate now" }).click(); await p.getByText("generated.").waitFor(); await shot(p, "10b-mis-packs");
const packId = (await fx.run(() => f.db.query("select id from mis_packs where company_id=$1 order by generated_at desc limit 1", [i.company]))).rows[0].id;
p = await page(1280); await open(p, "pack", "Download PDF", { id: packId }); await shot(p, "10c-mis-pack-view");
check((await text(p)).includes("Not measurable yet"), "OEE availability is stated as not measurable, not zero");
p = await page(390, 844); await open(p, "pack", "Download PDF", { id: packId }); await shot(p, "10d-mis-pack-390"); await noHorizontalScroll(p, "MIS pack");
const pdf = await (await fetch(`${fx.base}/api/pdf/mis/${packId}?user=${i.owner}`)).arrayBuffer();
writeFileSync(`${OUT}/10e-mis-pack.pdf`, Buffer.from(pdf)); check(Buffer.from(pdf).subarray(0, 5).toString() === "%PDF-", `the MIS PDF is built (${pdf.byteLength} bytes)`);

const mtd = await fx.run(() => f.db.query("select job_number, (completed_at at time zone 'Asia/Kolkata')::date d from production_jobs where company_id=$1 and status='completed' and completed_at >= date_trunc('month', now())", [i.company]));
checks.push(`info - jobs completed this month: ${mtd.rows.map(r => r.job_number).join(", ")}`);
// 11. Roles: a sales manager is refused the cost gateway.
const refused = await fx.run(async () => { try { await f.call("fs_costing", "overview", {}, i.salesManager); return false; } catch (e) { return e.code === "42501"; } });
check(refused, "a sales manager cannot read job costs");

await browser.close();
await fx.close();
writeFileSync(`${OUT}/checks.txt`, [...checks, "", `errors: ${errors.length}`, ...errors].join("\n"));
console.log(JSON.stringify({ shots: shots.length, checks, errors }, null, 2));
process.exit(errors.length ? 1 : 0);
