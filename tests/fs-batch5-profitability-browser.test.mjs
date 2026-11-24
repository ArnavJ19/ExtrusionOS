import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";
import { cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("The finance dashboard shows acknowledgement only after the audited result", { timeout: 180_000 }, async () => {
  const fixture = await createFsBrowserFixture({ profitability: true });
  let browser;
  try {
    await fixture.start();
    const alert = nid(99793);
    await fixture.f.db.query(`insert into profitability_alerts(id,company_id,alert_type,severity,entity_type,entity_name,description)
      values($1,$2,'negative_margin','warning','order','Synthetic profitability alert','Review this cost basis')`, [alert, ids.company]);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 375, height: 900 } });
    await page.goto(fixture.base);
    await page.evaluate(actor => window.mount("profitability", actor), ids.accounts);
    await expect(page.getByText("Synthetic profitability alert")).toBeVisible();
    const button = page.getByRole("button", { name: "Acknowledge", exact: true });
    await page.route("**/action", async route => {
      const response = await route.fetch();
      assert.equal((await response.json()).success, true);
      await route.abort();
    }, { times: 1 });
    await button.click();
    await expect(page.getByText("Could not confirm acknowledgement. Retry the same alert.")).toBeVisible();
    await expect(button).toBeEnabled();
    assert.equal((await fixture.f.one("select is_acknowledged from profitability_alerts where id=$1", [alert])).is_acknowledged, true);
    await button.click();
    await expect(button).toHaveCount(0);
    const audit = await fixture.f.one(`select count(*) n from audit_logs_enterprise
      where entity_id=$1 and actor_user_id=$2 and action_type='update_profitability_alerts'`, [alert, ids.accounts]);
    assert.equal(audit.n, 1);
  } finally {
    await browser?.close();
    await fixture.close();
  }
});
