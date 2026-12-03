import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const id = n => `f5271000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1), otherCompany = id(2), invoice = id(3), dispatch = id(4), otherDispatch = id(5);
const job = id(6), order = id(7), line = id(8), heat = id(9), lot = id(10), bundle = id(31);
const customer = id(13), die = id(14), profile = id(15), otherCustomer = id(16);
const date = "2026-11-23";
const invoiceRecord = { id: invoice, company_id: company, dispatch_id: dispatch, order_id: order, customer_id: customer,
  invoice_number: "INV-41", invoice_date: date, grand_total: 240, balance_due: 80, status: "generated", deleted_at: null };
const jobRecord = { id: job, company_id: company, job_number: "PRESS-JOB-42", order_id: order, die_id: die,
  actual_quantity_kg: 75, completed_at: `${date}T00:00:00Z`, status: "completed" };
const orderRecord = { id: order, company_id: company, order_number: "ORDER-7", customer_id: customer, deleted_at: null };
const packing = Array.from({ length: 12 }, (_, index) => ({
  id: id(index + 20), company_id: company, dispatch_id: dispatch,
  bundle_number: `BUNDLE-${String(index + 1).padStart(2, "0")}`,
  source_kind: "production",
  number_of_pieces: 6, gross_weight_kg: 39.001, tare_weight_kg: 1, net_weight_kg: 38.001,
  aluminium_profiles: { profile_code: "AL-100", profile_name: "Fixture extrusion" },
}));
const tables = {
  invoices: [invoiceRecord],
  invoice_items: [
    { id: id(40), company_id: company, invoice_id: invoice, line_kind: "goods", packing_dispatch_id: dispatch, packing_list_item_id: bundle, quantity: 38.001 },
    { id: id(41), company_id: company, invoice_id: invoice, line_kind: "goods", packing_dispatch_id: otherDispatch, packing_list_item_id: id(20), quantity: 1 },
  ],
  dispatches: [
    { id: dispatch, company_id: company, dispatch_number: "DSP-01", dispatch_date: date, delivery_status: "delivered", total_weight_kg: 456.012, total_tare_weight_kg: 12, order: orderRecord },
    { id: otherDispatch, company_id: company, dispatch_number: "WRONG CUSTOMER DISPATCH", total_weight_kg: 0,
      total_tare_weight_kg: 0, order: { ...orderRecord, customer_id: otherCustomer } },
  ],
  packing_list_items: [...packing, { ...packing[0], id: id(99), company_id: otherCompany, bundle_number: "FOREIGN BUNDLE" }],
  dispatch_manifest_lineage_authorized: packing.map(({ id, company_id, dispatch_id }) =>
    ({ id, company_id, dispatch_id, production_job_id: job, order_item_id: line })),
  orders_authorized: [orderRecord],
  production_jobs: [jobRecord],
  foundry_billets: [
    { id: id(50), company_id: company, production_job_id: job, foundry_batch_id: heat, outsourced_batch_id: null, status: "consumed", measured_weight_kg: 50, weight_kg: 55 },
    { id: id(51), company_id: company, production_job_id: job, foundry_batch_id: null, outsourced_batch_id: lot, status: "issued", weight_kg: 40 },
    { id: id(52), company_id: company, production_job_id: job, foundry_batch_id: null, outsourced_batch_id: null, status: "consumed", weight_kg: 10 },
  ],
  foundry_batches: [{ id: heat, company_id: company, heat_number: "HEAT-77" }],
  outsourced_billet_batches: [{ id: lot, company_id: company, batch_number: "LOT-32" }],
  customers: [{ id: customer, company_id: company, customer_name: "Fixture buyer" }],
  support_tickets: [{ id: id(60), company_id: company, customer_id: customer, ticket_number: "CS-10", issue_type: "damaged_material", status: "open", created_at: date }],
  payments: Array.from({ length: 11 }, (_, index) => ({ id: id(100 + index), company_id: company, invoice: invoiceRecord,
    payment_date: date, amount: 5, payment_type: "PARTIAL_PAYMENT", payment_status: "PAID", reference_number: `RECEIPT-${index + 1}` })),
  quality_inspections: [{ id: id(61), company_id: company, production_job_id: job, profile_id: profile, job: jobRecord,
    batch_number: "QC-77", status: "rework", inspection_date: date, quantity_checked_kg: 75 }],
  packaging_jobs: [{ id: id(62), company_id: company, order_id: order, production_job_id: job, packaging_number: "PACK-77",
    profile_weight_kg: 75, scheduled_date: date, status: "completed" }],
  finishing_jobs: [{ id: id(63), company_id: company, order_id: order, production_job_id: job, finishing_type: "powder_coating",
    status: "received", output_weight_kg: 75, received_date: date }],
  profile_stock_batches: [{ id: id(64), company_id: company, profile_id: profile, bundle_number: "STOCK-77", location: "Rack A1" }],
  order_items_authorized: [{ id: line, company_id: company, profile_id: profile, order_id: order, item_description: "Fixture order detail" }],
  dies: [{ id: die, company_id: company, die_number: "DIE-77" }],
};

const reads = [];
let role = "owner";
const db = createClient("http://127.0.0.1:9", "synthetic-key", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async input => {
    const url = new URL(input);
    const table = url.pathname.split("/").at(-1);
    assert.equal(url.searchParams.get("company_id"), `eq.${company}`);
    assert.ok(tables[table], `Unexpected table ${table}`);
    reads.push(table);
    const rows = tables[table].filter(row => [...url.searchParams].every(([key, filter]) => {
      const value = key.split(".").reduce((record, part) => record?.[part], row);
      if (filter.startsWith("eq.")) return value === filter.slice(3);
      if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(value);
      if (filter === "is.null") return value === null;
      return true;
    }));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? rows.length);
    return Response.json(rows.slice(offset, offset + limit), { headers: { "content-range": `0-0/${rows.length}` } });
  } },
});

const require = createRequire(import.meta.url);
require("tsx/cjs");
const Module = require("node:module");
const original = Module._load;
let InvoicePackingPanel, DispatchPackingPanel, RelatedBillingRecords, CustomerDeliveryHistory, ProductionHandoffPanel, ProfileRelatedRecords, DieRunHistory, manifestPage;
try {
  Module._load = function (request, parent, isMain) {
    if (request === "@/lib/auth") return { getSessionContext: async () => ({ role, companyId: company, dealerId: null }) };
    if (request === "@/lib/supabase/server") return { createClient: async () => db };
    if (request === "next/link") return { __esModule: true, default: props => createElement("a", props) };
    return original(request, parent, isMain);
  };
  ({ InvoicePackingPanel } = require("../components/modules/financials/invoice-packing-panel.tsx"));
  ({ DispatchPackingPanel } = require("../components/modules/dispatches/dispatch-packing-panel.tsx"));
  ({ RelatedBillingRecords } = require("../components/modules/financials/related-billing-records.tsx"));
  ({ CustomerDeliveryHistory } = require("../components/modules/customers/customer-delivery-history.tsx"));
  ({ ProductionHandoffPanel } = require("../components/modules/production/production-handoff-panel.tsx"));
  ({ ProfileRelatedRecords } = require("../components/modules/profiles/profile-related-records.tsx"));
  ({ DieRunHistory } = require("../components/modules/dies/die-run-history.tsx"));
  ({ manifestPage } = require("../lib/dispatches/manifest.ts"));
} finally {
  Module._load = original;
}

let browser;
const base = "http://phase7-fixture.invalid";
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

async function openPage(width = 1280) {
  const page = await browser.newPage({ viewport: { width, height: 860 } });
  await page.route(`${base}/**`, async route => {
    const url = new URL(route.request().url());
    const panel = await renderPanel(url);
    await route.fulfill({ contentType: "text/html; charset=utf-8",
      body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main>${renderToStaticMarkup(panel)}</main>` });
  });
  return page;
}

async function renderPanel(url) {
  const [, section, record] = url.pathname.split("/");
  const search = Object.fromEntries(url.searchParams);
  switch (section) {
    case "invoices": return InvoicePackingPanel({ invoiceId: record, page: manifestPage(search.packedPage) });
    case "dispatches": return DispatchPackingPanel({ dispatchId: record, page: manifestPage(search.manifestPage), selectedBundle: search.bundle, reservationPage: 1 });
    case "orders": return Promise.all([RelatedBillingRecords({ kind: "order", id: record, search }), ProductionHandoffPanel({ scope: { kind: "order", id: record }, search })]);
    case "customers": return Promise.all([RelatedBillingRecords({ kind: "customer", id: record, search }), CustomerDeliveryHistory({ customerId: record, search })]);
    case "production": return ProductionHandoffPanel({ scope: { kind: "job", id: record }, search });
    case "profiles": return ProfileRelatedRecords({ profileId: record, profileCode: "AL-100", search });
    case "dies": return DieRunHistory({ dieId: record, search });
    default: return null;
  }
}

for (const width of [375, 1280]) {
  test(`invoice opens the exact dispatch bundle and its available sources at ${width}px`, async () => {
    role = "owner";
    const page = await openPage(width);
    try {
      assert.equal((await page.goto(`${base}/invoices/${invoice}`)).status(), 200);
      await expect(page.getByRole("link", { name: "Order ORDER-7" })).toHaveAttribute("href", `/orders/${order}`);
      await expect(page.getByText("Packing record unavailable")).toHaveCount(1);
      await page.getByRole("link", { name: "Bundle BUNDLE-12" }).click();
      await expect(page.getByRole("heading", { name: "Physical Bundle Manifest" })).toBeVisible();
      await expect(page.getByRole("row")).toHaveCount(2);
      await expect(page.getByText("BUNDLE-12", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "PRESS-JOB-42" })).toHaveAttribute("href", `/production/${job}`);
      await expect(page.getByRole("link", { name: "Source order line" })).toHaveAttribute("href", `/orders/${order}#line-${line}`);
      await expect(page.getByRole("link", { name: "Foundry heat HEAT-77" })).toHaveAttribute("href", `/foundry/${heat}`);
      await expect(page.getByRole("link", { name: "Purchased billet lot LOT-32" })).toHaveAttribute("href", `/foundry/outsourced-billets/${lot}`);
      await expect(page.getByText("Some press-run inputs need source reconciliation.")).toBeVisible();
      await page.getByRole("link", { name: "View full manifest" }).click();
      await expect(page.getByRole("row")).toHaveCount(11);
      await page.getByRole("link", { name: "Next bundles" }).click();
      await expect(page.getByText("BUNDLE-12", { exact: true })).toBeVisible();
      await expect(page.getByText("FOREIGN BUNDLE")).toHaveCount(0);
    } finally { await page.close(); }
  });
}

test("foreign and sibling dispatch bundles stay unavailable and staff read only their permitted sources", async () => {
  role = "accounts";
  const page = await openPage();
  try {
    reads.length = 0;
    await page.goto(`${base}/dispatches/${dispatch}?bundle=${bundle}`);
    await expect(page.getByText("BUNDLE-12", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "PRESS-JOB-42" })).toHaveCount(0);
    assert.ok(!reads.includes("dispatch_manifest_lineage_authorized") && !reads.includes("production_jobs") && !reads.includes("foundry_billets"));
    for (const [dispatchId, bundleId] of [[dispatch, id(99)], [otherDispatch, bundle]]) {
      await page.goto(`${base}/dispatches/${dispatchId}?bundle=${bundleId}`);
      await expect(page.getByText("This bundle is unavailable in the dispatch.")).toBeVisible();
    }
    role = "sales";
    reads.length = 0;
    await page.goto(`${base}/invoices/${invoice}`);
    await expect(page.getByRole("heading", { name: "Packed source evidence" })).toHaveCount(0);
    assert.deepEqual(reads, []);
  } finally { await page.close(); }
});

test("customer and order previews show only related records and page through receipt history", async () => {
  role = "owner";
  const page = await openPage(375);
  try {
    await page.goto(`${base}/customers/${customer}?deliveriesPage=1`);
    await expect(page.getByRole("link", { name: "INV-41" })).toHaveAttribute("href", `/invoices/${invoice}`);
    await expect(page.getByRole("link", { name: "DSP-01" })).toHaveAttribute("href", `/dispatches/${dispatch}`);
    await expect(page.getByText("WRONG CUSTOMER DISPATCH")).toHaveCount(0);
    await expect(page.getByText("CS-10")).toBeVisible();
    await page.getByRole("link", { name: "More receipts" }).click();
    await expect(page).toHaveURL(/deliveriesPage=1&receiptsPage=2#linked-billing-records$/);
    await expect(page.getByRole("link", { name: "RECEIPT-11" })).toBeVisible();
    await expect(page.getByRole("link", { name: "RECEIPT-1", exact: true })).toHaveCount(0);
    role = "viewer";
    reads.length = 0;
    await page.goto(`${base}/orders/${order}`);
    await expect(page.getByRole("heading", { name: "Invoices and receipts" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "QC-77" })).toHaveAttribute("href", `/quality/${id(61)}`);
    assert.ok(!reads.includes("invoices") && !reads.includes("payments") && !reads.includes("packaging_jobs"));
  } finally { await page.close(); }
});

test("the producing job, die history and profile expose their keyed handoffs", async () => {
  role = "owner";
  const page = await openPage();
  try {
    await page.goto(`${base}/production/${job}`);
    await expect(page.getByRole("link", { name: "PACK-77" })).toHaveAttribute("href", `/packaging/${id(62)}`);
    await expect(page.getByRole("link", { name: "Powder Coating", exact: true })).toHaveAttribute("href", `/production/finishing/${id(63)}`);
    await page.getByRole("link", { name: "Die history for DIE-77" }).click();
    await expect(page.getByText("75% recovery", { exact: false })).toBeVisible();
    await expect(page.getByRole("link", { name: "QC-77" })).toHaveAttribute("href", `/quality/${id(61)}`);
    await page.goto(`${base}/profiles/${profile}`);
    await expect(page.getByRole("link", { name: "STOCK-77" })).toHaveAttribute("href", `/inventory/stock-balances/${id(64)}`);
    await expect(page.getByRole("link", { name: "Fixture buyer" })).toHaveAttribute("href", `/customers/${customer}`);
    await expect(page.getByRole("link", { name: "ORDER-7 | Fixture order detail" })).toHaveAttribute("href", `/orders/${order}#line-${line}`);
  } finally { await page.close(); }
});
