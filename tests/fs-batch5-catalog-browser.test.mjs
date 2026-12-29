import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { cIds as ids } from "../scripts/lib/autopilot-batch3-fixture.mjs";
import { createFsBrowserFixture } from "../scripts/lib/fs-browser-fixture.mjs";

test("Profile, branch, CSV import and drawing workflows use the catalog and drawing commands", { timeout: 180_000 }, async t => {
  const fixture = await createFsBrowserFixture({ catalog: true });
  let browser;
  try {
    await fixture.start();
    browser = await chromium.launch({ headless: true });

    await t.test("profile creation recovers one saved record and edit applies the revision command", async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("profile", actor), ids.owner);
        await page.getByLabel(/Profile code/).fill("FS5-BROWSER-SECTION");
        await page.getByLabel(/Profile name/).fill("Synthetic section");
        await page.getByLabel(/Section weight kg\/m/).fill("0.825");
        let first;
        await page.route("**/action", async route => {
          first = await (await route.fetch()).json();
          assert.equal(first.success, true, first.error);
          await route.abort();
        }, { times: 1 });
        const add = page.getByRole("button", { name: "Add Profile" });
        await add.click();
        await expect(page.getByRole("status")).toHaveText("Could not confirm the profile. Retry the same details.");
        await add.click();
        await expect(page.getByRole("status")).toHaveText("Profile added");
        assert.deepEqual(await page.evaluate(() => window.navigations), [`/profiles/${first.data.id}`]);

        await page.evaluate(([actor, id]) => window.mount("profile", actor, { id }), [ids.owner, first.data.id]);
        await page.getByLabel(/Profile name/).fill("Synthetic revised section");
        await page.getByRole("button", { name: "Update Profile" }).click();
        await expect(page.getByRole("status")).toHaveText("Profile updated");
        assert.deepEqual(await fixture.f.one(`select id,company_id,created_by,profile_name,weight_tolerance_percent,nominal_wall_thickness_mm
          from aluminium_profiles where profile_code='FS5-BROWSER-SECTION'`),
          { id: first.data.id, company_id: ids.company, created_by: ids.owner, profile_name: "Synthetic revised section",
            weight_tolerance_percent: null, nominal_wall_thickness_mm: null });
        assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and action_type='insert_aluminium_profiles'", [first.data.id])).n, 1);
      } finally {
        await page.close();
      }
    });

    await t.test("branch creation recovers the committed branch at phone width", async () => {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 }, extraHTTPHeaders: { "x-fixture-actor": ids.admin },
      });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("enterprise", actor), ids.admin);
        await page.getByLabel("Branch name", { exact: true }).fill("Synthetic branch field office");
        await page.getByLabel("City", { exact: true }).fill("Delhi");
        await page.route("**/action", async route => {
          const result = await (await route.fetch()).json();
          assert.equal(result.success, true, result.error);
          await route.abort();
        }, { times: 1 });
        const save = page.getByRole("button", { name: "Save branch" });
        await save.click();
        await expect(page.getByRole("status")).toHaveText("Could not confirm the branch. Retry the same details.");
        await save.click();
        await expect(page.getByRole("status")).toHaveText("Branch saved");
        await expect(page.getByRole("cell", { name: "Synthetic branch field office" })).toBeVisible();
        const rows = await fixture.f.db.query("select id,company_id,city,branch_type from branches where branch_name='Synthetic branch field office'");
        assert.equal(rows.rows.length, 1);
        assert.equal(rows.rows[0].company_id, ids.company);
        assert.equal(rows.rows[0].city, "Delhi");
        assert.equal(rows.rows[0].branch_type, "factory");
        assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2", [rows.rows[0].id, ids.admin])).n, 1);

        const exchange = page.getByRole("heading", { name: "Import/export center" }).locator("xpath=../..");
        await exchange.locator("select").first().selectOption("import");
        await exchange.locator("select").last().selectOption("branches");
        await exchange.getByPlaceholder(/Paste CSV text/).fill("branch_name,branch_type\nSynthetic CSV branch retry,warehouse");
        let importJob;
        await page.route("**/api/enterprise/data-exchange", async route => {
          const result = await route.fetch();
          assert.equal(result.status(), 200);
          importJob = (await result.json()).job.id;
          await route.abort();
        }, { times: 1 });
        const importCsv = exchange.getByRole("button", { name: "Import CSV" });
        await importCsv.click();
        await expect(page.getByRole("status")).toHaveText("Could not confirm the import. Retry the same CSV.");
        const response = page.waitForResponse(reply => reply.url().endsWith("/api/enterprise/data-exchange"));
        await importCsv.click();
        assert.equal((await (await response).json()).job.id, importJob);
        await expect(page.getByRole("status")).toHaveText("Imported 1 records");
        assert.equal((await fixture.f.one("select count(*) n from branches where branch_name='Synthetic CSV branch retry'")).n, 1);
      } finally {
        await page.close();
      }
    });

    await t.test("CSV route validates the entire batch and recovers a completed job after a lost RPC response", async () => {
      const run = (module, csv, actor = ids.owner, loseReply = false, requestId) => fetch(`${fixture.base}/api/enterprise/data-exchange`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fixture-actor": actor, "x-fixture-lose-rpc-reply": String(loseReply) },
        body: JSON.stringify({ job_type: "import", module_name: module, csv, requestId }),
      });
      const header = "profile_code,profile_name,section_weight_kg_per_m,company_id";
      const source = `${header}\nFS5-CSV-1,Synthetic X,0.95,${ids.foreignCompany}`;
      const denied = await run("aluminium_profiles", source, ids.sales);
      assert.equal(denied.status, 403);
      const invalid = await run("aluminium_profiles", `${source}\nFS5-CSV-2,Synthetic Y,0.00,${ids.foreignCompany}`);
      const failure = await invalid.json();
      assert.equal(invalid.status, 400, failure.error);
      assert.match(failure.error, /Record 2.*Section weight/i);
      assert.equal(failure.job.status, "failed");
      assert.equal((await fixture.f.one("select count(*) n from aluminium_profiles where profile_code like 'FS5-CSV-%'")).n, 0);

      const accepted = await run("aluminium_profiles", source, ids.owner, true);
      const imported = await accepted.json();
      assert.equal(accepted.status, 200, imported.error);
      assert.deepEqual(imported.job.result_json, { rows: 1 });
      assert.equal(imported.job.status, "completed");
      assert.deepEqual(await fixture.f.one("select company_id,created_by,application_category from aluminium_profiles where profile_code='FS5-CSV-1'"),
        { company_id: ids.company, created_by: ids.owner, application_category: "other" });

      const duplicate = await run("aluminium_profiles", `${header}\nFS5-CSV-3,Synthetic Z,1.5,\nFS5-CSV-1,Duplicate,1.25,`);
      const conflict = await duplicate.json();
      assert.equal(duplicate.status, 409, conflict.error);
      assert.equal(conflict.job.status, "failed");
      assert.equal((await fixture.f.one("select count(*) n from aluminium_profiles where profile_code='FS5-CSV-3'")).n, 0);
      const changed = await run("aluminium_profiles", source.replace("FS5-CSV-1", "FS5-CSV-4"), ids.owner, false, imported.job.id);
      assert.equal(changed.status, 400);
      assert.match((await changed.json()).error, /already used with different details/i);
      const differentActor = await run("aluminium_profiles", source, ids.admin, false, imported.job.id);
      assert.equal(differentActor.status, 409);
      assert.equal((await fixture.f.one("select count(*) n from aluminium_profiles where profile_code='FS5-CSV-4'")).n, 0);

      const branches = await run("branches", "branch_name,branch_type,city\nSynthetic CSV storage,warehouse,Delhi", ids.admin);
      const saved = await branches.json();
      assert.equal(branches.status, 200, saved.error);
      assert.equal(saved.job.status, "completed");
      assert.deepEqual(saved.job.result_json, { rows: 1 });
      const branch = await fixture.f.one("select id,company_id,branch_type from branches where branch_name='Synthetic CSV storage'");
      assert.equal(branch.company_id, ids.company);
      assert.equal(branch.branch_type, "warehouse");
      assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2", [branch.id, ids.admin])).n, 1);
    });

    await t.test("drawing upload resolves a lost storage response and retries registration without a second object", async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      try {
        await page.goto(fixture.base);
        await page.evaluate(actor => window.mount("drawings", actor), ids.productionManager);
        await page.getByRole("button", { name: "Upload Drawing" }).click();
        await page.getByLabel("Drawing Title").fill("Synthetic approved-section source");
        await page.getByLabel("Link To").selectOption("profile");
        await page.getByLabel("Entity ID").fill("bad-id");
        const save = page.getByRole("button", { name: "Upload & Save" });
        await save.click();
        await expect(page.getByRole("alert")).toHaveText("Enter a valid related record ID.");
        await page.getByLabel("Entity ID").fill(ids.profile);
        const file = Buffer.from("0\nSECTION\n0\nENDSEC\n0\nEOF\n");
        await page.getByLabel("File", { exact: true }).setInputFiles({ name: "Synthetic section.dxf", mimeType: "application/dxf", buffer: file });
        let uploads = 0;
        await page.route("**/attachment-object", async route => {
          uploads += 1;
          assert.equal((await route.fetch()).status(), 201);
          await route.abort();
        });
        let first;
        await page.route("**/action", async route => {
          if (route.request().postDataJSON().input.operation !== "register" || first) return route.continue();
          first = await (await route.fetch()).json();
          assert.equal(first.success, true, first.error);
          await route.abort();
        });
        await save.click();
        await expect(page.getByRole("alert")).toHaveText("Could not confirm the drawing. Retry the same details.");
        await save.click();
        await expect(page.getByRole("cell", { name: "Synthetic approved-section source" })).toBeVisible();
        await expect(page.getByRole("cell", { name: first.data.drawing_number })).toBeVisible();
        assert.equal(uploads, 1);
        const row = await fixture.f.one("select id,uploaded_by,related_entity_id,file_size_bytes,file_mime_type from technical_drawings where storage_path=$1", [first.data.storage_path]);
        assert.deepEqual(row, { id: first.data.id, uploaded_by: ids.productionManager, related_entity_id: ids.profile, file_size_bytes: file.length, file_mime_type: "image/vnd.dxf" });
        assert.equal((await fixture.f.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2", [row.id, ids.productionManager])).n, 1);
      } finally {
        await page.close();
      }
    });
  } finally {
    await browser?.close();
    await fixture.close();
  }
});
