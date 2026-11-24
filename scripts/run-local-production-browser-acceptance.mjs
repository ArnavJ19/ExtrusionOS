import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { assertLocalAcceptanceTarget, localAcceptanceProject, localRows, sqlLiteral as literal } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 5, "Usage: run-local-production-browser-acceptance.mjs status.private.json fixtures.private.json results.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
assert.equal(fixtures.project, localAcceptanceProject);
const run = fixtures.allocationAcceptanceRuns.findLast((value) => value.status === "passed_through_production_issuance");
assert.ok(run?.jobId, "Complete the real-token allocation fixture first.");
const report = { project: localAcceptanceProject, evidence: "real browser login and production server-action save; no HTTP interception", checks: [] };
const before = localRows(`select id,order_id,allocation_requirement_id,production_job_id,status,alloy,temper,weight_kg
  from public.foundry_billets where production_job_id=${literal(run.jobId)} order by id`);
assert.ok(before.length > 0);
assert.ok(before.every((row) => row.alloy !== row.alloy.trim() && row.temper !== row.temper.trim()));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ baseURL: "http://127.0.0.1:3410" });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
page.setDefaultNavigationTimeout(60_000);
try {
  await page.goto("/login");
  await page.getByLabel("Email").fill(fixtures.users.owner_a.email);
  await page.getByLabel("Password").fill(fixtures.users.owner_a.password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  report.checks.push({ name: "real owner login establishes the application session", status: "passed" });
  await page.goto(`/production/${run.jobId}/edit`);
  await expect(page.getByRole("heading", { name: "Edit Production", exact: true })).toBeVisible();
  await expect(page.locator('input[type="checkbox"]:checked')).toHaveCount(before.length);
  report.checks.push({ name: "production form retains all issued padded-material billets", status: "passed" });
  const marker = `[ACCEPTANCE] Browser verified normalized billet issuance ${run.id}`;
  await page.getByText("Remarks", { exact: true }).locator("..").locator("textarea").fill(marker);
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/production/${run.jobId}$`), { timeout: 60_000 });
  const actual = localRows(`select remarks,status,order_id,profile_id,source_line_id from public.production_jobs where id=${literal(run.jobId)}`)[0];
  assert.equal(actual.remarks, marker);
  assert.equal(actual.status, "planned");
  assert.equal(actual.order_id, run.productionOrderId);
  assert.equal(actual.profile_id, run.profileId);
  assert.equal(actual.source_line_id, run.orderLineId);
  report.checks.push({ name: "actual production action saves padded alloy/temper with exact commercial lineage", status: "passed" });
  const after = localRows(`select id,order_id,allocation_requirement_id,production_job_id,status,alloy,temper,weight_kg
    from public.foundry_billets where production_job_id=${literal(run.jobId)} order by id`);
  assert.deepEqual(after, before);
  report.checks.push({ name: "browser save neither duplicates, releases nor changes issued material", status: "passed" });
  await page.reload();
  await expect(page.getByText(marker, { exact: true })).toBeVisible();
  report.checks.push({ name: "saved production evidence persists after a real reload", status: "passed" });
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.message = error.message;
  process.exitCode = 1;
} finally {
  await context.close(); await browser.close();
  writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ status: report.status, passed: report.checks.length, message: report.message, full_acceptance: false }, null, 2));
}
