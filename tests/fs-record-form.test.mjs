// FS-92 / FS-108: the rules of the shared record form, run directly instead of being matched as source text.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const form = "../components/modules/operations/record-form/";
const { getModuleConfig } = require("../components/modules/operations/module-config.ts");
const { readLookupOptions } = require(`${form}lookup-request.ts`);
const { linkedFieldChange } = require(`${form}field-changes.ts`);
const { pickProductionLine, productionLineSuggestion, productionSourceNotes, readProductionSource, summarizeProductionItem } = require(`${form}production-source.ts`);
const { ProductionBilletPicker } = require(`${form}production-billets.tsx`);
const { usableProductionDieStatuses } = require("../lib/workflow/production-dies.ts");

const COMPANY = "company-1";
/** Records every filter of every read and answers from `rows` by table. */
function database(rows = {}) {
  const reads = [];
  return { reads, from(table) {
    const read = { table, filters: [] }; reads.push(read);
    const answer = () => { const value = typeof rows[table] === "function" ? rows[table](read) : rows[table]; return value instanceof Error ? { data: null, error: value } : { data: value ?? [], count: (value ?? []).length, error: null }; };
    const query = new Proxy({}, { get: (_, name) => name === "then" ? (done, fail) => Promise.resolve(answer()).then(done, fail)
      : name === "single" ? () => Promise.resolve(answer()).then(result => ({ ...result, data: result.data?.[0] ?? null }))
      : (...args) => { read.filters.push([name, ...args]); return query; } });
    return query;
  } };
}
const has = (read, ...filter) => read.filters.some(item => JSON.stringify(item) === JSON.stringify(filter));
const field = (module, name) => getModuleConfig(module).fields.find(item => item.name === name);

test("a lookup is limited, stays in the company and keeps the chosen record", async () => {
  const db = database({ customers: read => has(read, "eq", "id", "chosen") ? [{ id: "chosen", customer_name: "Chosen" }] : [{ id: "a", customer_name: "A", is_active: false }, { id: "chosen", customer_name: "Chosen" }] });
  const options = await readLookupOptions({ supabase: db, companyId: COMPANY, moduleKey: "orders" }, field("orders", "customer_id"), "Shree (R)*", "chosen", {});
  assert.deepEqual(options.map(option => [option.value, option.disabled]), [["chosen", false], ["a", true]]);
  assert.equal(db.reads.length, 2);
  for (const read of db.reads) assert.ok(has(read, "eq", "company_id", COMPANY));
  const search = db.reads.find(read => read.filters.some(([name]) => name === "or"));
  assert.ok(has(search, "limit", 40));
  const [, terms] = search.filters.find(([name]) => name === "or");
  // Characters that would change the filter never reach it.
  assert.ok(terms.split(",").every(term => /^[a-z_]+\.ilike\.\*Shree R\*$/.test(term)), terms);
});

test("die choices follow the profile and only offer dies fit for production", async () => {
  const db = database();
  await readLookupOptions({ supabase: db, companyId: COMPANY, moduleKey: "production" }, field("production", "die_id"), "", "", { profile_id: "profile-1" });
  assert.ok(has(db.reads[0], "eq", "profile_id", "profile-1"));
  assert.ok(has(db.reads[0], "in", "die_status", usableProductionDieStatuses));
});

test("a failed lookup is an error, never an empty list", async () => {
  const db = database({ customers: new Error("offline") });
  await assert.rejects(readLookupOptions({ supabase: db, companyId: COMPANY, moduleKey: "orders" }, field("orders", "customer_id"), "", "", {}), /offline/);
});

const line = { id: "line-1", profile_id: "profile-1", die_id: "die-1", item_description: "Sliding track", quantity_pieces: 100, length_per_piece_m: 5, total_weight_kg: 900, billing_weight_kg: 850,
  manufacturing_weight_kg: 800, dies: { profile_id: "profile-1", die_status: "active", die_number: "D-1", rack_location: "R2" }, aluminium_profiles: { profile_code: "P-1" } };

test("a production job takes the exact order line and the weight still to be made", () => {
  const other = { ...line, id: "line-2", profile_id: "profile-2" };
  assert.equal(pickProductionLine([line, other], null, "line-2").id, "line-2");
  assert.equal(pickProductionLine([line, other], "profile-2").id, "line-2");
  assert.equal(pickProductionLine([line, other]).id, "line-1");
  assert.equal(pickProductionLine([line], null, "gone"), null);
  const { dieId, suggestions } = productionLineSuggestion(line, {}, { billet_weight_kg: 40, extrusion_efficiency_percent: 80 }, { id: "o", label: "SO-1" });
  assert.deepEqual([dieId, suggestions.source_line_id, suggestions.planned_quantity_kg, suggestions.pieces, suggestions.required_billet_count], ["die-1", "line-1", 800, 100, 25]);
  assert.equal(productionLineSuggestion(line, {}, {}, { id: "o", label: "SO-1", requiredBillets: 31 }).suggestions.required_billet_count, 31);
  assert.match(summarizeProductionItem(line, 2, {}), /P-1, die D-1, 100 pcs x 5 m\. Die location: R2\. This order has 2 production lines/);
});

test("an unfit die on the order line is left empty for review, not swapped", () => {
  const spare = { die_id: [{ value: "die-9", label: "D-9", profile_id: "profile-1", die_status: "active" }] };
  assert.equal(productionLineSuggestion({ ...line, dies: { ...line.dies, die_status: "under_correction" } }, spare, {}).dieId, null);
  assert.equal(productionLineSuggestion({ ...line, die_id: null, dies: null }, spare, {}).dieId, "die-9");
});

test("billet need, allocation and the dispatch date are told apart", () => {
  const order = { billets_required: 30, billets_allocated: 12, billets_short: 18, expected_dispatch_date: "2026-12-30T00:00:00Z" };
  const notes = productionSourceNotes(order, 5);
  assert.match(notes, /Full-order requirement: 30\. Allocated to the order: 12\. Linked and available for jobs: 5\./);
  assert.match(notes, /18 more billets required/);
  assert.match(notes, /due 2026-12-30\. Choose a production date early enough for finishing, quality, and packing/);
  assert.ok(!("planned_date" in productionLineSuggestion(line, {}, {}).suggestions), "the customer's date is never copied as the press date");
  assert.equal(productionSourceNotes(null, 0), "");
});

test("the order source is read inside the company, and a converted order without lines stops", async () => {
  const direct = { id: "o", order_number: "SO-1", quote_id: null, production_profile_id: "profile-1", production_quantity_kg: 700 };
  const db = database({ orders_authorized: [direct] });
  const source = await readProductionSource(db, COMPANY, "o");
  assert.deepEqual([source.items.length, source.items[0].id, source.items[0].billing_weight_kg, source.linkedBilletCount], [1, null, 700, 0]);
  for (const read of db.reads) assert.ok(has(read, "eq", "company_id", COMPANY), read.table);
  await assert.rejects(readProductionSource(database({ orders_authorized: [{ ...direct, quote_id: "q" }] }), COMPANY, "o"), /has no order lines/);
});

test("one field decides the others it should, and nothing else", () => {
  const lookups = { order_id: [{ value: "o", label: "", billet_diameter_required_inch: 4 }],
    production_job_id: [{ value: "job", label: "", job_number: "J-1", profile_id: "p", finishing_type: "powder_coating", actual_quantity_kg: 500 }],
    finishing_job_id: [{ value: "fin", label: "", production_job_id: "job", status: "received", output_weight_kg: 480, received_date: "2026-12-01" }] };
  const change = (module, name, value, current = {}) => { const found = linkedFieldChange(module, name, value, current, lookups); return found && { values: { ...current, ...found.patch(current) }, search: found.search }; };
  assert.deepEqual(change("foundry", "order_id", "o").values, { order_id: "o", billet_diameter_inch: 4, billet_diameter_mm: 101.6, billet_count: 48 });
  assert.equal(change("foundry", "billet_diameter_inch", "5", { billet_count: 30 }).values.billet_count, 30);
  assert.equal(Number(change("foundry", "scrap_percentage", "35").values.external_aluminium_percentage), 65);
  const inspected = change("quality", "production_job_id", "job", { batch_number: "KEEP" });
  assert.equal(inspected.values.batch_number, "KEEP");
  assert.equal(inspected.search.field, "finishing_job_id");
  assert.equal(change("orders", "production_profile_id", "x", { production_die_id: "old" }).values.production_die_id, "");
  assert.equal(change("packaging_materials", "consumption_rate", "2", { calculation_method: "per_profile_meter" }).values.consumption_per_profile_meter, "2");
  assert.equal(linkedFieldChange("customers", "customer_name", "x", {}, {}), null);
});

test("a billet read that failed is never shown as a stock shortage", () => {
  const billets = { available: [], selected: new Set(), loading: false, error: null, select() {}, reload() {}, clear() {} };
  const show = extra => renderToStaticMarkup(React.createElement(ProductionBilletPicker, { billets: { ...billets, ...extra }, plannedKg: 100, recoveryPercent: 80, required: 2 }));
  assert.match(show({ error: "offline" }), /Do not treat this as a stock shortage[\s\S]*offline[\s\S]*Retry billet lookup/);
  assert.doesNotMatch(show({ error: "offline" }), /No compatible cast billets/);
  assert.match(show({}), /No compatible cast billets/);
  const one = { id: "b1", billet_code: "B-1", alloy: "6063", billet_diameter_inch: 6, source_type: "cast", weight_kg: 40 };
  assert.match(show({ available: [one], selected: new Set(["b1"]) }), /Partial production run/);
});
