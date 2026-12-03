import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { cIds as ids } from "../scripts/lib/autopilot-batch3-fixture.mjs";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";

test("Quotation, WhatsApp and saved report forms recover committed records after a lost response", { timeout: 180_000 }, async t => {
  const fixture = await createFsBrowserFixture({ communications: true });
  let browser;
  try {
    await fixture.start();
    await fixture.f.db.query(`insert into feature_flags(company_id,module_name,is_enabled)
      values($1,'ai_assistant',true),($1,'report_builder',true) on conflict (company_id,module_name) do update set is_enabled=true`, [ids.company]);
    browser = await chromium.launch({ headless: true });

    await t.test("quotation assistant reopens the persisted draft and refreshes a stale decision", async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { "x-fixture-actor": ids.sales } });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("quotation-assistant", actor), ids.sales);
        const text = "Need 500 kg of sliding track for a synthetic clearance quotation";
        await page.getByPlaceholder(/Need 500 kg/).fill(text);
        const analyze = page.getByRole("button", { name: "Analyze and Save Suggestion" });
        let first;
        await page.route("**/api/ai/quotation-assistant", async route => {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          first = await response.json();
          assert.equal(first.suggestion.status, "draft");
          await route.abort();
        }, { times: 1 });
        await analyze.click();
        await expect(page.getByText("Could not confirm the analysis. Try again with the same request.")).toBeVisible();
        const recoveredResponse = page.waitForResponse(response => response.url().endsWith("/api/ai/quotation-assistant"));
        await analyze.click();
        const recovered = await (await recoveredResponse).json();
        assert.equal(recovered.suggestion.id, first.suggestion.id);
        assert.equal(recovered.interaction.id, first.interaction.id);
        await expect(page.getByText("Suggestion Confidence")).toBeVisible();
        await expect(page.getByRole("button", { name: "Mark Rejected" })).toBeEnabled();
        await fixture.f.asUser("select public.mark_quotation_suggestion($1,'draft','rejected')", [first.suggestion.id], ids.owner);
        const accept = page.getByRole("button", { name: "Mark Accepted" });
        await accept.click();
        await expect(page.getByText("The suggestion status changed. Review the saved status before trying again.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Mark Rejected" })).toBeDisabled();
        await page.route("**/action", async route => {
          const response = await route.fetch();
          assert.equal((await response.json()).status, "accepted");
          await route.abort();
        }, { times: 1 });
        await accept.click();
        await expect(page.getByText("Could not confirm the suggestion status. Try the same choice again.")).toBeVisible();
        await accept.click();
        await expect(accept).toBeDisabled();
        const row = await fixture.f.one("select status from quote_suggestions where id=$1", [first.suggestion.id]);
        assert.equal(row.status, "accepted");
        assert.equal((await fixture.f.one("select count(*) n from quote_suggestions where source_text=$1", [text])).n, 1);
        assert.equal((await fixture.f.one("select count(*) n from ai_interactions where input_text=$1", [text])).n, 1);
        assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2 and action_type='update_quote_suggestions'", [first.suggestion.id, ids.sales])).n, 1);
      } finally {
        await page.close();
      }
    });

    await t.test("WhatsApp registry saves a paused trigger and logs manual activity at phone width", async () => {
      const page = await browser.newPage({ viewport: { width: 375, height: 900 } });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("whatsapp", actor), ids.owner);
        await page.getByLabel("Template name").fill("Dispatch Browser");
        await page.getByLabel("Body", { exact: true }).fill("Dispatch reference ready");
        await page.getByRole("button", { name: "Create Template" }).click();
        await expect(page.getByText("Dispatch Browser", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Campaign Registry" }).click();
        await page.getByLabel("Campaign name").fill("Paused dispatch follow-up");
        await page.getByLabel("Template", { exact: true }).selectOption({ label: "Dispatch Browser" });
        await page.getByRole("button", { name: "Save Paused Trigger" }).click();
        await expect(page.getByText("Paused dispatch follow-up", { exact: true })).toBeVisible();
        await expect(page.getByText(/paused registry/i)).toBeVisible();
        assert.equal((await fixture.f.one("select is_active from message_campaigns where campaign_name='Paused dispatch follow-up'")).is_active, false);

        await page.evaluate(actor => window.mount("whatsapp", actor), ids.sales);
        await expect(page.getByText("Dispatch Browser", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Create Template" })).toHaveCount(0);
        await page.getByRole("button", { name: "Outbound Logs" }).click();
        const phone = page.getByLabel("Recipient phone");
        await phone.fill("invalid phone");
        const message = "Operator logged a synthetic dispatch message";
        await page.getByLabel("Message body").fill(message);
        const save = page.getByRole("button", { name: "Log Outbound Message" });
        await save.click();
        await expect(page.getByText("Enter a valid recipient phone number")).toBeVisible();
        await phone.fill("+91 99999 00001");
        await page.getByLabel("Related entity type").selectOption("order");
        await page.getByLabel("Related entity UUID").fill(ids.order);
        await page.route("**/action", async route => {
          const response = await route.fetch();
          assert.equal((await response.json()).success, true);
          await route.abort();
        }, { times: 1 });
        await save.click();
        await expect(page.getByText("Could not confirm the save. Try again with the same details.")).toBeVisible();
        await save.click();
        await expect(page.getByText("+91 99999 00001", { exact: true })).toBeVisible();
        const persisted = await fixture.f.one("select id,status,created_by,related_entity_id,provider_message_id from outbound_messages where message_body=$1", [message]);
        assert.equal(persisted.status, "manually_logged");
        assert.equal(persisted.created_by, ids.sales);
        assert.equal(persisted.related_entity_id, ids.order);
        assert.equal(persisted.provider_message_id, null);
        assert.equal((await fixture.f.one("select count(*) n from outbound_messages where message_body=$1", [message])).n, 1);
        assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2", [persisted.id, ids.sales])).n, 1);
      } finally {
        await page.close();
      }
    });

    await t.test("Report Builder refuses an invalid date range and recovers one private definition", async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("report-builder", actor), ids.salesManager);
        const reportName = "Private synthetic quotation review";
        await page.getByLabel("Report name").fill(reportName);
        await page.getByLabel("Date from").fill("2026-10-01");
        await page.getByLabel("Date to").fill("2026-09-30");
        const save = page.getByRole("button", { name: "Save report" });
        await save.click();
        await expect(page.getByRole("status")).toHaveText("Report end date must follow the start date.");
        await page.getByLabel("Date from").fill("2026-09-01");
        let first;
        await page.route("**/action", async route => {
          const response = await route.fetch();
          first = await response.json();
          assert.equal(first.success, true);
          await route.abort();
        }, { times: 1 });
        await save.click();
        await expect(page.getByRole("status")).toHaveText("Could not confirm the saved report. Retry the same details.");
        await save.click();
        await expect(page.getByRole("status")).toHaveText("Report saved");
        await expect(page.getByText(reportName, { exact: true })).toBeVisible();
        const row = await fixture.f.one("select id,visibility,created_by,config_json from saved_reports where report_name=$1", [reportName]);
        assert.equal(row.id, first.data.id);
        assert.equal(row.visibility, "private");
        assert.equal(row.created_by, ids.salesManager);
        assert.deepEqual(row.config_json.date_range, { from: "2026-09-01", to: "2026-09-30" });
        assert.equal((await fixture.f.one("select count(*) n from saved_reports where report_name=$1", [reportName])).n, 1);
      } finally {
        await page.close();
      }
    });
  } finally {
    await browser?.close();
    await fixture.close();
  }
});
