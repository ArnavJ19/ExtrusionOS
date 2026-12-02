import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { createCustomerServiceFixture, createServiceSamplePdf, serviceIds as i } from "./lib/customer-service-fixture.mjs";
import { startCustomerServiceHttpFixture } from "./lib/customer-service-http-fixture.mjs";

const evidence = resolve(process.env.EXTRUSIONOS_CUSTOMER_SERVICE_EVIDENCE ?? "docs/evidence/FS_CUSTOMER_SERVICE");
const browserPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
  (!existsSync(chromium.executablePath()) && existsSync("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
    ? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" : undefined);
const samplePdf = { name: "pilot-evidence.pdf", mimeType: "application/pdf", buffer: await createServiceSamplePdf() };
const samplePhoto = { name: "sample.png", mimeType: "image/png", buffer: Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/e/oAAAAASUVORK5CYII=", "base64") };
const screenshot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true,
  animations: "disabled", caret: "initial", style: "nextjs-portal { visibility: hidden }" });
async function follow(session, link) {
  const href = await link.getAttribute("href");
  assert.ok(href?.startsWith("/"));
  const response = await session.context.request.get(href, { maxRedirects: 0, timeout: 60000 });
  assert.equal(response.status(), 200, `Page ${href} returned ${response.status()} ${response.headers().location ?? ""}`);
  const previous = session.page;
  session.page = await session.newPage();
  await session.page.goto(href, { waitUntil: "domcontentloaded", timeout: 60000 });
  await previous.close();
}

let fixture, app, browser;
try {
  fixture = await createCustomerServiceFixture();
  app = await startCustomerServiceHttpFixture(fixture);
  browser = await chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : {}) });
  mkdirSync(evidence, { recursive: true });
  const pageErrors = [];
  const session = async (actor, viewport = { width: 1440, height: 1000 }) => {
    const context = await browser.newContext({ viewport, acceptDownloads: true, serviceWorkers: "block", baseURL: app.base });
    await context.route("**/*", route => {
      const request = route.request();
      if (new URL(request.url()).origin === app.base) return route.continue();
      if (request.isNavigationRequest()) process.stderr.write(`Blocked a synthetic browser navigation outside the fixture origin: ${new URL(request.url()).origin}\n`);
      return route.abort();
    });
    await app.signIn(context, actor);
    async function newPage() {
      const page = await context.newPage();
      page.on("pageerror", error => pageErrors.push(error.message));
      return page;
    }
    return { context, page: await newPage(), newPage };
  };
  const status = async (page, message) => {
    try {
      await expect(page.getByRole("status").filter({ hasText: message })).toBeVisible({ timeout: 15000 });
    } catch (error) {
      process.stderr.write(`Visible form responses: ${(await page.getByRole("status").allTextContents()).filter(Boolean).join(" | ")}\n`);
      throw error;
    }
  };

  const dealer = await session(i.dealerAdmin);
  await dealer.page.goto("/portal/dealer");
  await expect(dealer.page.getByRole("heading", { name: "Dealer stock and orders" })).toBeVisible();
  const frame = dealer.page.getByRole("row").filter({ hasText: "OM-450" });
  await expect(frame.getByText("820 kg")).toBeVisible();
  await expect(frame.getByText("130 kg")).toBeVisible();
  await frame.getByRole("button", { name: "Save", exact: true }).click();
  await status(dealer.page, "Favourites updated.");
  await dealer.page.getByLabel("Order kg for OM-450").fill("120");
  await dealer.page.getByRole("button", { name: "Submit dealer order" }).click();
  await status(dealer.page, "Dealer order submitted for factory review.");
  await expect(dealer.page.getByText(/1.5% quantity discount/)).toBeVisible();
  await screenshot(dealer.page, "01-dealer-catalogue");
  console.log("FS-23: live dealer forms submitted a priced dealer order");

  const customer = await session(i.buyer);
  const home = await customer.page.goto("/dashboard");
  assert.equal(home?.status(), 200);
  await expect(customer.page.getByRole("heading", { name: "Your orders" })).toBeVisible();
  await follow(customer, customer.page.getByRole("link", { name: "SO-260348", exact: true }));
  await expect(customer.page.getByText("DS-260192", { exact: true })).toBeVisible({ timeout: 15000 });
  const drawing = customer.page.locator("article").filter({ hasText: "45 mm frame drawing" });
  await expect(drawing.getByRole("button", { name: "Record decision" })).toBeEnabled({ timeout: 20000 });
  await drawing.getByLabel("Decision").selectOption("approved");
  await drawing.getByRole("button", { name: "Record decision" }).click();
  await expect(drawing.getByText("approved", { exact: true })).toBeVisible({ timeout: 15000 });
  await customer.page.getByLabel("Changes for this order").fill("Repeat the frame section with updated delivery dates.");
  await customer.page.getByRole("button", { name: "Request reorder" }).click();
  await status(customer.page, "Your reorder request is with the sales team.");
  await customer.page.getByLabel("What happened?").fill("Protective wrapping was torn on the delivered frame bundle.");
  await customer.page.getByLabel(/Photos \(up to 3/).setInputFiles(samplePhoto);
  await customer.page.getByRole("button", { name: "Submit complaint" }).click();
  await status(customer.page, "Quality received your complaint and opened an NCR.");
  await expect(customer.page.getByText(/^NCR-/, { exact: false }).first()).toBeVisible();

  const invoiceLink = await customer.page.getByRole("link", { name: "Invoice INV-260782" }).getAttribute("href");
  const invoice = await customer.context.request.get(invoiceLink);
  assert.equal(invoice.status(), 200, await invoice.text().then(t => t.slice(0, 200)));
  assert.match(invoice.headers()["content-type"], /application\/pdf/);
  assert.match((await invoice.body()).subarray(0, 7).toString(), /%PDF-/);
  const packLink = await customer.page.getByRole("link", { name: "Packing list DS-260192" }).getAttribute("href");
  const pack = await customer.context.request.get(packLink);
  assert.equal(pack.status(), 200);
  assert.match(await pack.text(), /BDL-0701/);
  const certificateLink = await customer.page.getByRole("link", { name: "Material test certificate MTC-07" }).getAttribute("href");
  assert.equal((await customer.context.request.get(certificateLink)).status(), 200);
  await screenshot(customer.page, "02-customer-order");
  await follow(customer, customer.page.getByRole("link", { name: "Account statement", exact: true }));
  await expect(customer.page.getByText("Total outstanding")).toBeVisible();
  const statement = await customer.context.request.get(await customer.page.getByRole("link", { name: /Download statement/ }).getAttribute("href"));
  assert.equal(statement.status(), 200);
  assert.match(await statement.text(), /INV-260782/);
  assert.doesNotMatch(await statement.text(), /INV-PRIVATE/);
  const payment = await customer.context.request.get(await customer.page.getByRole("link", { name: "Pay balance" }).getAttribute("href"), { maxRedirects: 0 });
  assert.equal(payment.status(), 303);
  assert.equal(payment.headers().location, "https://checkout.example.test/pay/pilot");
  const unauthorized = await session(i.secondBuyer);
  assert.equal((await unauthorized.context.request.get(certificateLink)).status(), 404);
  assert.equal((await unauthorized.context.request.get(invoiceLink)).status(), 404);
  const phone = await session(i.buyer, { width: 390, height: 844 });
  await phone.page.goto(`/portal/self-service/orders/${i.order}`);
  await expect(phone.page.getByRole("heading", { name: "Order progress" })).toBeVisible();
  assert.equal(await phone.page.locator("body").evaluate(body => body.scrollWidth <= window.innerWidth), true);
  await screenshot(phone.page, "06-customer-mobile");
  console.log("FS-69: approval, reorder, complaint with photo, PDF, packing list and same-customer payment verified");

  const staff = await session(i.owner);
  await staff.page.goto(`/customers/service?order=${i.order}`);
  await expect(staff.page.getByText("Open NCR", { exact: true })).toBeVisible();
  const photo = await staff.context.request.get(await staff.page.getByRole("link", { name: "Photo 1", exact: true }).getAttribute("href"));
  assert.equal(photo.status(), 200);
  assert.ok((await photo.body()).equals(samplePhoto.buffer));
  await staff.page.getByLabel("Closure finding").fill("Confirmed packaging damage and approved replacement wrap.");
  await staff.page.getByRole("button", { name: "Close NCR" }).click();
  await expect(staff.page.getByRole("heading", { name: "Quality complaints" }).locator("../..").getByText("Closed", { exact: true })).toBeVisible();
  await expect(staff.page.getByText(/Asha Sharma/)).toBeVisible();
  await screenshot(staff.page, "07-staff-ncr");

  await fixture.q("select private.fs_compliance_send_reminders($1,$2::date)", [i.company, fixture.today]);
  await staff.page.goto("/compliance/renewals");
  await expect(staff.page.getByText(/30-day threshold/)).toBeVisible();
  await screenshot(staff.page, "03-compliance-renewals");
  await follow(staff, staff.page.getByRole("link", { name: "Weighbridge calibration" }));
  await staff.page.getByLabel("Certificate reference").fill("WB-2027-014");
  await staff.page.getByLabel("Expiry date").fill("2027-12-28");
  await staff.page.getByLabel("Certificate (up to 4 MB)").setInputFiles(samplePdf);
  await staff.page.getByRole("button", { name: "Save new certificate version" }).click();
  await expect(staff.page.getByText("WB-2027-014 · Version 2")).toBeVisible();
  assert.equal(await staff.page.getByRole("link", { name: "Download certificate" }).count(), 2);
  await screenshot(staff.page, "08-certificate-history");
  console.log("FS-32: real renewal alert and two retained private certificate versions");

  const integrationPath = `/customers/service?tab=integrations&customer=${i.customer}`;
  await staff.page.goto(integrationPath);
  await staff.page.getByLabel("Key label").fill("Warehouse pilot");
  const testExpiry = new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);
  await staff.page.getByLabel("Expiry date (IST)").fill(testExpiry);
  await staff.page.getByRole("button", { name: "Create API key" }).click();
  await expect(staff.page.getByLabel("New API key")).toBeVisible();
  const token = await staff.page.getByLabel("New API key").inputValue();
  const auth = { Authorization: `Bearer ${token}` };
  const orderApi = await staff.context.request.get("/api/customer/v1/orders", { headers: auth });
  assert.equal(orderApi.status(), 200);
  assert.deepEqual((await orderApi.json()).items.map(o => o.order_number), ["SO-260348"]);
  assert.equal((await staff.context.request.get(`/api/customer/v1/orders/${i.orderSecond}`, { headers: auth })).status(), 404);
  await staff.page.getByLabel("Customer destination").selectOption("warehouse_receiver");
  await staff.page.getByRole("button", { name: "Subscribe destination" }).click();
  await expect(staff.page.getByLabel("Webhook signing secret")).toBeVisible();
  const secret = await staff.page.getByLabel("Webhook signing secret").inputValue();
  const issued = await fixture.issueInvoice("API-NEW-001");
  process.env.FS_CUSTOMER_WEBHOOK_SIGNING_KEY = "dedicated-synthetic-webhook-signing-key-for-local-tests";
  process.env.FS_CUSTOMER_WEBHOOK_DESTINATIONS = JSON.stringify([{ company: i.company, customer: i.customer,
    label: "warehouse_receiver", url: "https://warehouse.example.test/events" }]);
  const { deliverCustomerWebhooks } = await import("../lib/customer-service/webhooks.ts");
  const delivered = [];
  const webhook = await deliverCustomerWebhooks(createClient(app.dbUrl, app.serviceKey, { auth: { persistSession: false } }),
    async (destination, options) => {
      delivered.push({ destination, options });
      return new Response(null, { status: 204 });
    });
  assert.equal(webhook.delivered, 1, JSON.stringify(webhook));
  assert.equal(delivered.length, 1);
  const [{ destination, options }] = delivered;
  const signed = createHmac("sha256", secret).update(`${options.headers["X-EOS-Timestamp"]}.${options.body}`).digest("hex");
  assert.equal(destination, "https://warehouse.example.test/events");
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers["X-EOS-Signature"], `sha256=${signed}`);
  assert.equal(JSON.parse(options.body).data.invoice_number, issued.invoice_number);
  await staff.page.goto(integrationPath);
  await expect(staff.page.getByText("delivered", { exact: true })).toBeVisible();
  await expect(staff.page.getByText("404", { exact: true })).toBeVisible();
  await screenshot(staff.page, "04-customer-api-and-webhooks");
  console.log("FS-85: issued key, private API audit and signed webhook with synthetic receiver");

  await staff.page.goto(`/tenders/links?id=${i.tender}`);
  await staff.page.getByLabel("Sales order").selectOption(i.order);
  await staff.page.getByRole("button", { name: "Save tender links" }).click();
  await expect(staff.page.getByRole("link", { name: "QT-260184", exact: true })).toBeVisible();
  await screenshot(staff.page, "09-tender-lineage");
  await staff.page.goto(`/exports/register?new=1&order=${i.order}`);
  await staff.page.getByLabel("Destination country").fill("United Arab Emirates");
  await staff.page.getByLabel("Port of loading").fill("Mundra");
  await staff.page.getByLabel("Port of discharge").fill("Jebel Ali");
  await staff.page.getByLabel("Shipment value").fill("8650");
  await staff.page.getByLabel("Export status").selectOption("packing");
  await staff.page.getByRole("button", { name: "Save export order" }).click();
  await status(staff.page, "Export record saved.");
  await follow(staff, staff.page.getByRole("link", { name: "Export orders", exact: true }));
  await follow(staff, staff.page.getByRole("link", { name: /Westline Fabricators.*United Arab Emirates/ }));
  await staff.page.getByText("Upload export document", { exact: true }).click();
  await staff.page.getByLabel("Document type").selectOption("packing_list");
  await staff.page.getByLabel("Document (up to 4 MB)").setInputFiles(samplePdf);
  await staff.page.getByRole("button", { name: "Upload document", exact: true }).click();
  await staff.page.getByRole("button", { name: "Verify document" }).click();
  await expect(staff.page.getByText("verified", { exact: true })).toBeVisible();
  await expect(staff.page.getByRole("link", { name: "SO-260348", exact: true })).toBeVisible();
  await expect(staff.page.getByRole("link", { name: "QT-260184", exact: true })).toBeVisible();
  await screenshot(staff.page, "05-export-register");
  console.log("FS-128: tender and export linked to the same quotation and order; export document verified");
  assert.deepEqual(pageErrors, []);
  console.log(`Screenshots: ${evidence}`);
} catch (error) {
  process.stderr.write(`${error.stack?.split("\n").filter(line => line.length < 700).slice(0, 16).join("\n") ?? error.message}\n`);
  if (app) process.stderr.write(app.logs());
  process.exitCode = 1;
} finally {
  await browser?.close();
  await app?.close();
  await fixture?.close();
}
