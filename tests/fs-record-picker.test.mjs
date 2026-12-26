// FS-44: a choice list is searched on the server, inside the company, and never ends silently.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import { createNov7ActionsFixture } from "../scripts/lib/nov-batch7-actions-fixture.mjs";
import { pickerOption, pickerTerm } from "../lib/data/record-picker.ts";

const id = n => `7e600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const fixture = createNov7ActionsFixture("../../lib/actions/record-picker.ts");
const { state, actions } = fixture;
const customers = Array.from({ length: 45 }, (_, n) => ({ id: id(n), company_id: id(900), customer_name: `Customer ${String(n).padStart(2, "0")}`, company_name: null, deleted_at: null }));
function reset(role = "sales", extra = {}) {
  state.context = { companyId: id(900), userId: id(901), role, dealerId: null, ...extra }; state.authenticated = true;
  state.tables = { customers: [...customers, { ...customers[0], id: id(500), company_id: id(999), customer_name: "Customer other company" }] };
}

test("a search is bounded, says there is more, and keeps the chosen record", async () => {
  reset();
  const first = await actions.searchRecordsAction({ kind: "customer", query: "", selected: id(44) });
  assert.equal(first.success, true);
  assert.equal(first.more, true);
  assert.ok(first.options.length <= 31 && first.options.some(option => option.value === id(44)));
  assert.ok(!first.options.some(option => option.value === id(500)), "another company's customer");
  const found = await actions.searchRecordsAction({ kind: "customer", query: "Customer 07" });
  assert.deepEqual(found.options, [{ value: id(7), label: "Customer 07" }]);
});

test("dealers and malformed requests are refused", async () => {
  reset("dealer_admin", { dealerId: id(902) });
  assert.equal((await actions.searchRecordsAction({ kind: "customer" })).success, false);
  reset();
  for (const bad of [null, {}, { kind: "vendor" }, { kind: "customer", selected: "1" }, { kind: "customer", extra: 1 }]) assert.equal((await actions.searchRecordsAction(bad)).success, false);
});

test("a search cannot change the filter, and a label is never blank", () => {
  assert.equal(pickerTerm("a%,id.eq.1)(*"), "a id.eq.1");
  assert.equal(pickerOption("profile", { id: "abcdefgh-1", profile_code: "P-1", profile_name: null }).label, "P-1");
  assert.equal(pickerOption("customer", { id: "abcdefgh-1" }).label, "abcdefgh");
});

test("no page offers a customer, profile or die list cut off at a fixed number", () => {
  const cut = /(customerIdentities|profileIdentities|from\("(?:customers|aluminium_profiles|dies)"\))[^\n]*\.limit\((?:[2-9]\d{2}|\d{4,})\)/;
  const found = globSync("{app/(dashboard),components,lib/workflow}/**/*.{ts,tsx}").filter(file => readFileSync(file, "utf8").split("\n").some(line => cut.test(line))).map(file => file.replaceAll("\\", "/"));
  // The door and window configurator is being rebuilt separately and gets its own picker there.
  assert.deepEqual(found, ["app/(dashboard)/systems-configurator/projects/[id]/edit/page.tsx"], "use RecordPicker");
});
