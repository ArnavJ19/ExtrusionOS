import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BUNDLE_STATES, INTEGRITY_CODES, INTEGRITY_LABEL, INVENTORY_AUTHORITY_READS, INVENTORY_READERS, RETAIL_DESIGNATORS, STATE_LABEL, VALUE_READERS,
  inventoryAuthorityCommandSchema, reconciled, traceSchema,
} from "../lib/inventory/authority.ts";

const id = "00000000-0000-4000-8000-000000001001";
const parse = (input) => inventoryAuthorityCommandSchema.safeParse(input);

test("P10 command schema: filters are closed lists, blanks from forms are ignored, company never comes from the client", () => {
  assert.equal(parse({ command: "bundles", state: "quality_held", site_id: id, search: "OM-2045", page: "2" }).success, true);
  assert.equal(parse({ command: "bundles", state: "", site_id: "", search: "" }).success, true);
  assert.equal(parse({ command: "bundles", state: "lost" }).success, false);
  assert.equal(parse({ command: "bundles", search: "x".repeat(61) }).success, false);
  assert.equal(parse({ command: "integrity", code: "weight_variance" }).success, true);
  assert.equal(parse({ command: "integrity", code: "everything" }).success, false);
  assert.equal(parse({ command: "register", company_id: id }).success, false);
  assert.equal(parse({ command: "stock.adjust", id }).success, false, "this phase adds no stock-changing command");
});

test("P10 retail designation needs a site and a name; removal needs a reason", () => {
  assert.equal(parse({ command: "retail.designate", site_id: id, label: "Om Udyog retail counter", note: "" }).success, true);
  assert.equal(parse({ command: "retail.designate", site_id: id, label: "x" }).success, false);
  assert.equal(parse({ command: "retail.designate", label: "Om Udyog" }).success, false);
  assert.equal(parse({ command: "retail.remove", site_id: id, reason: "no" }).success, false);
  assert.equal(parse({ command: "retail.remove", site_id: id, reason: "Counter moved to the depot" }).success, true);
  assert.equal(parse({ command: "retail.trace", stock_batch_id: "not-a-bundle" }).success, false);
});

test("P10 reads, roles and labels line up with the database command", () => {
  assert.deepEqual([...INVENTORY_AUTHORITY_READS].sort(), ["bundles", "integrity", "register", "retail.reconciliation", "retail.sites", "retail.trace", "sites"]);
  for (const role of [...RETAIL_DESIGNATORS, ...VALUE_READERS]) assert.ok(INVENTORY_READERS.includes(role));
  assert.equal(INVENTORY_READERS.includes("dealer"), false);
  for (const s of BUNDLE_STATES) assert.ok(STATE_LABEL[s], s);
  for (const c of INTEGRITY_CODES) assert.ok(INTEGRITY_LABEL[c].label && INTEGRITY_LABEL[c].meaning, c);
  const sql = readFileSync(new URL("../supabase/migrations/20261215400000_phase10_inventory_authority.sql", import.meta.url), "utf8");
  assert.match(sql, new RegExp(`array\\[${INTEGRITY_CODES.map((c) => `'${c}'`).join(",")}\\]`), "the client and database list the same checks");
  assert.match(sql, new RegExp(`array\\[${BUNDLE_STATES.map((s) => `'${s}'`).join(",")}\\]`), "the client and database list the same bundle states");
});

test("P10 balance: reconciled within half a gram; trace without invoice amounts still parses", () => {
  assert.equal(reconciled(0), true); assert.equal(reconciled(0.0004), true); assert.equal(reconciled(-0.001), false); assert.equal(reconciled(1.5), false);
  const trace = {
    root: { id, bundle_number: "B-1", status: "transformed", kg: 57, pieces: 10, profile_code: "OM-2045", finish: "mill", origin: "opening_balance", production_job_id: null },
    transfers: [], transformations: [], bundles: [],
    sales: [{ bundle_id: id, bundle: "B-1-P1", posted_at: "2026-12-14T10:00:00+05:30", kg: 5.7, pieces: 1, invoice_id: id, invoice_number: "INV-1", invoice_status: "issued", customer: "Walk-in" }],
    balance: { started_kg: 57, merged_in_kg: 0, transformation_variance_kg: -0.2, sold_at_counter_kg: 5.7, dispatched_otherwise_kg: 0, on_hand_kg: 51.1, scrapped_kg: 0,
      consumed_against_reservations_kg: 0, unexplained_kg: 0, includes_merge: false, basis: "..." },
  };
  const parsed = traceSchema.parse(trace);
  assert.equal(parsed.financial, undefined); assert.equal(parsed.sales[0].grand_total, undefined);
});

test("P10 pages reach the database only through the server action and never send a company id", () => {
  for (const file of ["app/(dashboard)/inventory/authority/page.tsx", "app/(dashboard)/inventory/authority/bundles/page.tsx", "app/(dashboard)/inventory/authority/integrity/page.tsx",
    "app/(dashboard)/inventory/retail/page.tsx", "app/(dashboard)/inventory/retail/[id]/page.tsx", "components/modules/inventory/retail-sites.tsx"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /inventory_authority_command/, `${file} calls the action, not the RPC`);
    assert.doesNotMatch(source, /company_id/, file);
  }
  const action = readFileSync(new URL("../lib/actions/inventory-authority.ts", import.meta.url), "utf8");
  assert.match(action, /inventoryAuthorityCommandSchema\.safeParse/);
  assert.match(action, /context\.dealerId/);
  assert.match(action, /This feature is not available yet/);
});
