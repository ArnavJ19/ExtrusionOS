import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, expect } from "@playwright/test";

const base = new URL(process.env.EOS_DEMAND_BASE ?? "http://127.0.0.1:3137");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Use the disposable local acceptance stack.");
const output = "docs/evidence/FS_SALES_DEMAND";
mkdirSync(output, { recursive: true });
const id = (n) => `10000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const dealerProjectName = process.env.EOS_DEALER_PROJECT_NAME ?? "Demo dealer window package";
const browser = await chromium.launch({ headless: true });
const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: "Asia/Kolkata" });
const page = await desktop.newPage();
let activePage = page;
page.setDefaultTimeout(40000);
page.setDefaultNavigationTimeout(180000);
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

async function open(path) {
  await page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded" });
}

async function shot(name, target = page) {
  await target.locator("body").evaluate((element) => document.fonts.ready.then(() => element.clientWidth));
  assert(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} has horizontal page overflow`);
  await target.screenshot({ path: `${output}/${name}.png`, fullPage: true, animations: "disabled" });
  console.log(`Captured ${name}`);
}

async function documentResponse(href, target = page) {
  assert(href);
  const response = await target.request.get(new URL(href, base).href, { timeout: 180000 });
  assert.equal(response.status(), 200, `PDF ${href} ${response.status() === 200 ? "" : await response.text()}`);
  assert.equal((await response.body()).subarray(0, 5).toString(), "%PDF-");
}

async function signIn(target, dealer = false) {
  await target.goto(new URL("/login", base).href, { waitUntil: "domcontentloaded" });
  await target.waitForLoadState("networkidle", { timeout: 60000 });
  await target.getByLabel("Email", { exact: true }).fill(dealer ? "dealer-demo@example.test" : "sales-demo@example.test");
  await target.getByLabel("Password", { exact: true }).fill(dealer ? "SyntheticDealer2026!" : "SyntheticSales2026!");
  await target.getByRole("button", { name: "Login", exact: true }).click();
  await target.waitForURL(/\/dashboard(?:\?.*)?$/, { waitUntil: "commit", timeout: 180000 });
}

async function approveCurrentQuote(target) {
  const transitions = ["internal_review", "approved_for_sending", "sent", "customer_approved"];
  for (const [index, status] of transitions.entries()) {
    const select = target.getByLabel("Quick status");
    if (!(await select.locator(`option[value="${status}"]`).count())) continue;
    await select.selectOption(status);
    await target.getByRole("button", { name: "Update Quote Status", exact: true }).click();
    if (index < transitions.length - 1) {
      await expect(select.locator(`option[value="${transitions[index + 1]}"]`)).toHaveCount(1, { timeout: 20000 });
    }
  }
}

try {
  const step = process.env.EOS_DEMAND_STEP;
  await signIn(page, step === "dealer" || step === "dealer-order");

  if (!step || step === "quote") {
    await open(`/crm?opportunity=${id(9)}`);
    await page.getByRole("link", { name: "Prepare quotation" }).click();
    await expect(page.getByText("CRM opportunity", { exact: false })).toBeVisible();
    await page.getByRole("combobox", { name: "Search aluminium profile by code or name" }).fill("OM-2045");
    await page.getByRole("option", { name: /OM-2045.*Sliding track/ }).click();
    await page.getByLabel("Qty pcs", { exact: true }).fill("250");
    await page.getByLabel("Length m", { exact: true }).fill("6");
    await page.getByRole("button", { name: "Apply approved rates", exact: true }).click();
    await expect(page.getByText(/Applied approved rates|Lines already use the approved rates/)).toBeVisible();
    await page.getByRole("button", { name: "Apply today's metal reference" }).click();
    await expect(page.getByText(/Demo domestic billet index/)).toBeVisible();
    await page.getByRole("button", { name: "Save quote", exact: true }).click();
    await page.waitForURL(/\/quotes\/[a-f0-9-]{36}$/, { timeout: 50000 });
    await expect(page.getByText(/Metal reference.*Demo domestic billet index/)).toBeVisible();
    await documentResponse(await page.getByRole("link", { name: "PDF", exact: true }).getAttribute("href"));
    await shot("01-quotation-reference");
    await page.getByRole("link", { name: /CRM.*Warehouse sliding tracks/ }).click();
    await expect(page.getByRole("link", { name: /Rev 1/ })).toBeVisible();
    await shot("02-crm-quote-lineage");
  }

  if (!step || step === "forecast") {
    await open("/insights/order-book");
    await expect(page.getByRole("heading", { name: "Weighted pipeline", exact: true })).toBeVisible();
    await expect(page.getByText("1 CRM", { exact: true })).toBeVisible();
    await shot("03-order-book-and-forecast");
  }

  if (step === "convert") {
    await open(`/crm?opportunity=${id(9)}`);
    const quotation = page.getByRole("link", { name: /Rev 1/ });
    const quoteHref = await quotation.getAttribute("href");
    assert(quoteHref);
    await quotation.click();
    await page.waitForLoadState("networkidle", { timeout: 60000 });
    await approveCurrentQuote(page);
    if (!(await page.getByText(/Win reason/).count())) {
      await page.getByRole("link", { name: "Review & Create Order" }).click();
      await page.getByRole("button", { name: "Create Order", exact: true }).click();
      await page.waitForURL(/\/orders\/[a-f0-9-]{36}(?:\?.*)?$/, { waitUntil: "commit", timeout: 180000 });
      await open(quoteHref);
    }
    const win = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: /^Win reason/ }) });
    await win.locator("summary").click();
    await win.getByRole("combobox", { name: "Win reason" }).selectOption("lead_time");
    await page.getByLabel("Customer or salesperson evidence").fill("Accepted the delivery slot in the confirmed order.");
    await page.getByRole("button", { name: "Save win reason" }).click();
    await expect(page.getByText("Win reason recorded.")).toBeVisible();
    await open("/quotes/outcomes");
    await expect(page.getByRole("row").filter({ hasText: "Sales Demo Owner" })).toContainText(/lead time/i);
    await shot("11-monthly-quote-outcomes");
    await open(`/crm?opportunity=${id(9)}`);
    await expect(page.getByRole("row").filter({ hasText: "Warehouse sliding tracks" })).toContainText(/won/i);
    await shot("12-crm-converted-order");
    await open("/insights/order-book");
    await expect(page.getByRole("heading", { name: "Weighted pipeline", exact: true })).toBeVisible();
    await expect(page.getByText("1 CRM", { exact: true })).toHaveCount(0);
  }

  if (!step || step === "metal") {
    await open("/insights/metal-exposure");
    await expect(page.getByText("Net open position", { exact: true })).toBeVisible();
    await page.getByRole("row").filter({ hasText: "DEMO-METAL-601" }).getByRole("button", { name: "Book metal" }).click();
    await page.getByLabel("Quantity kg").fill("400");
    await page.getByLabel(/Rate .*kg/).fill("247");
    await page.getByLabel("Supplier and reference").fill("Demo supplier booking DEMO-BK-27");
    await page.getByRole("button", { name: "Record booking", exact: true }).click();
    await expect(page.getByText("Booking recorded.")).toBeVisible();
    await expect(page.getByText("Demo supplier booking DEMO-BK-27").first()).toBeVisible();
    await shot("04-metal-position-and-booking");
  }

  if (!step || step === "configuration") {
    await open(`/systems-configurator/templates/${id(12)}/formula`);
    await expect(page.getByRole("heading", { name: "Engineering sign-off · Formula v3" })).toBeVisible();
    if (!(await page.getByText("DEMO-3T-DWG Rev C", { exact: true }).isVisible())) {
      await page.getByLabel("Drawing number and revision").fill("DEMO-3T-DWG Rev C");
      await page.getByLabel("Golden sample reference").fill("DEMO-SAMPLE 1400 x 1200");
      for (const label of ["Profile deductions", "Glass clearances", "Hardware quantities", "Gasket quantities"]) await page.getByLabel(label).check();
      await page.getByLabel("Verification note").fill("Synthetic dimensional and material checks for browser acceptance.");
      await page.getByRole("button", { name: "Record engineering sign-off" }).click();
      await expect(page.getByText("DEMO-3T-DWG Rev C", { exact: true })).toBeVisible();
    }
    await shot("05-engineering-signoff");
    await open(`/systems-configurator/projects/${id(13)}`);
    await page.getByRole("button", { name: "Optimize", exact: true }).click();
    await documentResponse(await page.getByRole("link", { name: "Shop drawing and production sheet" }).getAttribute("href"));
    await open(`/systems-configurator/projects/${id(13)}/optimization`);
    await expect(page.getByText(/Offcut REM-2045-16/).first()).toBeVisible();
    await shot("06-cut-plan-with-offcuts");
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Kolkata", storageState: await desktop.storageState() });
    const mobile = await phone.newPage();
    await mobile.goto(new URL(`/systems-configurator/projects/${id(13)}/optimization`, base).href, { timeout: 60000 });
    await expect(mobile.getByText(/Offcut REM-2045-16/).first()).toBeVisible();
    await shot("07-cut-plan-mobile", mobile);
    await phone.close();
  }

  if (!step || step === "counter") {
    await open("/quotes/counter-sales");
    await page.waitForLoadState("networkidle", { timeout: 60000 });
    await page.getByRole("combobox", { name: "Counter customer" }).fill("Sahyadri");
    await page.getByRole("option", { name: "Sahyadri Fabricators" }).click();
    await page.getByRole("button", { name: "Select bundle STOCK-2045-A" }).click();
    await page.getByLabel(/Discount %/).fill("2");
    await page.getByRole("button", { name: "Review price" }).click();
    await expect(page.getByText("Net price", { exact: true })).toBeVisible();
    await page.getByLabel("Pickup vehicle").fill("MH12AB1234");
    await shot("08-counter-sale-review");
    await page.getByRole("button", { name: "Post sale, invoice and gate pass" }).click();
    await expect(page.getByText("Sale posted. Stock issued and gate exit recorded.")).toBeVisible();
    await documentResponse(await page.getByRole("link", { name: "Invoice PDF" }).getAttribute("href"));
    await documentResponse(await page.getByRole("link", { name: "Gate pass PDF" }).getAttribute("href"));
    await expect(page.getByRole("button", { name: "Select bundle STOCK-2045-A" })).toHaveCount(0);
    await shot("09-counter-sale-invoice-and-gate-pass");
  }
  if (step === "dealer") {
    await open("/portal/configurator");
    await expect(page.getByRole("heading", { name: "Dealer system projects" })).toBeVisible();
    const project = page.getByRole("listitem").filter({ has: page.getByText(dealerProjectName, { exact: true }) });
    if (!(await project.count())) {
      const newProject = page.locator("details").filter({ hasText: "New project" }).first();
      if (!(await newProject.getByRole("button", { name: "Save project", exact: true }).isVisible())) await newProject.getByText("New project", { exact: true }).click();
      await newProject.getByLabel("Project name").fill(dealerProjectName);
      await newProject.getByLabel("System template").selectOption(id(12));
      await newProject.getByLabel("Width mm").fill("1400");
      await newProject.getByLabel("Height mm").fill("1200");
      await newProject.getByLabel("Quantity").fill("3");
      await newProject.getByRole("button", { name: "Save project", exact: true }).click();
      await expect(page.getByText("Project saved for the factory to review and price.")).toBeVisible();
    }
    await project.getByText("Edit project", { exact: true }).click();
    await project.getByLabel("Width mm").fill("1500");
    await project.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(project.getByText(/1500 × 1200 mm · 3 pcs/)).toBeVisible();
    await shot("10-dealer-project-revision");
  }
  if (step === "dealer-handoff" || step === "dealer-quote") {
    const configuration = process.env.EOS_DEALER_CONFIGURATION;
    assert.match(configuration ?? "", /^[a-f0-9-]{36}$/);
    await open(`/systems-configurator/projects/${configuration}`);
    const quote = page.getByRole("link", { name: "View Quote", exact: true });
    const generate = page.getByRole("button", { name: "Generate Quote", exact: true });
    await expect(quote.or(generate)).toBeVisible({ timeout: 60000 });
    if (await quote.isVisible()) {
      await open(await quote.getAttribute("href"));
    } else {
      if (!(await generate.isEnabled())) await page.getByRole("button", { name: "Calculate", exact: true }).click();
      await expect(generate).toBeEnabled({ timeout: 60000 });
      await generate.click();
    }
    await page.waitForURL(/\/quotes\/[a-f0-9-]{36}$/, { timeout: 90000 });
    await page.waitForLoadState("networkidle", { timeout: 60000 });
    await approveCurrentQuote(page);
    await expect(page.getByRole("link", { name: "Review & Create Order" })).toBeVisible({ timeout: 45000 });
  }

  if (step === "dealer-handoff" || step === "dealer-order") {
    let portal = page;
    if (step === "dealer-handoff") {
      const dealer = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: "Asia/Kolkata" });
      portal = await dealer.newPage();
      activePage = portal;
      portal.setDefaultTimeout(40000);
      portal.setDefaultNavigationTimeout(180000);
      portal.on("pageerror", (error) => pageErrors.push(error.message));
      await signIn(portal, true);
    }
    const portalUrl = new URL("/portal/configurator", base).href;
    await portal.goto(portalUrl, { waitUntil: "domcontentloaded" });
    await expect(portal.getByRole("heading", { name: "Dealer system projects" })).toBeVisible({ timeout: 45000 });
    const project = portal.getByRole("listitem").filter({ has: portal.getByText(dealerProjectName, { exact: true }) });
    await documentResponse(await project.getByRole("link", { name: "Quotation PDF" }).getAttribute("href"), portal);
    const posted = project.getByText(/^Order O-/);
    if (!(await posted.count())) {
      await project.getByRole("link", { name: "Create order from quote" }).click();
      await expect(portal.getByRole("heading", { name: "Create Dealer Order From Quote" })).toBeVisible({ timeout: 60000 });
      const createOrder = portal.getByRole("button", { name: /^Create Order$/i });
      await expect(createOrder).toBeEnabled({ timeout: 45000 });
      await createOrder.click();
      await portal.waitForURL(/\/dealer-orders\/quote-orders\/[a-f0-9-]{36}/, { timeout: 90000 });
      await portal.goto(portalUrl);
    }
    await expect(posted).toBeVisible();
    await shot("13-dealer-project-order", portal);
  }
  assert.deepEqual(pageErrors, []);
} catch (error) {
  console.error(await activePage.title(), new URL(activePage.url()).pathname, (await activePage.locator("body").innerText()).slice(-2500));
  throw error;
} finally {
  await browser.close();
}
