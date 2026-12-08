import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";
import { cIds as i, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

let fixture, browser;
const machine = nid(99510), spare = nid(99511);
test.before(async () => {
  fixture = await createFsBrowserFixture({ maintenance: true });
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
  await fixture?.close();
});
test.beforeEach(async () => {
  await fixture.start();
  await fixture.f.db.query(`insert into machines(id,company_id,machine_name,machine_code,machine_type,status)
    values($1,$2,'Browser fixture press','FS5-BROWSER-P','extrusion_press','active')`, [machine, i.company]);
  await fixture.f.db.query(`insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,average_rate)
    values($1,$2,'FS5-BROWSER-S','Seal','pcs',3,2.67)`, [spare, i.company]);
});
test.afterEach(async () => fixture.rollback());

for (const width of [375, 1280]) {
  test(`Maintenance records, rolls back and corrects a spare issue at ${width}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "Asia/Kolkata" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(fixture.base);
      await page.evaluate(actor => window.mount("maintenance", actor), i.owner);
      await page.getByRole("button", { name: "Log Breakdown", exact: true }).click();
      const form = page.locator("form");
      await form.getByLabel("Machine", { exact: true }).selectOption(machine);
      await form.getByLabel("Issue Description").fill("Seal leaks during press operation");
      await form.getByLabel("External Charges").fill("1.005");
      await form.getByLabel("Bill Number").fill("FS5-BROWSER");
      await form.getByLabel("Spare Part Used").selectOption(spare);
      await form.getByLabel("Quantity Used").fill("4");
      await form.getByRole("button", { name: "Log Breakdown", exact: true }).click();
      await expect(form.getByRole("alert")).toContainText(/insufficient spare part stock/i);
      assert.equal(Number((await fixture.f.one("select count(*) n from breakdown_logs where machine_ref_id=$1", [machine])).n), 0);

      await form.getByLabel("Quantity Used").fill("1.5");
      await expect(form.getByText(/Spare value at current rate .?4\.01/)).toBeVisible();
      await form.getByRole("button", { name: "Log Breakdown", exact: true }).click();
      const issue = page.getByText("Breakdown · Seal leaks during press operation", { exact: true });
      await expect(issue).toBeVisible();
      const saved = await fixture.f.one("select id,cost from breakdown_logs where machine_ref_id=$1", [machine]);
      assert.equal(Number(saved.cost), 1.01);
      await issue.click();
      await page.getByRole("button", { name: "Correct spare issue" }).click();
      await page.getByLabel("Correction reason").fill("This part was recorded against the wrong repair");
      await page.getByRole("button", { name: "Return to stock" }).click();
      await expect(page.getByRole("button", { name: "Return to stock" })).toHaveCount(0);
      assert.equal(Number((await fixture.f.one("select current_stock from maintenance_spare_parts where id=$1", [spare])).current_stock), 3);
      await page.getByRole("button", { name: "Spares in Maintenance" }).click();
      await page.getByRole("button", { name: "Check ledger" }).click();
      await expect(page.getByText(/Ledger 3 pcs.*Matches recorded stock/)).toBeVisible();
      await page.getByLabel(/Actual quantity counted/).fill("2.25");
      await page.getByLabel("Count evidence").fill("Independently counted the maintenance bin");
      await page.getByRole("button", { name: "Submit count" }).click();
      await expect(page.getByText("A second person must approve this count.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve count" })).toBeDisabled();
      await page.evaluate(actor => window.mount("maintenance", actor), i.admin);
      await page.getByRole("button", { name: "Spares in Maintenance" }).click();
      await page.getByRole("button", { name: "Check ledger" }).click();
      await page.getByLabel("Review note").fill("Reviewed actual spare quantity against the bin");
      await page.getByRole("button", { name: "Approve count" }).click();
      await expect(page.getByText("Count approved and stock reconciled.")).toBeVisible();
      await expect(page.getByText(/Ledger 2\.25 pcs.*Matches recorded stock/)).toBeVisible();
      await page.evaluate(([actor, id]) => window.mount("maintenance", actor, { id }), [i.owner, saved.id]);
      await expect(page.getByText("Breakdown Report", { exact: true })).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    } finally {
      await context.close();
      assert.deepEqual(errors, []);
    }
  });
}
