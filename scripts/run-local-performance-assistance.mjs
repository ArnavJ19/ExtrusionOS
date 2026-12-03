import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { getBusinessDateBoundaries } from "../lib/utils/business-date.ts";
import { reportFieldMap, reportImplicitFilters, reportSelectFields, reportSourceDateFieldMap, reportSourceTableMap } from "../lib/reports/report-builder.ts";
import { dockerExecutable } from "./lib/local-acceptance-db.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const databaseContainer = "supabase_db_extrusionos-acceptance-20261020";
const restContainer = "extrusionos-fs-performance-rest";
const authOrigin = "http://127.0.0.1:55431";
const restOrigin = "http://127.0.0.1:55543";
const benchmarkOnly = process.argv.includes("--benchmark-only");
const gatewayPort = benchmarkOnly ? 55545 : 55544;
const gateway = `http://127.0.0.1:${gatewayPort}`;
const appUrl = "http://127.0.0.1:3422";
const firstCompany = "f5000000-0000-4000-8000-000000000001";
const secondCompany = "f5000000-0000-4000-8000-000000000002";
const priorityOrder = "f5000000-0000-4000-8000-000000000010";
const foreignOrder = "f5000000-0000-4000-8000-000000000020";
const inspection = "f5000000-0000-4000-8000-000000000030";
const handover = "f5000000-0000-4000-8000-000000000050";
const output = new URL("../docs/evidence/FS_PERFORMANCE_ASSISTED_WORK/", import.meta.url);
const { today } = getBusinessDateBoundaries();

function docker(args, input) {
  const result = spawnSync(dockerExecutable, args, { input, encoding: "utf8", timeout: 60_000, windowsHide: true });
  if (result.status !== 0) throw new Error(`Local Docker step failed (${args[0]}). ${result.error?.message ?? result.stderr ?? ""}`);
  return result.stdout;
}

function sql(command) {
  return docker(["exec", "-i", databaseContainer, "psql", "-X", "-qAt", "-U", "postgres",
    "-d", "fs_replay", "-v", "ON_ERROR_STOP=1"], command).trim();
}

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const ready = (result, scope) => {
  if (result.error) throw new Error(`${scope}: ${result.error.message}`);
  return result.data;
};

assert.equal(docker(["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', databaseContainer]).trim(),
  "extrusionos-acceptance-20261020");
const restConfig = JSON.parse(docker(["inspect", "--format", "{{json .Config.Env}}", restContainer]));
assert.ok(restConfig.some((row) => row.startsWith("PGRST_DB_URI=") && /\/fs_replay(?:\?|$)/.test(row)));
assert.equal(sql(`select count(*) from public.orders where company_id = '${firstCompany}';`), "24001", "Load the five-year synthetic fixture first.");

const kong = docker(["exec", "supabase_kong_extrusionos-acceptance-20261020", "cat", "/home/kong/kong.yml"]);
const keys = new Map([...kong.matchAll(/\b(eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g)].map(([, jwt]) => {
  const payload = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));
  return [payload.role, jwt];
}));
assert.ok(keys.has("anon") && keys.has("service_role"), "Local test gateway JWT keys are unavailable.");
const anonKey = keys.get("anon");
const serviceKey = keys.get("service_role");

let delayOverview = null;
let activeCustomerPickerReads = 0;
const proxy = createServer(async (incoming, outgoing) => {
  const url = new URL(incoming.url, gateway);
  const isRest = url.pathname.startsWith("/rest/v1/");
  if (isRest && url.pathname.endsWith("/rpc/get_order_overview") && delayOverview) await delayOverview.promise;
  if (url.pathname === "/rest/v1/customers" && url.searchParams.get("is_active") === "eq.true"
    && url.searchParams.get("select") === "id,customer_name,company_name") activeCustomerPickerReads++;
  const origin = new URL(isRest ? restOrigin : authOrigin);
  const path = isRest ? url.pathname.slice("/rest/v1".length) : url.pathname;
  const upstream = request(new URL(path + url.search, origin), {
    method: incoming.method, headers: { ...incoming.headers, host: origin.host },
  }, (response) => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  upstream.on("error", () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  incoming.pipe(upstream);
});
await new Promise((resolve) => proxy.listen(gatewayPort, "127.0.0.1", resolve));
const authConfig = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(authOrigin, serviceKey, authConfig);
const client = () => createClient(gateway, anonKey, authConfig);
const checks = [];

async function user(role, companyId) {
  const email = `factory.perf.${role}.${randomUUID()}@example.invalid`;
  const password = `${randomUUID()}Aa9!`;
  const created = ready(await admin.auth.admin.createUser({ email, password, email_confirm: true }), "Create isolated Auth test user");
  const id = created.user.id;
  sql(`insert into auth.users (id,email) values (${quote(id)},${quote(email)});
      insert into public.app_users (id,company_id,full_name,email,role,is_active,status)
      values (${quote(id)},${quote(companyId)},${quote(role === "owner" ? "Factory Lab Owner" : "Factory Lab " + role)},
        ${quote(email)},${quote(role)},true,'active');`);
  const session = client();
  ready(await session.auth.signInWithPassword({ email, password }), "Sign in to local Supabase");
  return { id, email, password, session };
}

function listReads(db) {
  const modules = ["orders", "quotes", "dispatches", "production", "foundry", "foundry_external_sources", "foundry_scrap", "foundry_billets",
    "outsourced_billets", "packaging", "inventory", "customers", "profiles", "quality", "invoices", "vendors", "payments", "machines"];
  const operation = (module, page = 1) => db.rpc("get_operation_database_page", {
    p_module: module, p_search: "", p_filters: {}, p_sort: null, p_direction: "asc", p_page: page, p_date_from: null, p_date_to: null,
  });
  return [
    ...modules.map((module) => [module, () => operation(module), 1000]),
    ["stock_movement_history", () => db.from("stock_movements").select("id, occurred_on, quantity, movement_type")
      .eq("company_id", firstCompany).order("occurred_on", { ascending: false }).order("id", { ascending: false }).limit(10), 1000],
    ["enterprise_audit", () => db.from("audit_logs_enterprise").select("id, timestamp, action_type, module_name, entity_type, entity_reference_number")
      .eq("company_id", firstCompany).order("timestamp", { ascending: false }).order("id", { ascending: false }).limit(10), 1000],
  ];
}

function reportReads(db) {
  const reports = Object.entries(reportFieldMap).map(([source, columns]) => {
    return [source, () => {
      let query = db.from(reportSourceTableMap[source]).select(reportSelectFields(source, columns).join(", "), { count: "exact" })
        .eq("company_id", firstCompany).order(reportSourceDateFieldMap[source], { ascending: false }).order("id", { ascending: false }).limit(1000);
      for (const filter of reportImplicitFilters(source, [])) query = filter.operator === "eq" ? query.eq(filter.field, filter.value) : query.is(filter.field, null);
      return query;
    }, 3000];
  });
  return [...reports, ["order_overview", () => db.rpc("get_order_overview", { p_today: today }), 3000]];
}

async function benchmark(reads) {
  const results = [];
  for (const [name, read, budgetMs] of reads) {
    const samples = [];
    let bytes = 0;
    let rows = 0;
    let total = null;
    try {
      ready(await read(), name); // Warm the connection and plans before the measured reads.
      for (let index = 0; index < 12; index++) {
        const started = performance.now();
        const response = await read();
        const value = ready(response, name);
        samples.push(performance.now() - started);
        bytes = Buffer.byteLength(JSON.stringify(value));
        rows = Array.isArray(value) ? value.length : value?.rows?.length ?? null;
        total = value?.count ?? response.count ?? null;
      }
      samples.sort((a, b) => a - b);
      const p95Ms = Math.ceil(samples[Math.ceil(samples.length * 0.95) - 1]);
      results.push({ name, p95Ms, budgetMs, rows, total, bytes, passed: p95Ms < budgetMs });
    } catch (error) {
      results.push({ name, budgetMs, passed: false, error: error.message });
    }
  }
  return results;
}

async function waitForApp() {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const response = await fetch(`${appUrl}/login`, { signal: AbortSignal.timeout(4000) });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("The local application did not start.");
}

async function login(browser, account, viewport) {
  const context = await browser.newContext({ baseURL: appUrl, viewport, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 60_000 });
  return { context, page };
}

const screenshot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, output)), fullPage: true, animations: "disabled" });
const tool = (page, name) => page.getByRole("navigation", { name: "Factory Assistant tools" }).getByRole("button", { name, exact: true }).click();
const post = (context, command, requestId = randomUUID()) => context.request.post("/api/ai/factory-assistant", { data: { requestId, command } });
let app, browser, localAppOutput = "";
const report = { scope: "Local Supabase Auth and PostgreSQL 17 with the complete migration replay. Synthetic data only.", lists: [], reports: [], checks };
mkdirSync(output, { recursive: true });
try {
  const [owner, viewer, foreign, accountsEmployee] = await Promise.all([
    user("owner", firstCompany), user("viewer", firstCompany), user("owner", secondCompany), user("accounts", firstCompany),
  ]);
  if (!process.argv.includes("--browser-only")) {
    report.volume = JSON.parse(sql(`select json_build_object('orders', (select count(*) from public.orders where company_id = '${firstCompany}'),
      'jobs', (select count(*) from public.production_jobs where company_id = '${firstCompany}'),
      'stock_movements', (select count(*) from public.stock_movements where company_id = '${firstCompany}'),
      'audit_rows', (select count(*) from public.audit_logs_enterprise where company_id = '${firstCompany}' and action_type = 'synthetic.record_reviewed')); `));
    report.lists = await benchmark(listReads(owner.session));
    report.reports = await benchmark(reportReads(owner.session));
    assert.ok(report.reports.every((row) => row.name === "order_overview" || row.rows > 0), "Load records for every report source before measuring the budget.");
    const start = performance.now();
    let peakActive = 0;
    let finished = false;
    const observe = async () => {
      while (!finished) {
        const active = Number(sql("select count(*) from pg_stat_activity where datname=current_database() and usename='authenticator' and state='active';"));
        peakActive = Math.max(peakActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const activity = observe();
    const samples = await Promise.all(Array.from({ length: 18 }, (_, index) => (index % 2
      ? owner.session.rpc("get_order_overview", { p_today: today })
      : owner.session.rpc("get_operation_database_page", { p_module: "orders", p_page: 2 })))).finally(() => { finished = true; });
    await activity;
    samples.forEach((result) => ready(result, "Concurrent order reads"));
    report.concurrent = { requests: samples.length, wallMs: Math.ceil(performance.now() - start), observedActiveRestConnections: peakActive };
    assert.ok(report.lists.every((row) => row.passed) && report.reports.every((row) => row.passed), "One or more read budgets failed.");
  }
  if (!benchmarkOnly) {
    app = spawn(process.execPath, [fileURLToPath(import.meta.resolve("next/dist/bin/next")), "dev", "--hostname", "127.0.0.1", "--port", "3422"], {
      cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NEXT_DIST_DIR: ".next-perf-browser", NEXT_PUBLIC_SUPABASE_URL: gateway,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonKey, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey,
        NVIDIA_API_KEY: "", NVIDIA_DOCUMENT_VISION_MODEL: "", RESEND_API_KEY: "", EMAIL_WEBHOOK_URL: "", EMAIL_WEBHOOK_SECRET: "" }
    });
    for (const stream of [app.stdout, app.stderr]) stream.on("data", (data) => { localAppOutput = (localAppOutput + String(data)).slice(-12_000); });
    await waitForApp();
    const fallback = "C:/Program Files/Google/Chrome/Application/chrome.exe";
    const executablePath = process.env.FS_BROWSER_EXECUTABLE || (!existsSync(chromium.executablePath()) && existsSync(fallback) ? fallback : undefined);
    browser = await chromium.launch({ headless: true, executablePath });
    const { context, page } = await login(browser, owner, { width: 1440, height: 1060 });
    await page.goto("/ai/factory-assistant");
    await expect(page.getByRole("heading", { level: 1, name: "Factory Assistant" })).toBeVisible();
    await page.getByRole("button", { name: "Which orders are late and why?" }).click();
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByRole("link", { name: "LAB-ORD-PRIORITY", exact: true })).toHaveAttribute("href", "/orders/" + priorityOrder);
    await expect(page.getByText("HIDDEN-OTHER-FACTORY")).toHaveCount(0);
    await screenshot(page, "01-order-answer-desktop");

    await page.getByRole("button", { name: "What was recovery on die DIE-214 this quarter?" }).click();
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByText(/77.7% recovery from 5 measured jobs/)).toBeVisible();
    await screenshot(page, "02-die-recovery-desktop");
    checks.push("Owner gets source-linked overdue orders and weighted die recovery with real Auth and REST.");

    await tool(page, "Anomalies");
    await page.getByRole("button", { name: "Check for anomalies" }).click();
    await expect(page.getByText(/60.5% recovery vs 82.0%/)).toBeVisible();
    await expect(page.getByRole("link", { name: "LAB-HEAT-062" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Western Window Systems" })).toBeVisible();
    await expect(page.getByText(/recorded corrections per 100 runs/)).toBeVisible();
    await expect(page.getByText("Source records could not be loaded.", { exact: false })).toHaveCount(0);
    await screenshot(page, "03-anomalies-desktop");
    checks.push("Profile recovery, cast balance, late payments and die corrections each flag the expected source record.");

    await tool(page, "Draft notes");
    await page.getByLabel("Record link or ID").fill(`${appUrl}/orders/${priorityOrder}`);
    await page.getByRole("button", { name: "Prepare proposal" }).click();
    await expect(page.getByLabel("Editable draft")).toHaveValue(/LAB-ORD-PRIORITY/);
    await screenshot(page, "04-follow-up-draft-desktop");
    assert.equal((await post(context, { mode: "draft", kind: "follow_up", id: foreignOrder })).status(), 404);
    const ncr = await post(context, { mode: "draft", kind: "ncr", id: inspection });
    assert.equal(ncr.status(), 200);
    assert.match((await ncr.json()).proposal.text, /LAB-QC-084.*42 kg.*0.24 mm/);
    const handoverDraft = await post(context, { mode: "draft", kind: "handover", id: handover });
    assert.equal(handoverDraft.status(), 200);
    assert.match((await handoverDraft.json()).proposal.text, /Press 2 evening shift[\s\S]*42 kg/);
    checks.push("Order follow-up, NCR and shift handover drafts quote recorded facts and refuse foreign source IDs.");

    await tool(page, "Document intake");
    await page.getByLabel("Document or forwarded email text").fill("PO: PO-FS-042\nDate: 2026-11-26\nPR-0001, 120, 5800 mm, mill finish");
    await page.getByRole("button", { name: "Prepare proposal" }).click();
    await page.getByRole("link", { name: "Open customer PO review" }).click();
    await expect(page.getByLabel("Customer purchase order number")).toHaveValue("PO-FS-042");
    await expect(page.locator("textarea").first()).toHaveValue(/PR-0001/);
    await screenshot(page, "05-customer-po-review-desktop");

    const accountBrowser = await login(browser, accountsEmployee, { width: 1440, height: 1060 });
    await accountBrowser.page.goto("/ai/factory-assistant");
    await accountBrowser.page.getByLabel("Document or forwarded email text").fill("Supplier: Alloy Metals\nInvoice number: SUP-FS-014\nInvoice date: 2026-11-26\nDescription: Billet 6063\nQuantity: 120\nUnit: kg\nRate: 200\nTotal amount: 24000");
    await accountBrowser.page.getByRole("button", { name: "Prepare proposal" }).click();
    await accountBrowser.page.getByRole("button", { name: "Open supplier bill review" }).click();
    await expect(accountBrowser.page.getByText("Read the assisted transcription")).toBeVisible();
    await expect(accountBrowser.page.getByLabel("Invoice number", { exact: true })).toHaveValue("SUP-FS-014");
    assert.equal(sql(`select count(*) from public.supplier_purchase_bills where company_id = '${firstCompany}' and invoice_number = 'SUP-FS-014';`), "0");
    await screenshot(accountBrowser.page, "06-supplier-bill-review-desktop");
    await accountBrowser.context.close();
    checks.push("Customer PO and supplier bill handoffs populate their existing, human-reviewed drafts.");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/ai/factory-assistant");
    await tool(page, "Drawing assist");
    await page.getByLabel("Drawing labels and measurements").fill("Section area: 425 mm²\nCircumscribing circle diameter: 52 mm");
    await page.getByRole("button", { name: "Estimate from drawing" }).click();
    await expect(page.getByText("1.148 kg/m")).toBeVisible();
    await expect(page.getByText("52.00 mm")).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "The mobile drawing result overflowed.");
    await screenshot(page, "07-drawing-assist-phone");
    checks.push("Mobile drawing proposal displays verified inputs, calculated section weight and explicit CCD.");

    await page.setViewportSize({ width: 1440, height: 1060 });
    let release;
    delayOverview = { promise: new Promise((resolve) => { release = resolve; }) };
    try {
      await page.goto("/orders", { waitUntil: "commit" });
      await expect(page.getByText("Loading order overview...")).toBeVisible();
      await screenshot(page, "08-orders-streaming-desktop");
    } finally {
      release();
      delayOverview = null;
    }
    await expect(page.getByRole("button", { name: "Show revenue trend" })).toBeVisible();
    await page.getByRole("button", { name: "Show revenue trend" }).click();
    await expect(page.getByText("Revenue Booking Trend")).toBeVisible();
    await screenshot(page, "09-orders-overview-desktop");
    checks.push("Orders renders its frame before the delayed aggregate and loads the revenue chart on demand.");

    await page.goto("/quotes/rates/new");
    const picker = page.getByLabel("Customer agreement (optional)");
    await expect(picker.locator("option", { hasText: "Western Window Systems" })).toHaveCount(1);
    const cachedReadCount = activeCustomerPickerReads;
    assert.ok(cachedReadCount > 0);
    await page.goto("/quotes/rates/new");
    await expect(picker.locator("option", { hasText: "Western Window Systems" })).toHaveCount(1);
    assert.equal(activeCustomerPickerReads, cachedReadCount);
    await page.goto("/customers/new");
    const customerName = `Factory Lab Cache ${randomUUID().slice(0, 8)}`;
    await page.getByLabel("Customer name").fill(customerName);
    await page.getByRole("combobox", { name: "GST registration" }).click();
    await page.getByRole("option", { name: "Unregistered (no GSTIN)" }).click();
    await page.getByRole("button", { name: "Save record" }).click();
    await expect(page).toHaveURL(/\/customers\/[\w-]{36}$/, { timeout: 30_000 });
    await page.goto("/quotes/rates/new");
    await expect(picker.locator("option", { hasText: customerName })).toHaveCount(1);
    assert.equal(activeCustomerPickerReads, cachedReadCount + 1);
    checks.push("Customer picker reuses a scoped cached read and reloads immediately after a real customer save.");

    const viewerBrowser = await login(browser, viewer, { width: 1280, height: 900 });
    assert.equal((await post(viewerBrowser.context, { mode: "ask", question: "Which orders are late?" })).status(), 403);
    await viewerBrowser.context.close();
    const foreignBrowser = await login(browser, foreign, { width: 1280, height: 900 });
    const foreignAnswer = await post(foreignBrowser.context, { mode: "ask", question: "Which orders are late?" });
    assert.equal(foreignAnswer.status(), 200);
    assert.match(await foreignAnswer.text(), /HIDDEN-OTHER-FACTORY/);
    assert.equal((await post(foreignBrowser.context, { mode: "draft", kind: "follow_up", id: priorityOrder })).status(), 404);
    await foreignBrowser.page.goto("/quotes/rates/new");
    const otherPicker = foreignBrowser.page.getByLabel("Customer agreement (optional)");
    await expect(otherPicker.locator("option", { hasText: "Private tenant test customer" })).toHaveCount(1);
    await expect(otherPicker.locator("option", { hasText: customerName })).toHaveCount(0);
    await foreignBrowser.context.close();
    assert.equal((await fetch(appUrl + "/api/ai/factory-assistant", { method: "POST" })).status, 401);
    assert.ok((await owner.session.from("factory_assistant_interactions").select("request_id")).error);
    const audit = Number(sql(`select count(*) from public.factory_assistant_interactions where user_id = ${quote(owner.id)} and status = 'completed';`));
    assert.ok(audit >= 6);
    checks.push("Unauthenticated, unprivileged and cross-company access is refused, and assistant prompts are logged in the restricted table.");

    await page.goto("/scan");
    await expect(page.getByPlaceholder("Label code or record ID")).toBeVisible();
    await expect(page.locator("#qr-reader")).toHaveCount(0);
    await page.getByRole("button", { name: "Open camera" }).click();
    await expect(page.locator("#qr-reader button").first()).toBeVisible();
    await page.getByRole("button", { name: "Stop camera" }).click();
    await expect(page.locator("#qr-reader")).toHaveCount(0);

    await page.goto("/systems-configurator/new");
    const elevation = page.getByRole("img", { name: /elevation preview/ });
    await expect(elevation).toHaveCount(0);
    await page.getByRole("button", { name: "Show elevation" }).click();
    await expect(elevation).toBeVisible();
    checks.push("The floor scanner and the configurator elevation initialize after the operator opens them.");

    await page.goto("/report-builder");
    await expect(page.getByRole("heading", { name: "Advanced Report Builder" })).toBeVisible();
    const reportName = `Factory lab export ${randomUUID().slice(0, 8)}`;
    await page.getByLabel("Report name").fill(reportName);
    await page.getByLabel("Data source").selectOption("orders");
    await page.getByRole("button", { name: "order_number", exact: true }).click();
    await page.getByRole("button", { name: "order_date", exact: true }).click();
    await page.getByLabel("Date from").fill(today);
    await page.getByLabel("Date to").fill(today);
    await page.getByRole("button", { name: "Save report", exact: true }).click();
    await expect(page.getByText(reportName, { exact: true })).toBeVisible();
    const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
    await page.getByRole("button", { name: "Export PDF" }).first().click();
    const download = await downloadPromise;
    assert.ok(download.suggestedFilename().endsWith(".pdf"));
    assert.equal(readFileSync(await download.path()).subarray(0, 5).toString(), "%PDF-");
    await expect(page.getByText("PDF export downloaded")).toBeVisible();
    await screenshot(page, "10-report-export-desktop");
    checks.push("Report Builder downloads a valid PDF from the saved, signed-in report configuration.");

    await page.goto("/audit-logs?action=synthetic.record_reviewed");
    const auditRows = page.locator("[data-audit-entry]");
    const entryIds = () => auditRows.evaluateAll((rows) => rows.map((row) => row.dataset.auditEntry));
    await expect(auditRows).toHaveCount(10);
    const newest = new Set(await entryIds());
    await page.getByRole("link", { name: "Older entries" }).click();
    await expect(page).toHaveURL(/before=/);
    await expect(page.getByRole("link", { name: "Newest entries" })).toBeVisible();
    await expect(auditRows).toHaveCount(10);
    assert.ok((await entryIds()).every((id) => !newest.has(id)));
    assert.equal(new URL(page.url()).searchParams.get("action"), "synthetic.record_reviewed");
    await screenshot(page, "11-audit-cursor-desktop");
    checks.push("Audit Logs loads two distinct ten-row pages using the timestamp and ID cursor while preserving the active filter.");
    await context.close();
  }
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error.message;
  if (localAppOutput) console.error(localAppOutput.replaceAll(anonKey, "[local key]").replaceAll(serviceKey, "[local key]"));
  throw error;
} finally {
  writeFileSync(new URL(process.argv.includes("--browser-only") ? "browser-results.json" : "performance-results.json", output), JSON.stringify(report, null, 2) + "\n");
  await browser?.close();
  if (app && !app.killed) app.kill();
  proxy.closeAllConnections();
  proxy.close();
}
