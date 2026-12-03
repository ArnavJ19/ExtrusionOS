import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";
import { cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

let fixture, browser;
test.before(async () => {
  fixture = await createFsBrowserFixture({ energy: true });
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
  await fixture?.close();
});
test.beforeEach(() => fixture.start());
test.afterEach(() => fixture.rollback());

for (const width of [375, 1280]) {
  test(`Energy entry posts the previewed expense and confirms explicit rate edits at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "Asia/Kolkata" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(fixture.base);
      await page.evaluate(actor => window.mount("energy", actor), ids.productionManager);
      await page.getByRole("button", { name: "Log Reading" }).click();
      const dialog = page.getByRole("dialog", { name: "Log Energy Consumption" });
      await dialog.getByLabel("Machine", { exact: true }).fill("Press acceptance meter");
      await dialog.getByPlaceholder("Source name (Rooftop Solar, DG Set 2)").fill("Acceptance grid source");
      await dialog.getByLabel("Opening Reading").fill("0.2");
      await dialog.getByLabel("Closing Reading").fill("0.1");
      await dialog.getByLabel("Rate / unit").fill("2.01");
      await dialog.getByLabel("Production (kg)").fill("4");
      await dialog.getByRole("button", { name: "Save Reading" }).click();
      await expect(dialog.getByRole("alert")).toContainText("Closing reading cannot be less");
      assert.equal((await fixture.f.one("select count(*) n from energy_readings")).n, 0);
      await dialog.getByLabel("Closing Reading").fill("0.7");
      await expect(dialog.getByText(/Total Cost:/)).toContainText("1.01");
      const requests = [];
      if (width === 375) {
        await page.route("**/action", async route => {
          const {input}=route.request().postDataJSON();
          if (input.command !== "record_reading") return route.continue();
          requests.push(input.request);
          if (requests.length !== 1) return route.continue();
          const response = await route.fetch();
          assert.equal((await response.json()).success, true);
          await route.abort();
        });
      }
      await dialog.getByRole("button", { name: "Save Reading" }).click();
      if (width === 375) {
        await expect(dialog.getByRole("alert")).toBeVisible();
        await dialog.getByRole("button", { name: "Save Reading" }).click();
      }
      await expect(dialog).toHaveCount(0);
      if (width === 375) {
        assert.equal(requests.length, 2);
        assert.equal(requests[0], requests[1]);
      }
      const posted = await fixture.f.one("select id,total_cost,expense_ledger_id from energy_readings");
      assert.equal(Number(posted.total_cost), 1.01);
      assert.equal((await fixture.f.one("select count(*) n from energy_readings")).n, 1);
      const rate = page.getByRole("spinbutton", { name: "Reading rate for Press acceptance meter" });
      await rate.fill("2.03");
      assert.equal(Number((await fixture.f.one("select rate_per_unit from energy_readings where id=$1", [posted.id])).rate_per_unit), 2.01);
      await page.getByRole("button", { name: "Save reading rate for press acceptance meter" }).click();
      await expect(page.getByRole("button", { name: "Save reading rate for press acceptance meter" })).toHaveCount(0);
      assert.equal(Number((await fixture.f.one("select total_amount from expense_ledger where id=$1", [posted.expense_ledger_id])).total_amount), 1.02);
      await fixture.f.asUser("select public.apply_energy_command($1,'reading_rate',$2)", [
        nid(99780), { id: posted.id, expected_rate: 2.03, rate: 2.04 },
      ], ids.admin);
      await rate.fill("2.05");
      await page.getByRole("button", { name: "Save reading rate for press acceptance meter" }).click();
      await expect(page.getByRole("alert")).toContainText("rate changed since");
      assert.equal(Number((await fixture.f.one("select rate_per_unit from energy_readings where id=$1", [posted.id])).rate_per_unit), 2.04);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}
