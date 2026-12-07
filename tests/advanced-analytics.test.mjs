import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAdvancedAnalyticsSnapshot, parseAdvancedAnalyticsSnapshot, safePercent, toNumber } from "../lib/analytics/advanced-dashboard.ts";

const completionAnalyticsMigration = readFileSync(
  new URL("../supabase/migrations/20260723080000_production_completion_analytics.sql", import.meta.url),
  "utf8",
);

test("toNumber safely normalizes null, undefined, and invalid numeric values", () => {
  assert.equal(toNumber(null), 0);
  assert.equal(toNumber(undefined), 0);
  assert.equal(toNumber(""), 0);
  assert.equal(toNumber("abc"), 0);
  assert.equal(toNumber("125.5"), 125.5);
});

test("safePercent returns 0 when denominator is zero or invalid", () => {
  assert.equal(safePercent(10, 0), 0);
  assert.equal(safePercent(0, 10), 0);
  assert.equal(safePercent(10, -5), 0);
  assert.equal(safePercent(5, 20), 25);
});

test("advanced analytics snapshot handles empty datasets without throwing", () => {
  const snapshot = buildAdvancedAnalyticsSnapshot({
    orders: [],
    quotes: [],
    productionJobs: [],
    dispatches: [],
    invoices: [],
    payments: [],
    expenses: [],
    qualityInspections: [],
    inventoryItems: [],
    tasks: [],
  }, new Date("2026-06-01T00:00:00.000Z"));

  assert.equal(snapshot.kpis.bookedRevenueMtd, 0);
  assert.equal(snapshot.kpis.activeOrders, 0);
  assert.equal(snapshot.kpis.receivableOutstanding, 0);
  assert.equal(snapshot.kpis.overdueInvoices, 0);
  assert.equal(snapshot.kpis.inventoryAtRiskCount, 0);
  assert.equal(snapshot.kpis.openTasks, 0);
  assert.equal(snapshot.trends.length, 6);
});

test("advanced analytics snapshot computes conversion, delay, receivable, and risk edge cases", () => {
  const now = new Date("2026-06-15T00:00:00.000Z");

  const snapshot = buildAdvancedAnalyticsSnapshot({
    orders: [
      {
        id: "o1",
        order_date: "2026-06-05",
        order_value: 200000,
        current_stage: "extrusion_planned",
        expected_dispatch_date: "2026-06-10",
        customers: { company_name: "Apex Fabricators" },
      },
      {
        id: "o2",
        order_date: "2026-06-02",
        order_value: 150000,
        current_stage: "delivered",
        expected_dispatch_date: "2026-06-08",
        customers: { company_name: "Apex Fabricators" },
      },
      {
        id: "o3",
        order_date: "2026-05-20",
        order_value: 100000,
        current_stage: "packing",
        expected_dispatch_date: "2026-06-01",
        customers: { company_name: "Skyline Projects" },
      },
    ],
    quotes: [
      { id: "q1", status: "sent", grand_total: 90000, quote_date: "2026-06-03" },
      { id: "q2", status: "converted_to_order", grand_total: 120000, quote_date: "2026-06-04" },
      { id: "q3", status: "internal_review", grand_total: 45000, quote_date: "2026-06-08" },
      { id: "q4", status: "draft", grand_total: 25000, quote_date: "2026-06-09" },
      { id: "q5", status: "customer_approved", grand_total: 30000, quote_date: "2026-06-10" },
    ],
    productionJobs: [
      { id: "p1", status: "completed", planned_date: "2026-06-07", completed_at: "2026-06-12T08:30:00.000Z", planned_quantity_kg: 1000, actual_quantity_kg: 900 },
      { id: "p2", status: "in_progress", planned_date: "2026-06-09", planned_quantity_kg: 500, actual_quantity_kg: 300 },
    ],
    dispatches: [
      { id: "d1", dispatch_date: "2026-06-09", actual_dispatched_at: "2026-06-09T08:00:00Z", movement_weight_kg: 700, total_weight_kg: 700, delivery_status: "delivered", orders: { expected_dispatch_date: "2026-06-10" } },
      { id: "d2", dispatch_date: "2026-06-11", actual_dispatched_at: "2026-06-11T08:00:00Z", movement_weight_kg: 450, total_weight_kg: 450, delivery_status: "delayed", orders: { expected_dispatch_date: "2026-06-10" } },
    ],
    invoices: [
      {
        id: "i1",
        invoice_number: "INV-001",
        invoice_date: "2026-06-06",
        due_date: "2026-06-12",
        status: "sent",
        grand_total: 180000,
        balance_due: 60000,
        amount_paid: 120000,
        paid_date: "2026-06-10",
        customers: { company_name: "Apex Fabricators" },
      },
      {
        id: "i2",
        invoice_number: "INV-002",
        invoice_date: "2026-05-22",
        due_date: "2026-06-01",
        status: "overdue",
        grand_total: 90000,
        balance_due: 90000,
        amount_paid: 0,
        customers: { company_name: "Skyline Projects" },
      },
    ],
    payments: [
      { event_id: "pay1", payment_date: "2026-06-10", amount: 120000 },
      { event_id: "pay2", payment_date: "2026-05-30", amount: 25000 },
    ],
    expenses: [
      { id: "e1", total_amount: 50000, amount_paid: 20000, payment_status: "partially_paid", approval_status: "approved", invoice_date: "2026-06-03" },
      { id: "e2", total_amount: 30000, amount_paid: 0, payment_status: "unpaid", approval_status: "pending_approval", invoice_date: "2026-06-04" },
    ],
    qualityInspections: [
      { id: "qi1", status: "approved", inspection_date: "2026-06-05", quantity_checked_kg: 400 },
      { id: "qi2", status: "rejected", inspection_date: "2026-06-06", quantity_checked_kg: 50 },
    ],
    inventoryItems: [
      { id: "it1", item_code: "PR-001", item_name: "Profile A", unit: "kg", current_stock: 80, reorder_level: 100 },
      { id: "it2", item_code: "PR-002", item_name: "Profile B", unit: "kg", current_stock: 0, reorder_level: 50 },
      { id: "it3", item_code: "PR-003", item_name: "Profile C", unit: "kg", current_stock: 300, reorder_level: 100 },
      { id: "it4", item_code: "PR-004", item_name: "Unmonitored item", unit: "kg", current_stock: 0, reorder_level: 0 },
      { id: "it5", item_code: "PR-005", item_name: "Retired item", unit: "kg", current_stock: 0, reorder_level: 100, is_active: false },
    ],
    tasks: [
      { id: "t1", status: "open", priority: "urgent", due_date: "2026-06-16" },
      { id: "t2", status: "in_progress", priority: "high", due_date: "2026-06-18" },
      { id: "t3", status: "completed", priority: "normal", due_date: "2026-06-10" },
    ],
  }, now);

  assert.equal(snapshot.kpis.bookedRevenueMtd, 350000);
  assert.equal(snapshot.kpis.activeOrders, 2);
  assert.equal(snapshot.kpis.delayedOrders, 2);
  assert.equal(snapshot.kpis.quotePipelineValueMtd, 120000);
  assert.ok(Math.abs(snapshot.kpis.quoteConversionRateMtd - (100 / 3)) < 0.000001);
  assert.equal(snapshot.kpis.dispatchOnTimeRate, 50);
  assert.equal(snapshot.kpis.productionAttainmentPctMtd, 60);
  assert.equal(snapshot.kpis.receivableOutstanding, 150000);
  assert.equal(snapshot.kpis.overdueInvoices, 2);
  assert.equal(snapshot.kpis.collectionsMtd, 120000);
  // RPT-01: a pending-approval expense is a commitment, not booked spend.
  assert.equal(snapshot.kpis.expenseRunRateMtd, 50000);
  assert.equal(snapshot.kpis.expensePaidRateMtd, 40);
  assert.equal(snapshot.kpis.expenseCommitments, 30000);
  assert.equal(snapshot.kpis.qualityPassRateMtd, 50);
  assert.equal(snapshot.kpis.inventoryAtRiskCount, 2);
  assert.equal(snapshot.kpis.inventoryOutOfStockCount, 2);
  assert.equal(snapshot.kpis.openTasks, 2);
  assert.equal(snapshot.kpis.urgentOpenTasks, 2);

  assert.equal(snapshot.topCustomers[0].name, "Apex Fabricators");
  assert.equal(snapshot.lowStock[0].itemCode, "PR-002");
  assert.equal(snapshot.lowStock.some((item) => item.itemCode === "PR-004"), false);
  assert.equal(snapshot.overdueInvoiceList[0].invoiceNumber, "INV-002");
  assert.ok(snapshot.risks.length >= 4);
});

test("production actuals follow completion time and inactive inventory is excluded", () => {
  const snapshot = buildAdvancedAnalyticsSnapshot({
    orders: [],
    quotes: [],
    productionJobs: [
      { id: "prior-plan", status: "completed", planned_date: "2026-05-28", completed_at: "2026-06-02T06:00:00.000Z", planned_quantity_kg: 700, actual_quantity_kg: 700 },
      { id: "prior-completion", status: "completed", planned_date: "2026-06-03", completed_at: "2026-05-31T17:00:00.000Z", planned_quantity_kg: 1000, actual_quantity_kg: 900 },
      { id: "current", status: "completed", planned_date: "2026-06-05", completed_at: "2026-06-06T06:00:00.000Z", planned_quantity_kg: 1000, actual_quantity_kg: 800 },
      { id: "running", status: "in_progress", planned_date: "2026-06-08", planned_quantity_kg: 500, actual_quantity_kg: 450 },
    ],
    dispatches: [],
    invoices: [],
    payments: [],
    expenses: [],
    qualityInspections: [],
    inventoryItems: [
      { id: "active", item_code: "ACTIVE", current_stock: 0, reorder_level: 100, is_active: true },
      { id: "inactive", item_code: "INACTIVE", current_stock: 0, reorder_level: 100, is_active: false },
    ],
    tasks: [],
  }, new Date("2026-06-15T00:00:00.000Z"));

  assert.equal(snapshot.kpis.productionPlannedKgMtd, 2500);
  assert.equal(snapshot.kpis.productionActualKgMtd, 1500);
  // KPI dictionary (EXOS-AUD-028): attainment compares the same job set, the jobs planned this
  // month (1,700 kg completed of 2,500 kg planned), not all kg completed this month.
  assert.equal(snapshot.kpis.productionAttainmentPctMtd, 68);
  assert.equal(snapshot.kpis.inventoryAtRiskCount, 1);
  assert.equal(snapshot.kpis.inventoryOutOfStockCount, 1);
  assert.deepEqual(snapshot.lowStock.map((item) => item.itemCode), ["ACTIVE"]);
});

test("analytics migration owns completion timestamps and active-stock truth", () => {
  assert.match(completionAnalyticsMigration, /add column if not exists completed_at timestamptz/);
  assert.match(completionAnalyticsMigration, /where status = 'completed'\s+and completed_at is null/);
  assert.match(completionAnalyticsMigration, /create trigger maintain_production_completed_at/);
  assert.match(completionAnalyticsMigration, /revoke all on function public\.maintain_production_completed_at\(\)\s+from public, anon, authenticated/);
  assert.match(completionAnalyticsMigration, /p_as_of date default \(\(now\(\) at time zone 'Asia\/Kolkata'\)::date\)/);
  assert.match(completionAnalyticsMigration, /completion_date >= v_month_start[\s\S]*status = 'completed'/);
  assert.match(completionAnalyticsMigration, /production_jobs_company_completed_at_idx/);
  assert.equal((completionAnalyticsMigration.match(/and is_active = true/g) ?? []).length, 2);
});

test("dashboard queue limits do not undercount lifetime risk totals", () => {
  const overdueInvoices = Array.from({ length: 12 }, (_, index) => ({
    id: `invoice-${index}`,
    invoice_number: `INV-${index}`,
    due_date: "2026-05-01",
    status: "overdue",
    balance_due: 1000 + index,
  }));
  const lowInventory = Array.from({ length: 15 }, (_, index) => ({
    id: `item-${index}`,
    item_code: `ITEM-${index}`,
    item_name: `Item ${index}`,
    unit: "kg",
    current_stock: index,
    reorder_level: 100,
  }));

  const snapshot = buildAdvancedAnalyticsSnapshot({
    orders: [],
    quotes: [],
    productionJobs: [],
    dispatches: [],
    invoices: overdueInvoices,
    payments: [],
    expenses: [],
    qualityInspections: [],
    inventoryItems: lowInventory,
    tasks: [],
  }, new Date("2026-06-15T00:00:00.000Z"));

  assert.equal(snapshot.kpis.overdueInvoices, 12);
  assert.equal(snapshot.overdueInvoiceList.length, 8);
  assert.equal(snapshot.kpis.inventoryAtRiskCount, 15);
  assert.equal(snapshot.lowStock.length, 10);
  assert.ok(snapshot.risks.includes("12 overdue invoices need receivable follow-up."));
  assert.ok(snapshot.risks.includes("15 inventory items are at or below reorder level."));
});

test("RPC snapshot parsing rejects incomplete payloads instead of crashing the dashboard", () => {
  assert.equal(parseAdvancedAnalyticsSnapshot({ kpis: {} }), null);
  assert.equal(parseAdvancedAnalyticsSnapshot(null), null);

  const empty = buildAdvancedAnalyticsSnapshot({
    orders: [], quotes: [], productionJobs: [], dispatches: [], invoices: [],
    payments: [], expenses: [], qualityInspections: [], inventoryItems: [], tasks: [],
  }, new Date("2026-06-15T00:00:00.000Z"));
  const parsed = parseAdvancedAnalyticsSnapshot({
    ...empty,
    kpis: { ...empty.kpis, bookedRevenueMtd: "125000.50" },
  });

  assert.equal(parsed?.kpis.bookedRevenueMtd, 125000.5);
  assert.equal(parsed?.trends.length, 6);
  assert.ok(parsed);
  assert.equal(parsed.dataQuality?.rateStatus, undefined);

  const current = parseAdvancedAnalyticsSnapshot({
    ...empty,
    dataQuality: {
      version: "20261020",
      asOf: "2026-06-15",
      generatedAt: "2026-06-15T00:00:00Z",
      currentStateAt: "2026-06-15T00:00:00Z",
      unknownShipmentCount: 0,
      rateStatus: { dispatchOnTime: "not_captured", quoteWinRate: "measured" },
    },
  });
  assert.equal(current?.kpis.quoteConversionRateMtd, 0);
  assert.deepEqual(current?.dataQuality?.rateStatus, { dispatchOnTime: "not_captured", quoteWinRate: "measured" });
});
