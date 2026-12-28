import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { createAutopilotBrowserFixture } from "../scripts/lib/autopilot-batch1-browser-fixture.mjs";
import { apIds as periodIds, istDay } from "../scripts/lib/autopilot-batch1-fixture.mjs";
import { createBatch6BrowserFixture } from "../scripts/lib/autopilot-batch6-browser-fixture.mjs";
import { pIds as floorIds } from "../scripts/lib/autopilot-batch6-fixture.mjs";

const evidenceDir = process.env.CORE_PILOT_EVIDENCE_DIR || "docs/core-pilot/evidence";
const require = createRequire(import.meta.url);
const browserPath = process.env.CHROME_PATH ?? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const launchBrowser = () => chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : {}) });
const capture = async (page, name) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.screenshot({ path: path.join(evidenceDir, name), fullPage: true });
};
const noOverflow = async page => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "page has no horizontal overflow");
async function auditA11y(page) {
  await page.addScriptTag({ path: require.resolve("axe-core") });
  const violations = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] })).violations);
  assert.deepEqual(violations.map(item => ({ id: item.id, impact: item.impact, help: item.help, nodes: item.nodes.map(node => node.target) })), [], "WCAG 2.1 A/AA axe checks");
}

async function idbEntries(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open("extrusionos-offline", 1);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const request = db.transaction("entries", "readonly").objectStore("entries").getAll();
      request.onerror = () => { db.close(); reject(request.error); };
      request.onsuccess = () => { db.close(); resolve(request.result); };
    };
  }));
}

test("Scenario 13: an offline press push survives a lost acknowledgement and replays once with its original identity", { timeout: 180000 }, async () => {
  let fixture, browser, context;
  try {
    fixture = await createBatch6BrowserFixture("floor");
    browser = await launchBrowser();
    await fixture.start();
    context = await browser.newContext({ viewport: { width: 375, height: 812 }, timezoneId: "Asia/Kolkata" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(fixture.base);
    await page.evaluate(([screen, userId, options]) => window.mount(screen, userId, options), ["station", floorIds.production, { sessionId: floorIds.session, companyId: floorIds.company }]);
    await expect(page.getByRole("button", { name: /Billet loaded/ })).toBeVisible();

    await context.setOffline(true);
    await page.getByRole("button", { name: /Billet loaded/ }).click();
    await expect(page.getByRole("status").filter({ hasText: /The tap is saved on this station/ })).toBeVisible();
    await expect(page.getByText("1 tap(s) waiting to send from this station.")).toBeVisible();
    assert.equal((await idbEntries(page)).length, 1, "the offline queue persists the tap in IndexedDB");
    assert.equal((await fixture.run(() => fixture.f.db.query("select count(*)::int n from production_push_events where production_job_id=$1", [floorIds.jobA]))).rows[0].n, 0);

    const replayIds = [];
    let dropAcknowledgement = true;
    await page.route("**/action", async route => {
      const body = route.request().postDataJSON();
      if (body.rpc === "ap_offline" && body.command === "submit") {
        replayIds.push(body.payload.request_id);
        if (dropAcknowledgement) {
          dropAcknowledgement = false;
          const response = await route.fetch();
          const result = await response.json();
          assert.equal(result.success, true, "the first online replay committed before its acknowledgement was lost");
          assert.equal(result.data.state, "applied");
          await route.abort("failed");
          return;
        }
      }
      await route.continue();
    });
    await context.setOffline(false);
    await expect.poll(() => replayIds.length).toBe(1);
    await expect(page.getByText("1 tap(s) waiting to send from this station.")).toBeVisible();
    const pending = (await idbEntries(page)).filter(entry => entry.owner === `${floorIds.company}:${floorIds.production}`);
    assert.equal(pending.length, 1);
    const requestId = pending[0].request_id;
    assert.equal(replayIds[0], requestId);
    await capture(page, "scenario-13-lost-ack-queued-phone.png");

    const pushedOnce = await fixture.run(() => fixture.f.db.query("select count(*)::int n from production_push_events where production_job_id=$1", [floorIds.jobA]));
    const receiptOnce = await fixture.run(() => fixture.f.db.query("select count(*)::int n from offline_receipts where request_id=$1 and state='applied'", [requestId]));
    assert.equal(pushedOnce.rows[0].n, 1, "the effect committed once before the response was lost");
    assert.equal(receiptOnce.rows[0].n, 1, "the request identity and result were committed with the effect");

    await page.getByRole("button", { name: /send/i }).click();
    await expect.poll(() => replayIds.length).toBe(2);
    await expect(page.getByText("1 tap(s) waiting to send from this station.")).toHaveCount(0, { timeout: 20000 });
    assert.deepEqual(replayIds, [requestId, requestId], "the retry carries the original request ID");
    assert.equal((await fixture.run(() => fixture.f.db.query("select count(*)::int n from production_push_events where production_job_id=$1", [floorIds.jobA]))).rows[0].n, 1);
    assert.equal((await fixture.run(() => fixture.f.db.query("select count(*)::int n from offline_receipts where request_id=$1 and state='applied'", [requestId]))).rows[0].n, 1);
    await noOverflow(page);
    assert.deepEqual(errors, []);
    await capture(page, "scenario-13-recovered-phone.png");
  } finally {
    await context?.close();
    await browser?.close();
    await fixture?.close();
  }
});

test("Scenario 14: the rendered customer status projection shows permitted progress and hides it after revocation", { timeout: 120000 }, async () => {
  const statusModule = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import OrderStatusPage from "./app/status/[token]/page";
    const root = createRoot(document.getElementById("app"));
    window.statusViews = {};
    window.statusCalls = [];
    window.mountStatus = async token => root.render(await OrderStatusPage({ params: Promise.resolve({ token }) }));
  `;
  const bundle = await build({
    stdin: { contents: statusModule, loader: "tsx", resolveDir: process.cwd(), sourcefile: "core-pilot-status.tsx" },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"test"' },
    plugins: [{ name: "synthetic-public-status", setup(api) {
      api.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({ path: "supabase-server", namespace: "fixture" }));
      api.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: `export async function createClient(){return {rpc:async(name,args)=>{window.statusCalls.push({name,token:args.p_token});return {data:window.statusViews[args.p_token]||{state:"invalid"},error:null}}}}` }));
    } }]
  });
  const token = "a".repeat(64);
  const active = {
    state: "ok", expires_at: "2026-12-27T00:00:00Z", as_of: "2026-12-20T06:30:00Z",
    order: {
      order_number: "SO-CORE-015", order_date: "2026-11-09", expected_dispatch_date: "2026-11-30", stage: "In production",
      customer: "Synthetic Dealer", company: "Synthetic Extrusion Works",
      lines: [{ profile: "OM-2045 Sliding Track", finish: "Mill finish", ordered_pieces: 100, ordered_kg: 570, produced_kg: 228, packed_kg: 0, dispatched_kg: 0, dispatched_pieces: 0 }],
      dispatches: []
    }
  };
  let browser;
  try {
    browser = await launchBrowser();
    for (const viewport of [{ width: 1280, height: 900, name: "desktop" }, { width: 375, height: 812, name: "phone" }]) {
      const page = await browser.newPage({ viewport });
      await page.setContent('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Core pilot status fixture</title><body><main id="app"></main></body></html>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.evaluate(({ token, active }) => { window.statusViews[token] = active; return window.mountStatus(token); }, { token, active });
      await expect(page.getByRole("heading", { name: "Order SO-CORE-015" })).toBeVisible();
      await expect(page.getByText("Synthetic Dealer")).toBeVisible();
      await expect(page.getByText("OM-2045 Sliding Track")).toBeVisible();
      await expect(page.getByText(/Produced 228 kg/)).toBeVisible();
      const body = (await page.locator("body").innerText()).toLowerCase();
      for (const forbidden of ["internal note", "gross margin", "supplier rate", "cost price", "99999.99"]) assert.equal(body.includes(forbidden), false, forbidden);
      await noOverflow(page);
      await auditA11y(page);
      if (viewport.name === "desktop") await capture(page, "scenario-14-permitted-status-desktop.png");
      if (viewport.name === "phone") await capture(page, "scenario-14-permitted-status-phone.png");

      await page.evaluate(token => { window.statusViews[token] = { state: "revoked" }; return window.mountStatus(token); }, token);
      await expect(page.getByText("This status link is no longer active.")).toBeVisible();
      await expect(page.getByText("Synthetic Dealer")).toHaveCount(0);
      await expect(page.getByText("OM-2045 Sliding Track")).toHaveCount(0);
      await noOverflow(page);
      await auditA11y(page);
      if (viewport.name === "phone") await capture(page, "scenario-14-revoked-status-phone.png");
      await page.close();
    }
    const checks = await browser.newPage();
    await checks.setContent('<main id="app"></main>');
    await checks.addScriptTag({ content: bundle.outputFiles[0].text });
    const statusSource = readFileSync(path.resolve("app/status/[token]/page.tsx"), "utf8");
    assert.match(statusSource, /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/);
    assert.match(statusSource, /referrer:\s*"no-referrer"/);
    await checks.evaluate(() => window.mountStatus("invalid-token"));
    assert.deepEqual(await checks.evaluate(() => window.statusCalls), [], "malformed tokens are rejected before calling the public status RPC");
    await checks.close();
  } finally { await browser?.close(); }
});

test("Scenario 15: a closed month blocks posting until a different person approves a correction, then re-closes", { timeout: 180000 }, async () => {
  let fixture, browser, accountsContext, ownerContext;
  try {
    fixture = await createAutopilotBrowserFixture();
    browser = await launchBrowser();
    await fixture.start();
    const f = fixture.f;
    await f.call("ap_accounts", "nominate_close_head", { actor_id: periodIds.accounts }, periodIds.owner);
    const monthOverview = await f.call("ap_period", "overview", {}, periodIds.accounts);
    const target = monthOverview.months.find(month => month.state === "open_ended");
    assert.ok(target, "the fixture provides an ended, unlocked accounting month");
    const monthDate = `${target.month}-20`;
    const seed = async (sql, parameters = []) => {
      await f.db.exec("savepoint scenario15_seed; set session_replication_role = replica");
      try {
        const result = await f.db.query(sql, parameters);
        await f.db.exec("set session_replication_role = origin; release savepoint scenario15_seed");
        return result.rows;
      } catch (error) {
        await f.db.exec("rollback to savepoint scenario15_seed; set session_replication_role = origin; release savepoint scenario15_seed");
        throw error;
      }
    };
    const lateOrderItemId = f.nextId();
    const lateJobId = f.nextId();
    const lateDispatchId = f.nextId();
    const latePackingId = f.nextId();
    const recloseOrderItemId = f.nextId();
    const recloseJobId = f.nextId();
    const recloseDispatchId = f.nextId();
    const reclosePackingId = f.nextId();
    await seed("insert into order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg,manufacturing_weight_kg,section_weight_kg_per_m,net_rate,gst_percent,hsn_code,technical_spec_snapshot) values($1,$2,$3,$4,$5,'Verified packed profile',10,1,10,10,0.8,100,18,'760421','{}')",
      [lateOrderItemId, periodIds.company, periodIds.order, periodIds.profile, periodIds.die]);
    await seed("insert into production_jobs(id,company_id,order_id,profile_id,source_line_id,status,planned_date,planned_quantity_kg,extrusion_efficiency_percent,job_number) values($1,$2,$3,$4,$5,'planned',current_date,10,80,$6)",
      [lateJobId, periodIds.company, periodIds.order, periodIds.profile, lateOrderItemId, `CORE-J-${lateJobId.slice(-6)}`]);
    await seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles) values($1,$2,$3,$4,current_date,'pending',10,1)",
      [lateDispatchId, periodIds.company, periodIds.order, `CORE-${lateDispatchId.slice(-6)}`]);
    await f.db.query("insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,net_rate,gst_percent,source_line_id,order_item_id,source_kind,source_record_id,operator_verified_by,operator_verified_at) values($1,$2,$3,$4,$5,10,10,0,10,100,18,$6,$7,'production',$8,$9,now())",
      [latePackingId, periodIds.company, lateDispatchId, periodIds.profile, `CORE-B-${latePackingId.slice(-6)}`, lateJobId, lateOrderItemId, periodIds.order, periodIds.production]);
    await seed("insert into order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg,manufacturing_weight_kg,section_weight_kg_per_m,net_rate,gst_percent,hsn_code,technical_spec_snapshot) values($1,$2,$3,$4,$5,'Post-close blocked profile',10,1,10,10,0.8,100,18,'760421','{}')",
      [recloseOrderItemId, periodIds.company, periodIds.order, periodIds.profile, periodIds.die]);
    await seed("insert into production_jobs(id,company_id,order_id,profile_id,source_line_id,status,planned_date,planned_quantity_kg,extrusion_efficiency_percent,job_number) values($1,$2,$3,$4,$5,'planned',current_date,10,80,$6)",
      [recloseJobId, periodIds.company, periodIds.order, periodIds.profile, recloseOrderItemId, `CORE-J-${recloseJobId.slice(-6)}`]);
    await seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles) values($1,$2,$3,$4,current_date,'pending',10,1)",
      [recloseDispatchId, periodIds.company, periodIds.order, `CORE-${recloseDispatchId.slice(-6)}`]);
    await f.db.query("insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,net_rate,gst_percent,source_line_id,order_item_id,source_kind,source_record_id,operator_verified_by,operator_verified_at) values($1,$2,$3,$4,$5,10,10,0,10,100,18,$6,$7,'production',$8,$9,now())",
      [reclosePackingId, periodIds.company, recloseDispatchId, periodIds.profile, `CORE-B-${reclosePackingId.slice(-6)}`, recloseJobId, recloseOrderItemId, periodIds.order, periodIds.production]);
    const invoiceInput = {
      order_id: periodIds.order, dispatch_id: lateDispatchId, invoice_date: monthDate, status: "generated", place_of_supply_state_code: "07",
    };
    const invoiceItems = [{
      source_record_id: lateDispatchId, source_line_id: latePackingId, line_kind: "goods", item_description: "Verified packed profile",
      quantity: 10, unit_rate: 100, line_total: 1000, gst_percent: 18, hsn_code: "760421",
    }];
    const recloseInvoiceInput = { ...invoiceInput, dispatch_id: recloseDispatchId };
    const recloseInvoiceItems = [{ ...invoiceItems[0], source_record_id: recloseDispatchId, source_line_id: reclosePackingId }];
    const directInvoiceDateValue = new Date(`${target.month}-01T00:00:00.000Z`);
    directInvoiceDateValue.setUTCMonth(directInvoiceDateValue.getUTCMonth() + 1);
    const directInvoiceDate = directInvoiceDateValue.toISOString().slice(0, 10);
    const insertLateInvoice = () => f.asUser(
      "select public.save_invoice_atomic(null,$1,$2,true) id",
      [invoiceInput, invoiceItems], periodIds.accounts
    );
    const insertAfterReclose = () => f.asUser(
      "select public.save_invoice_atomic(null,$1,$2,true) id",
      [recloseInvoiceInput, recloseInvoiceItems], periodIds.accounts
    );
    const directInvoiceInsert = () => f.asUser(
      "insert into invoices(company_id,customer_id,invoice_date,subtotal,tax_total,grand_total,status,place_of_supply_state_code) values($1,$2,$3,1000,180,1180,'generated','07') returning id",
      [periodIds.company, periodIds.customer, directInvoiceDate], periodIds.accounts
    );

    accountsContext = await browser.newContext({ viewport: { width: 375, height: 812 }, timezoneId: "Asia/Kolkata" });
    const accountsPage = await accountsContext.newPage();
    const errors = [];
    accountsPage.on("pageerror", error => errors.push(error.message));
    await accountsPage.goto(fixture.base);
    await accountsPage.evaluate(([screen, actor, options]) => window.mount(screen, actor, options), ["periods", periodIds.accounts, { today: istDay(0) }]);
    const monthCard = accountsPage.getByRole("listitem").filter({ hasText: target.label });
    await monthCard.getByRole("button", { name: "Close month" }).click();
    await monthCard.getByRole("button", { name: "Close month" }).last().click();
    await expect(accountsPage.getByRole("status")).toContainText("closed.");
    const closedOverview = await f.call("ap_period", "overview", {}, periodIds.accounts);
    assert.ok(closedOverview.locked_through.startsWith(target.month), "the displayed month close moved the books lock");
    assert.ok(directInvoiceDate > closedOverview.locked_through, "the direct-table probe uses a period after the lock so RLS is tested independently");
    await assert.rejects(directInvoiceInsert, /permission denied for table invoices/, "accounts cannot bypass invoice writes with direct table SQL");
    await assert.rejects(insertLateInvoice, /without an approved reopen/);

    const closedCard = accountsPage.getByRole("listitem").filter({ hasText: target.label });
    await closedCard.getByRole("button", { name: "Request a reopen" }).click();
    await closedCard.getByLabel("Why must an entry be dated in this month?").fill("Supplier bill arrived after the period was closed");
    await closedCard.getByRole("button", { name: "Send request" }).click();
    await expect(accountsPage.getByRole("status")).toContainText("another person decides it");
    const request = (await f.one("select id,requested_by,status from period_reopen_requests where period_month=$1", [`${target.month}-01` ]));
    assert.deepEqual({ requested_by: request.requested_by, status: request.status }, { requested_by: periodIds.accounts, status: "requested" });
    await capture(accountsPage, "scenario-15-reopen-request-phone.png");

    ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Kolkata" });
    const ownerPage = await ownerContext.newPage();
    ownerPage.on("pageerror", error => errors.push(error.message));
    await ownerPage.goto(fixture.base);
    await ownerPage.evaluate(([screen, actor, options]) => window.mount(screen, actor, options), ["periods", periodIds.owner, { today: istDay(0) }]);
    const ownerCard = ownerPage.getByRole("listitem").filter({ hasText: target.label });
    await ownerCard.getByRole("button", { name: "Decide" }).click();
    await ownerCard.getByPlaceholder("Decision note").fill("Approved after matching the supplier bill");
    await ownerCard.getByRole("button", { name: "Approve" }).click();
    await expect(ownerPage.getByRole("status")).toContainText("Reopen approved");
    await expect(ownerCard.getByText("Open until")).toBeVisible();
    await auditA11y(ownerPage);
    const approved = await f.one("select requested_by,decided_by,status,decision_note,window_ends_at from period_reopen_requests where id=$1", [request.id]);
    assert.equal(approved.requested_by, periodIds.accounts);
    assert.equal(approved.decided_by, periodIds.owner);
    assert.notEqual(approved.decided_by, approved.requested_by);
    assert.equal(approved.status, "approved");
    assert.equal(approved.decision_note, "Approved after matching the supplier bill");
    await capture(ownerPage, "scenario-15-approved-reopen-desktop.png");

    const inserted = await insertLateInvoice();
    assert.equal(inserted.length, 1, "the approved correction is recorded");
    const posting = await f.one("select table_name,record_id,operation,entry_date,actor_id from period_exception_postings where reopen_id=$1", [request.id]);
    assert.deepEqual({ ...posting, entry_date: new Date(posting.entry_date).toISOString().slice(0, 10) },
      { table_name: "invoices", record_id: inserted[0].id, operation: "INSERT", entry_date: monthDate, actor_id: periodIds.accounts });
    await ownerCard.getByRole("button", { name: "Close again now" }).click();
    await expect(ownerPage.getByRole("status")).toContainText("closed again.");
    const reclosed = await f.one("select status,requested_by,decided_by,closed_at from period_reopen_requests where id=$1", [request.id]);
    assert.equal(reclosed.status, "closed");
    assert.equal(reclosed.requested_by, periodIds.accounts);
    assert.equal(reclosed.decided_by, periodIds.owner);
    assert.ok(reclosed.closed_at);
    await assert.rejects(insertAfterReclose, /without an approved reopen/);
    assert.equal((await f.one("select count(*)::int n from invoices where dispatch_id=$1 and deleted_at is null", [recloseDispatchId])).n, 0,
      "the fresh invoice request remains unposted after re-close");
    assert.equal((await f.one("select count(*)::int n from period_exception_postings where reopen_id=$1", [request.id])).n, 1, "the authorized correction remains in the close history");
    await noOverflow(accountsPage);
    await auditA11y(accountsPage);
    await noOverflow(ownerPage);
    assert.deepEqual(errors, []);
    await capture(ownerPage, "scenario-15-period-reclosed-desktop.png");
  } finally {
    await accountsContext?.close();
    await ownerContext?.close();
    await browser?.close();
    await fixture?.close();
  }
});
