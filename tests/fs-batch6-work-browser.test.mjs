import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { cIds as ids } from "../scripts/lib/autopilot-batch3-fixture.mjs";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";

test("Enterprise work confirms a committed task retry and publishes a real in-app notification", { timeout: 180_000 }, async t => {
  const fixture = await createFsBrowserFixture({ catalog: true });
  let browser;
  try {
    await fixture.start();
    browser = await chromium.launch({ headless: true });
    for (const width of [375, 1280]) await t.test(`${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 840 } });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("enterprise", actor), ids.owner);
        const title = `Synthetic floor follow-up ${width}`;
        const field = page.getByLabel("Task title", { exact: true });
        const create = page.getByRole("button", { name: "Create task", exact: true });
        await create.click();
        await expect(page.getByRole("status")).toHaveText("Enter a title.");
        await field.fill(title);
        let first;
        await page.route("**/action", async route => {
          first = await (await route.fetch()).json();
          await route.abort();
        }, { times: 1 });
        await create.click();
        await expect(page.getByRole("status")).toHaveText("Could not confirm the save. Retry the same details.");
        assert.equal(first?.success, true, first?.error);
        await create.click();
        await expect(page.getByRole("status")).toHaveText("Task created");
        await expect(page.getByText(title, { exact: true })).toHaveCount(1);
        assert.equal((await fixture.f.one("select count(*) n from tasks where title=$1 and created_by=$2", [title, ids.owner])).n, 1);
        assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and action_type='task_created'", [first.data.id])).n, 1);

        const message = `Synthetic production briefing ${width}`;
        await page.getByLabel("Notification title", { exact: true }).fill(message);
        await page.getByRole("button", { name: "Create notification", exact: true }).click();
        await expect(page.getByRole("status")).toHaveText("Notification published in the app");
        await expect(page.getByText(message, { exact: true })).toBeVisible();
        assert.deepEqual(await fixture.f.one("select company_id,created_by,recipient_user_id from notifications where title=$1", [message]),
          { company_id: ids.company, created_by: ids.owner, recipient_user_id: null });
      } finally { await page.close(); }
    });
  } finally {
    await browser?.close();
    await fixture.close();
  }
});
