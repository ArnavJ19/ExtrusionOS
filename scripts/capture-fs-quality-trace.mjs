import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, expect as playwrightExpect } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { createServerClient } from "@supabase/ssr";

const base = new URL(process.env.EOS_QUALITY_BASE ?? "http://localhost:3162");
assert.match(base.hostname, /^(127\.0\.0\.1|localhost)$/, "Use the disposable localhost project.");
const output = "docs/evidence/FS_QUALITY_TRACE";
const id = n => `92000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const expect = playwrightExpect.configure({ timeout: 45000 });
const trace = "/quality/trace";
const errors = [];
mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ headless: true });
async function open(page, path) {
  const response = await page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded", timeout: 180000 });
  assert(response?.ok(), `${path} returned ${response?.status()}`);
}

async function signIn(role, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 930 }, timezoneId: "Asia/Kolkata" });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on("pageerror", error => errors.push(error.message));
  const email = `trace-${role}@example.test`;
  const password = "QualitySynthetic2026!";
  if (process.env.EOS_QUALITY_PUBLISHABLE_KEY) {
    const supabase = new URL(process.env.EOS_QUALITY_SUPABASE_URL ?? "http://127.0.0.1:56457");
    assert.match(supabase.hostname, /^(127\.0\.0\.1|localhost)$/);
    const cookies = new Map();
    const client = createServerClient(supabase.origin, process.env.EOS_QUALITY_PUBLISHABLE_KEY, { cookies: {
      getAll: () => [...cookies.values()],
      setAll: (changes) => changes.forEach(change => cookies.set(change.name, change)),
    } });
    const { error } = await client.auth.signInWithPassword({ email, password });
    assert.equal(error, null);
    await context.addCookies([...cookies.values()].filter(cookie => cookie.value).map(({ name, value }) => ({
      name, value, url: base.origin,
    })));
  } else {
    await open(page, "/login");
    await page.waitForLoadState("networkidle", { timeout: 90000 });
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Login", exact: true }).click();
    await page.waitForURL(/\/dashboard(?:\?.*)?$/, { waitUntil: "domcontentloaded", timeout: 180000 });
  }
  return page;
}

async function shot(page, name, section) {
  const bounds = await page.evaluate(async () => {
    await document.fonts.ready;
    return [document.documentElement.scrollWidth, innerWidth];
  });
  assert(bounds[0] <= bounds[1], `${name} overflows the viewport: ${bounds.join("/")}`);
  const options = { path: `${output}/${name}.png`, animations: "disabled" };
  if (section) {
    await expect(section).toBeVisible();
    await section.screenshot(options);
  } else {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot(options);
  }
  console.log(`Captured ${name}`);
}

async function pdf(page, url, status = 200) {
  const response = await page.request.get(new URL(url, base).href, { timeout: 90000, maxRedirects: 0 });
  assert.equal(response.status(), status, `${url}: ${response.status()}`);
  if (status === 200) {
    assert.match(response.headers()["content-type"], /^application\/pdf/);
    assert((await PDFDocument.load(await response.body())).getPageCount() >= 1);
  }
}

try {
  const page = await signIn("owner");
  const stage = process.env.EOS_QUALITY_STAGE;
  if (stage === "drawings") {
    await open(page, `${trace}?view=drawing&id=${id(61)}`);
    await expect(page.getByText(/Superseded · Effective/)).toBeVisible();
    await pdf(page, `/api/pdf/quality-trace/${id(25)}?kind=drawing`);
    await pdf(page, `/api/pdf/quality-trace/${id(61)}?kind=drawing`);
    await shot(page, "11-superseded-drawing");
    const other = await signIn("other");
    await pdf(other, `/api/pdf/quality-trace/${id(61)}?kind=drawing`, 404);
  } else if (stage === "shared") {
    await open(page, `/production/${id(81)}/lines`);
    await expect(page.getByRole("heading", { name: "Production order lines", exact: true })).toBeVisible();
    await expect(page.getByText("50.000 kg planned · 40.000 kg measured", { exact: true })).toBeVisible();
    await expect(page.getByText("70.000 kg planned · 60.000 kg measured", { exact: true })).toBeVisible();
    await shot(page, "12-shared-production-lines");
    await open(page, `/dispatches/new?order_id=${id(20)}`);
    const source = page.getByPlaceholder("Select production job or stock batch", { exact: true }).first();
    await expect(source).toBeEnabled();
    await source.evaluate(element => element.scrollIntoView({ block: "center" }));
    await source.fill("EX-SHARED-081");
    const options = page.getByRole("listbox", { name: "Select production job or stock batch options" });
    await expect(options.getByRole("option", { name: /EX-SHARED-081.*phase 2/ })).toBeVisible();
    await shot(page, "13-shared-dispatch-source", options);
  } else if (stage === "photos") {
    await open(page, `/production/finishing/${id(34)}`);
    await page.getByLabel("Approved document photo").selectOption(id(63));
    await page.getByRole("button", { name: "Attach approved photo", exact: true }).click();
    const image = page.getByRole("link", { name: "Open approved shade photo" });
    await expect(image).toBeVisible();
    const path = await image.getAttribute("href");
    assert(path);
    const response = await page.request.get(new URL(path, base).href);
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-type"], /^image\/png/);
    await shot(page, "14-approved-shade-evidence", page.getByRole("heading", { name: "Approved shade panels" }).locator("../.."));
    const other = await signIn("other");
    assert.equal((await other.request.get(new URL(path, base).href)).status(), 404);
  } else if (stage === "qr") {
    await open(page, trace);
    await page.getByLabel("Scan or enter an identifier").fill(`EO2:dispatch_package:${id(47)}:synthetic-042`);
    await page.getByRole("button", { name: "Trace material", exact: true }).click();
    await expect(page.getByRole("heading", { name: "BN-042-A", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "HT-6063-042", exact: true })).toBeVisible();
    await shot(page, "15-scanned-packed-bundle");
  } else if (stage === "calliper") {
    const tablet = await signIn("quality", 820);
    await open(tablet, `/quality/${id(91)}`);
    await tablet.waitForLoadState("networkidle", { timeout: 90000 });
    const panel = tablet.locator("#inspection-results");
    await panel.getByRole("checkbox", { name: "Use Bluetooth calliper" }).check();
    await expect(panel.getByText(/Pair the calliper in keyboard mode/)).toBeVisible();
    const dimension = panel.getByRole("textbox", { name: "Measured Flange width" });
    await dimension.focus();
    await tablet.keyboard.type("32,10 mm");
    await tablet.keyboard.press("Enter");
    await expect(dimension).toHaveValue("32.10");
    await expect(panel.getByText("Proposed observation would pass")).toBeVisible();
    await shot(tablet, "16-tablet-calliper-reading", panel);
    await panel.getByRole("button", { name: "Review observations", exact: true }).click();
    await expect(panel.getByText(/32\.1 mm.*saved:/)).toBeVisible();
    await panel.getByRole("button", { name: "Confirm and save observations" }).click();
    await expect(panel.getByText("Saved: 32.1 mm", { exact: true })).toBeVisible();
  } else if (stage === "links") {
    await open(page, `${trace}?q=INV-TRACE-042&kind=invoice`);
    await shot(page, "10-keyed-material-path", page.getByRole("heading", { name: "Material and document links" }).locator("../.."));
  } else if (stage !== "retained") {
    await open(page, trace);
    await page.getByLabel("Scan or enter an identifier").fill("EOS:INVOICE:INV-TRACE-042");
    await page.getByRole("button", { name: "Trace material", exact: true }).click();
    await expect(page.getByRole("heading", { name: "INV-TRACE-042" })).toBeVisible();
    await expect(page.getByText("1 of 1 packed bundles", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "HT-6063-042", exact: true })).toBeVisible();
    await shot(page, "01-invoice-to-heat");
    await shot(page, "10-keyed-material-path", page.getByRole("heading", { name: "Material and document links" }).locator("../.."));
    await open(page, `${trace}?q=DSP-042&kind=dispatch`);
    await expect(page.getByRole("link", { name: "Mill test certificate", exact: true })).toBeVisible();
    await pdf(page, `/api/pdf/quality-trace/${id(45)}`);
    await pdf(page, `/api/pdf/quality-trace/${id(45)}?kind=certificate`);
    await shot(page, "02-dispatch-documents");
    await open(page, `/quality/plans/${id(26)}`);
    await expect(page.getByText("Flange width", { exact: false })).toBeVisible();
    await expect(page.getByText("Customer drawing DRW-2045 R04", { exact: false })).toBeVisible();
    await shot(page, "03-approved-inspection-plan");
    await page.getByRole("link", { name: "Open drawing revision and affected work" }).click();
    await expect(page.getByRole("heading", { name: "DRW-2045 / R04" })).toBeVisible();
    await expect(page.getByRole("link", { name: "DIE-2045", exact: true })).toBeVisible();
    await shot(page, "04-drawing-impact");
    await open(page, `${trace}?view=custody`);
    await expect(page.getByRole("heading", { name: "Job-work challans" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "50.000 kg", exact: true }).first()).toBeVisible();
    await page.getByLabel("Return days", { exact: true }).fill("30");
    await page.getByLabel("Warning days", { exact: true }).fill("7");
    await page.getByLabel("Approval reference", { exact: true }).fill("Synthetic finance approval Q-042");
    await page.getByRole("button", { name: "Save return window", exact: true }).click();
    await expect(page.getByText(/Current window is 30 days/)).toBeVisible();
    await pdf(page, `/api/pdf/quality-trace/${id(35)}?kind=challan`);
    await shot(page, "05-vendor-custody");
    const other = await signIn("other", 390);
    await open(other, `${trace}?q=INV-TRACE-042&kind=invoice`);
    await expect(other.getByRole("heading", { name: "No matching trace" })).toBeVisible();
    await pdf(other, `/api/pdf/quality-trace/${id(45)}`, 404);
  } else {
    await open(page, `${trace}?view=recalls`);
    await page.getByRole("link", { name: "HT-6063-042", exact: true }).click();
    await expect(page.getByText(/Affected invoices: INV-TRACE-042/)).toBeVisible();
    await expect(page.getByRole("link", { name: "BN-042-B", exact: true })).toBeVisible();
    await shot(page, "06-recall-containment");
    const recallUrl = page.url();
    const mobile = await signIn("quality", 390);
    await open(mobile, recallUrl);
    await expect(mobile.getByRole("heading", { name: "HT-6063-042", exact: true })).toBeVisible();
    await shot(mobile, "07-recall-mobile");
    await open(page, `${trace}?view=health`);
    await expect(page.getByRole("heading", { name: "Nightly connection checks" })).toBeVisible();
    await expect(page.getByText("100%", { exact: true })).toBeVisible();
    await shot(page, "08-nightly-data-health");
    await open(page, `${trace}?view=rework`);
    await expect(page.getByText(/Coating nozzle changed during powder application/)).toBeVisible();
    await shot(page, "09-rework-by-cause");
    await pdf(page, `/api/pdf/quality-trace/${id(45)}?kind=certificate`, 409);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
