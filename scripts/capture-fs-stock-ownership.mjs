import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, expect as playwrightExpect } from "@playwright/test";

const base = new URL(process.env.EOS_STOCK_BASE ?? "http://127.0.0.1:3151");
assert.match(base.hostname, /^(127\.0\.0\.1|localhost)$/, "Use the disposable localhost project.");
const output = "docs/evidence/FS_STOCK_OWNERSHIP";
const id = n => `91000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const expect = playwrightExpect.configure({ timeout: 40000 });
const warehouse = "/inventory/warehouse";
const errors = [];

async function open(page, path) {
  const response = await page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded", timeout: 180000 });
  assert(response?.ok(), `${path} returned ${response?.status()}`);
}

async function signIn(role, width) {
  const context = await browser.newContext({ viewport: { width, height: 930 }, timezoneId: "Asia/Kolkata" });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("pageerror", error => errors.push(error.message));
  await open(page, "/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Email", { exact: true }).fill(`stock-${role}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("StockSynthetic2026!");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await page.waitForURL(/\/dashboard(?:\?.*)?$/, { waitUntil: "domcontentloaded", timeout: 180000 });
  return page;
}

async function screenshot(page, name, section) {
  await page.waitForLoadState("networkidle", { timeout: 40000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} overflows the viewport`);
  const options = { path: `${output}/${name}.png`, animations: "disabled" };
  if (section) {
    await expect(section).toBeVisible();
    await section.screenshot(options);
  } else {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ ...options, fullPage: true });
  }
  console.log(`Captured ${name}`);
}

try {
  const page = await signIn("owner", 1440);
  const step = process.env.EOS_STOCK_SCREEN;
  if (!step || step === "warehouse") {
    await open(page, warehouse);
    await page.waitForLoadState("networkidle", { timeout: 40000 });
    await expect(page.getByRole("heading", { name: "Stock ageing" })).toBeVisible();
    const move = page.locator("details").filter({ has: page.getByText("Put away or pick BND-2045-A", { exact: true }) });
    await expect(move).toBeVisible();
    const bundle = page.getByRole("listitem").filter({ has: move });
    if (await bundle.getByText(/Rack A-01 ·/).count()) {
      await expect(move.locator("fieldset")).toBeEnabled();
      await move.locator("summary").click();
      await move.getByLabel("Destination rack code").fill("EOS-RACK:A-02");
      await move.getByRole("button", { name: "Record movement" }).click();
      await expect(page.getByText("Putaway recorded", { exact: true })).toBeVisible();
    }
    await expect(bundle).toContainText("Rack A-02");
    await expect(bundle).toContainText("58.25 kg");
    await expect(bundle).toContainText("57 kg theoretical");
    await screenshot(page, "01-warehouse-map");
    await open(page, `${warehouse}?view=ledger&q=BND-2045-A`);
    await page.getByRole("link", { name: "BND-2045-A", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Posted movements" })).toBeVisible();
    await expect(page.getByText("transfer out", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("transfer in", { exact: true }).first()).toBeVisible();
    await screenshot(page, "02-rack-movement-ledger");
  }
  if (!step || step === "counts") {
    await open(page, `${warehouse}?view=counts`);
    await expect(page.getByRole("heading", { name: "Schedule blind rack counts" })).toBeVisible();
    const link = page.getByRole("link", { name: "Open blind count" }).first();
    if (!(await link.count())) {
      await page.getByRole("combobox", { name: "Rack", exact: true }).selectOption(id(21));
      await page.getByRole("button", { name: "Save count schedule" }).click();
      await expect(page.getByText("Count schedule saved", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Open due counts" }).click();
    }
    await expect(link).toBeVisible();
    const countUrl = await link.getAttribute("href");
    assert(countUrl);
    await screenshot(page, "03-count-schedule");
    const phone = await signIn("stores", 390);
    await open(phone, countUrl);
    await expect(phone.getByRole("heading", { name: "Count lines" })).toBeVisible();
    await expect(phone.getByRole("heading", { name: "Count lines" }).locator("..")).not.toContainText("58.25 kg");
    await screenshot(phone, "04-blind-count-mobile");
  }
  if (!step || step === "billets") {
    await open(page, `${warehouse}?view=billets`);
    await expect(page.getByRole("heading", { name: "Legacy billet lots" })).toBeVisible();
    const reconcile = page.getByText("Reconcile LEGACY-HEAT-6", { exact: true });
    if (await reconcile.count()) {
      await reconcile.click();
      await page.getByLabel("Physical lot number").fill("HEAT-6063-06");
      await page.getByLabel("Reconciliation evidence").fill("Synthetic count sheet: two 41 kg billets.");
      await page.getByRole("button", { name: "Link counted lot" }).click();
    }
    await expect(page.getByText("82 kg", { exact: true }).nth(1)).toBeVisible();
    await screenshot(page, "05-counted-billet-identity");
  }
  if (!step || step === "offcuts") {
    await open(page, "/dealer-inventory/short-lengths");
    await expect(page.getByRole("heading", { name: "Short lengths and clearance" })).toBeVisible();
    await page.getByText("Approve a clearance price", { exact: true }).click();
    await page.getByLabel("Profile", { exact: true }).selectOption(id(24));
    await page.getByLabel("INR per actual kg").fill("165");
    await page.getByLabel("Pricing evidence").fill("Synthetic approval for release of short lengths.");
    await page.getByRole("button", { name: "Approve rate" }).click();
    await expect(page.getByText("Clearance rate approved.", { exact: true })).toBeVisible();
    await expect(page.getByText("1 free piece × 1.55 m", { exact: true })).toBeVisible();
    await screenshot(page, "06-short-length-prices");
  }
  if (!step || step === "customer") {
    await open(page, `/tasks/specialist/tolling/${id(10)}`);
    const documents = page.getByRole("heading", { name: "Customer metal documents" }).locator("..");
    await expect(documents).toBeVisible();
    const submit = documents.getByRole("button", { name: "Record profile return" });
    if (await submit.count()) {
      await documents.getByLabel("Order job").selectOption(id(44));
      await documents.getByLabel("Weighed profile kg").fill("58");
      await documents.getByLabel("Job-work challan reference").fill("JOBWORK-OUT-041");
      await submit.click();
      await expect(documents).toContainText("Profiles returned");
      await expect(documents).toContainText("58 kg");
    }
    await expect(documents).toContainText("36 kg");
    const pdf = await page.request.get(new URL(`/api/pdf/customer-metal/${id(10)}`, base).href, { timeout: 180000 });
    assert.equal(pdf.status(), 200);
    assert.equal((await pdf.body()).subarray(0, 5).toString(), "%PDF-");
    await screenshot(page, "07-customer-metal-after-return", documents);
  }
  if (step === "connected") {
    await open(page, `/tasks/specialist/transfers/${id(88)}`);
    const transfer = page.getByRole("heading", { name: "Inter-site transfer document" }).locator("../..");
    await expect(transfer).toBeVisible();
    await expect(page.getByText(/DC-VERIFY-041/)).toBeVisible();
    await expect(page.getByText(/available · Depot Rack N-01/).first()).toBeVisible();
    await screenshot(page, "08-inter-site-transfer-received", transfer);
    const invoice = process.env.EOS_STOCK_WEIGHT_INVOICE;
    assert.match(invoice ?? "", /^[0-9a-f-]{36}$/);
    await open(page, `/invoices/${invoice}`);
    const weights = page.getByRole("heading", { name: "Invoice weight evidence" }).locator("..");
    await expect(weights).toContainText("58.25 kg");
    await expect(weights).toContainText("57 kg");
    await screenshot(page, "09-theoretical-weight-invoice", weights);
    await open(page, `/dispatches/${id(93)}`);
    const conversion = page.getByRole("heading", { name: "Job-work conversion billing" }).locator("..");
    await expect(conversion).toContainText("JOBWORK-OUT-041");
    await expect(conversion).toContainText("58 kg");
    await screenshot(page, "10-conversion-billing-approval", conversion);
    await open(page, `${warehouse}?view=packaging`);
    await expect(page.getByRole("table", { name: "Packaging and inventory reconciliation" })).toBeVisible();
    await expect(page.getByText("240 m", { exact: true })).toHaveCount(2);
    await screenshot(page, "11-packaging-reconciliation");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
