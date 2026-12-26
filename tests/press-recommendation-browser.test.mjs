import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { recommendPress } from "../lib/calculations/press-selection.ts";
import { toPressProfile } from "../lib/production/press-recommendation.ts";
import { createPhase4BrowserFixture, pressSpec } from "../scripts/lib/fs-phase4-browser-fixture.mjs";
import { ids, istAt } from "../scripts/lib/fs-planning-fixture.mjs";

const evidence = "docs/evidence/PRESS_RECOMMENDATION";
let fixture, browser;
test.before(async () => {
  fixture = await createPhase4BrowserFixture({ planning: true });
  browser = await chromium.launch({ headless: true });
  mkdirSync(evidence, { recursive: true });
});
test.after(async () => { await browser?.close(); await fixture?.close(); });
test.beforeEach(async () => { await fixture.start(); });
test.afterEach(async () => { await fixture.rollback(); });

const setup = work => fixture.run(() => work(fixture.f));
async function seed(f) {
  const big = await f.press({ name: "1450 T Press" }), small = await f.press({ name: "750 T Press" });
  await f.seed("update machines set billet_diameter_inch=6, press_capacity_ton=1450 where id=$1", [big]);
  await f.seed("update machines set billet_diameter_inch=5, press_capacity_ton=750 where id=$1", [small]);
  await f.seed(`update aluminium_profiles set billet_diameter_required_inch=6, section_weight_kg_per_m=0.683, circumscribing_circle_diameter_mm=27, nominal_wall_thickness_mm=10,
    section_perimeter_mm=null, profile_classification='solid', alloy='6063', notes=null, quench_method='Forced air' where id=$1`, [ids.profile2]);
  await f.seed("update dies set billet_diameter_required_inch=null where id=$1", [ids.die]);
  for (const press of [big, small]) await f.shifts(press, 1000);
  return { big, small };
}
async function open(screen, width, options) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "Asia/Kolkata" });
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error" && !msg.text().includes("favicon")) errors.push(msg.text()); });
  await page.goto(fixture.base, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.evaluate(([s, a, o]) => window.mount(s, a, o), [screen, ids.productionManager, options]);
  return { page, async finish(name) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no page-width overflow");
    await page.screenshot({ path: `${evidence}/${name}-${width}.png`, fullPage: true, animations: "disabled" });
    await context.close();
  } };
}

for (const width of [1280, 390]) {
  test(`the planner sees the recommended press and can choose the other one at ${width}px`, async () => {
    const { big, small, job, schedule } = await setup(async f => {
      const presses = await seed(f);
      const job = await f.job({ kg: 480, status: "ready", due: 4 });
      const machines = (await f.db.query("select * from machines where id=any($1) order by machine_name", [[presses.big, presses.small]])).rows;
      const profile = (await f.db.query("select * from aluminium_profiles where id=$1", [ids.profile2])).rows[0];
      const row = (await f.db.query("select * from production_jobs where id=$1", [job.job])).rows[0];
      return { ...presses, job, schedule: {
        presses: machines, slots: [], activeSlotJobIds: [],
        jobs: [{ ...row, order: { order_number: "SO-1" }, profile: { profile_code: profile.profile_code }, die: { die_number: "D-1" } }],
        recommendations: { [job.job]: recommendPress(toPressProfile(profile, null, row.length_per_piece_m), machines.map(pressSpec), 480) }
      } };
    });
    const view = await open("schedule", width, { title: "Production schedule", schedule });
    const picker = view.page.getByLabel("Extrusion press");
    await expect(picker).toHaveValue(small);
    await expect(view.page.getByRole("heading", { name: "Recommended press: 750 T Press" })).toBeVisible();
    await expect(view.page.getByRole("article", { name: "750 T Press settings" }).getByText("mm/s", { exact: false }).first()).toBeVisible();
    await view.page.getByRole("button", { name: "Choose 1450 T Press" }).click();
    await expect(picker).toHaveValue(big);
    await view.page.getByLabel("Start", { exact: true }).fill(`${istAt(1, "08:00").slice(0, 10)}T08:00`);
    await view.page.getByLabel("End", { exact: true }).fill(`${istAt(1, "08:00").slice(0, 10)}T10:00`);
    await view.page.getByLabel("Shift", { exact: true }).fill("A");
    await view.page.getByRole("button", { name: "Schedule Job" }).click();
    await expect(view.page.locator("[role=status],[role=alert]")).toContainText("Production job scheduled");
    const saved = await setup(async f => (await f.db.query("select machine_id from production_plan_slots where production_job_id=$1", [job.job])).rows);
    assert.deepEqual(saved, [{ machine_id: big }]);
    await view.finish("schedule");
  });

  test(`calculated settings fill a recipe draft that still needs approval at ${width}px`, async () => {
    const { small } = await setup(seed);
    const view = await open("recipes", width, { title: "Process recipes", manage: true, lists: { profiles: [{ id: ids.profile2, label: "OM-2045" }], presses: [{ id: small, label: "750 T Press" }] } });
    await view.page.getByLabel("Profile", { exact: true }).selectOption(ids.profile2);
    await view.page.getByLabel("Press", { exact: true }).selectOption(small);
    await view.page.getByRole("button", { name: "Use calculated settings" }).click();
    await expect(view.page.getByLabel("Ram speed (mm/s)")).not.toHaveValue("");
    await expect(view.page.getByLabel("Puller force (kN)")).toHaveValue("");
    await view.page.getByLabel("Puller force (kN)").fill("6");
    await view.page.getByLabel("Stretch (%)").fill("0.5");
    await view.page.getByRole("button", { name: "Save recipe draft" }).click();
    await expect(view.page.getByRole("heading", { name: "Revision 1 awaiting approval" })).toBeVisible();
    await view.finish("recipe");
  });

  test(`calculated settings for more cavities than the die has are refused at ${width}px`, async () => {
    const { small } = await setup(async f => { const presses = await seed(f); await f.seed("update aluminium_profiles set section_weight_kg_per_m=0.2 where id=$1", [ids.profile2]); return presses; });
    const view = await open("recipes", width, { title: "Process recipes", manage: true, lists: { profiles: [{ id: ids.profile2, label: "OM-2045" }], presses: [{ id: small, label: "750 T Press" }] } });
    await view.page.getByLabel("Profile", { exact: true }).selectOption(ids.profile2);
    await view.page.getByLabel("Press", { exact: true }).selectOption(small);
    await view.page.getByRole("button", { name: "Use calculated settings" }).click();
    await expect(view.page.locator("[role=status],[role=alert]")).toContainText("the die record shows 1");
    await expect(view.page.getByLabel("Ram speed (mm/s)")).toHaveValue("");
    await view.finish("recipe-cavities");
  });
}
