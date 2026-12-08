import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";
import { cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

let fixture, browser;
test.before(async () => {
  fixture = await createFsBrowserFixture({ attachments: true });
  browser = await chromium.launch({ headless: true });
});
test.after(async () => {
  await browser?.close();
  await fixture?.close();
});
test.beforeEach(() => fixture.start());
test.afterEach(() => fixture.rollback());

test("Profile users can recover a lost attachment confirmation without uploading a second copy", async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(fixture.base);
    await page.evaluate(([actor, id]) => window.mount("attachment", actor, { id }), [ids.owner, ids.profile]);
    await page.getByLabel("Document type", { exact: true }).selectOption("dxf_file");
    await page.getByLabel("Notes (optional)").fill("Section A revision 2");
    const uploads = [];
    let registration = null;
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/attachment-object") uploads.push(request.postDataJSON());
    });
    await page.route("**/action", async route => {
      const message = route.request().postDataJSON();
      if (message.input?.operation !== "register" || registration) return route.continue();
      registration = await (await route.fetch()).json();
      await route.abort();
    });
    await page.locator("input[type=file]").setInputFiles({
      name: "Section A.dxf", mimeType: "application/octet-stream", buffer: Buffer.from("Synthetic drawing bytes"),
    });
    await expect(page.getByRole("button", { name: "Retry upload" })).toBeEnabled();
    assert.equal(registration.success, true);
    await page.getByRole("button", { name: "Retry upload" }).click();
    await expect(page.getByRole("status")).toHaveText('Document "Section A.dxf" uploaded');
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].mimetype, "image/vnd.dxf");
    const actual = await fixture.f.one("select id,notes,storage_path from technical_documents where linked_entity_id=$1", [ids.profile]);
    assert.deepEqual(actual, { id: registration.id, notes: "Section A revision 2", storage_path: uploads[0].path });
    const audit = await fixture.f.one("select count(*) as total from audit_logs_enterprise where entity_id=$1", [actual.id]);
    assert.equal(Number(audit.total), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("Dispatch staff register private delivery proof through the capture control", async () => {
  const dispatch = nid(99704);
  const operator = nid(22);
  await fixture.f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles)
    values($1,$2,$3,'FS5-BROWSER-FILE',current_date,'dispatched',40,1)`, [dispatch, ids.company, ids.order]);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(fixture.base);
    await page.evaluate(([actor, id]) => window.mount("proof", actor, { id }), [operator, dispatch]);
    await page.getByLabel("Transport event remarks").fill("Received at gate");
    const input = page.getByLabel("Take photo or upload POD");
    await expect(input).toHaveAttribute("capture", "environment");
    await input.setInputFiles({ name: "Receipt.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 synthetic proof") });
    await expect(page.getByRole("status")).toContainText("Proof of delivery uploaded");
    const document = await fixture.f.one("select uploaded_by,storage_path,notes from technical_documents where linked_entity_id=$1", [dispatch]);
    assert.equal(document.uploaded_by, operator);
    assert.equal(document.notes, "Received at gate");
    assert.ok(document.storage_path.startsWith(`${ids.company}/dispatches/${dispatch}/proof-of-delivery/`));
    await expect(page.getByLabel("Stored proof-of-delivery path")).toHaveValue(document.storage_path);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  } finally {
    await page.close();
  }
});
