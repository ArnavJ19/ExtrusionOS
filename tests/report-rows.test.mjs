// Report exports: what is asked of the database, and that a partial or changing result is refused rather than printed.
import assert from "node:assert/strict";
import test from "node:test";
import { fetchReportRows } from "../lib/reports/report-rows.ts";

function database(answer) {
  const asked = [];
  return { asked, from(table) {
    const steps = []; asked.push({ table, steps });
    const query = new Proxy({}, { get: (_, name) => name === "then" ? undefined : (...args) => { steps.push([name, ...args]); return name === "range" ? Promise.resolve(answer(args[0], args[1])) : query; } });
    return query;
  } };
}
const rows = (total, from, to) => ({ error: null, count: total, data: Array.from({ length: Math.max(0, Math.min(total, to + 1) - from) }, (_, n) => ({ id: `r${from + n}`, grand_total: 1 })) });
const report = (config, source = "quotes") => ({ data_source: source, config_json: config });
const has = (steps, ...step) => steps.some(item => JSON.stringify(item) === JSON.stringify(step));

test("a report asks for this company's rows, inside whole business days, in group order", async () => {
  const db = database((from, to) => rows(2, from, to));
  const result = await fetchReportRows(db, "company-1", report({ selected_fields: ["grand_total", "not_a_column"], grouping: "status", date_range: { from: "2026-12-01", to: "2026-12-31" }, filters: [{ field: "grand_total", operator: "between", value: "10|20" }] }));
  const [{ table, steps }] = db.asked; assert.equal(table, "quotes_authorized"); assert.deepEqual(result.selectedFields, ["status", "grand_total"], "the group is printed; an unknown column is dropped");
  assert.ok(has(steps, "eq", "company_id", "company-1")); assert.ok(has(steps, "gte", "quote_date", "2026-12-01")); assert.ok(has(steps, "lt", "quote_date", "2027-01-01"), "the last day counts in full");
  assert.ok(has(steps, "gte", "grand_total", "10")); assert.ok(has(steps, "lte", "grand_total", "20")); assert.equal(steps.filter(([name]) => name === "order")[0][1], "status");
});
test("saved reports keep working for renamed sources, and money reports leave out reversed and deleted records", async () => {
  for (const [source, table, step] of [["purchases", "packaging_material_purchases"], ["payments", "payments", ["eq", "payment_status", "PAID"]], ["expenses", "expense_ledger", ["is", "deleted_at", null]], ["credit_notes", "credit_notes", ["eq", "status", "issued"]]]) {
    const db = database((from, to) => rows(1, from, to)); await fetchReportRows(db, "c", report({}, source)); assert.equal(db.asked[0].table, table); if (step) assert.ok(has(db.asked[0].steps, ...step), source);
  }
});
test("all pages are read, and an incomplete export is refused", async () => {
  assert.equal((await fetchReportRows(database((from, to) => rows(1200, from, to)), "c", report({}))).rows.length, 1200);
  await assert.rejects(fetchReportRows(database((from, to) => rows(5001, from, to)), "c", report({})), /Narrow the date range/);
  await assert.rejects(fetchReportRows(database((from, to) => rows(from ? 1201 : 1200, from, to)), "c", report({})), /changed while loading/);
  await assert.rejects(fetchReportRows(database((from, to) => from ? { error: null, count: 1200, data: [] } : rows(1200, from, to)), "c", report({})), /changed while loading/);
  await assert.rejects(fetchReportRows(database(() => ({ error: { message: "timeout" } })), "c", report({})), /timeout/);
});
test("a filter that no longer applies stops the export instead of being ignored", async () => {
  const run = filter => fetchReportRows(database((from, to) => rows(1, from, to)), "c", report({ filters: [filter] }));
  await assert.rejects(run({ field: "margin", operator: "equals", value: "1" }), /unavailable field/); await assert.rejects(run({ field: "status", operator: "gt", value: "a" }), /not valid/); await assert.rejects(run({ field: "grand_total", operator: "between", value: "10" }), /start or end/);
});
