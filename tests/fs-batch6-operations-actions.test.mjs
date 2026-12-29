import assert from "node:assert/strict";
import test from "node:test";
import { createNov7ActionsFixture, ids, n7 } from "../scripts/lib/nov-batch7-actions-fixture.mjs";

test("Packaging metadata preserves current stock and deliberate changes compare the observed balance", async () => {
  const { actions, state } = createNov7ActionsFixture("../../lib/actions/operational-records.ts");
  const material = n7(90);
  const record = { material_name: "Stretch film", material_type: "stretch_film", unit: "m", current_stock: 10,
    reorder_level: 3, calculation_method: "per_profile_meter", consumption_rate: 2,
    company_id: ids.otherCompany, created_by: ids.production };
  const saved = { id: material, company_id: ids.company, created_by: ids.owner, current_stock: 15 };
  state.tableHandler = call => {
    assert.equal(call.table, "packaging_materials");
    if (call.filters.some(([, field, value]) => saved[field] !== value)) return { data: null, error: null };
    Object.assign(saved, call.update);
    return { data: { id: saved.id }, error: null };
  };

  const edit = (stock, observedStock) => actions.saveOperationalRecordAction({ module: "packaging_materials",
    recordId: material, record: { ...record, current_stock: stock }, observedStock });
  assert.equal((await edit(10, 10)).success, true);
  assert.equal(saved.current_stock, 15);
  assert.equal(saved.company_id, ids.company);
  assert.equal(saved.created_by, ids.owner);
  assert.equal("current_stock" in state.calls[0].update, false);

  const stale = await edit(12, 10);
  assert.equal(stale.success, false);
  assert.match(stale.error, /stock changed since you opened this form/i);
  assert.equal(saved.current_stock, 15);
  assert.ok(state.calls[1].filters.some(([, field, value]) => field === "current_stock" && value === 10));
  assert.equal((await edit(12, 15)).success, true);
  assert.equal(saved.current_stock, 12);

  state.context.role = "viewer";
  const rejected = await edit(5, 12);
  assert.equal(rejected.success, false);
  assert.equal(state.calls.length, 3);
});

test("The legacy operations saver cannot bypass the dedicated order action", async () => {
  const { actions, state } = createNov7ActionsFixture("../../lib/actions/operational-records.ts");
  const response = await actions.saveOperationalRecordAction({ module: "orders", recordId: n7(91), record: { current_stage: "closed" } });
  assert.equal(response.success, false);
  assert.equal(state.calls.length, 0);
});

test("Inventory creates with authenticated company scope and machine edits retain server-managed fields", async () => {
  const { actions, state } = createNov7ActionsFixture("../../lib/actions/operational-records.ts");
  const recordId = n7(92);
  state.tableHandler = () => ({ data: { id: recordId }, error: null });
  assert.equal((await actions.saveOperationalRecordAction({ module: "inventory", record: {
    item_code: "NAV-001", item_name: "Test packing stock", item_category: "packing_material", unit: "kg",
    company_id: ids.otherCompany, created_by: ids.production,
  } })).success, true);
  assert.equal(state.calls[0].insert.company_id, ids.company);
  assert.equal(Object.hasOwn(state.calls[0].insert, "created_by"), false);
  assert.equal((await actions.saveOperationalRecordAction({ module: "machines", recordId, record: {
    machine_name: "Press 1", machine_type: "extrusion_press", press_capacity_ton: 1500,
  } })).success, true);
  const { update } = state.calls[1];
  assert.equal(update.press_capacity_ton, 1500);
  for (const field of ["location", "notes", "is_active"]) assert.equal(Object.hasOwn(update, field), false);
});

test("An edit writes only what the form sent, so values without a box are never blanked", async () => {
  const { actions, state } = createNov7ActionsFixture("../../lib/actions/operational-records.ts");
  const recordId = n7(93);
  state.tableHandler = () => ({ data: { id: recordId }, error: null });
  const customer = { customer_name: "Aravalli Interiors", customer_type: "fabricator", gst_registration: "unregistered", notes: "" };
  const edited = await actions.saveOperationalRecordAction({ module: "customers", recordId, record: customer });
  assert.equal(edited.success, true, edited.error);
  const { update } = state.calls[0];
  assert.equal(update.notes, null, "a box the person emptied is still saved as empty");
  for (const field of ["shipping_address", "contact_person", "payment_terms", "phone"]) assert.equal(Object.hasOwn(update, field), false, field);
});
