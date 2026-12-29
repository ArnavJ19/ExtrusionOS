import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { can } from "../lib/auth/permissions.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const { dieSchema, externalAluminiumSourceSchema, orderSchema, productionJobSchema } = require("../lib/validations/schemas.ts");

const numbers = ["die_diameter_mm", "die_thickness_mm", "die_stack_height_mm", "backer_diameter_mm", "bolster_diameter_mm", "bearing_length_mm",
  "entry_angle_degrees", "relief_angle_degrees", "tongue_ratio", "extrusion_ratio", "ccd_mm", "output_per_stroke_kg", "hardness_before_nitriding",
  "hardness_after_nitriding", "hrc_value", "hv_value", "billet_diameter_required_inch"];
const die = { die_number: "DX-501-D2", profile_id: "11111111-1111-4111-8111-111111111111", ownership_type: "company_owned", die_status: "received" };

test("a die saves with every optional number and the inspection left empty", () => {
  const result = dieSchema.safeParse({ ...die, dimensional_inspection_status: "", ...Object.fromEntries(numbers.map((key) => [key, ""])) });
  assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  for (const key of [...numbers, "dimensional_inspection_status"]) assert.equal(result.data[key], null, key);
});

test("a typed die number is kept, and a wrong one names its box", () => {
  assert.equal(dieSchema.parse({ ...die, die_diameter_mm: "220" }).die_diameter_mm, 220);
  for (const key of numbers) for (const value of ["0", "-1", "abc"]) {
    const issue = dieSchema.safeParse({ ...die, [key]: value }).error?.issues[0];
    assert.equal(issue?.path[0], key, `${key} accepted ${value}`);
    assert.doesNotMatch(issue.message, /^(Too small|Invalid input)/, key);
  }
});

test("everyone the Machines route lets in can read machines, and only managers can change them", () => {
  const roles = ["owner", "admin", "production_manager", "production", "factory_manager", "inventory_manager", "quality", "sales_manager", "sales", "dispatch_manager", "dispatch", "accounts", "viewer", "dealer_admin", "dealer_staff"];
  for (const role of roles) assert.equal(can(role, "read", "machine_maintenance"), hasRouteAccess("/machines", role), role);
  for (const action of ["create", "update"]) assert.deepEqual(roles.filter((role) => can(role, action, "machine_maintenance")), ["owner", "admin", "production_manager"]);
});

test("the job form asks only for order columns that a migration creates", () => {
  assert.doesNotMatch(readFileSync(new URL("../components/modules/operations/module-config.ts", import.meta.url), "utf8"), /customer_po_number/);
});

test("a job saves with the length per piece left empty, and refuses a zero length", () => {
  const field = productionJobSchema.shape?.length_per_piece_m ?? productionJobSchema._def.schema?.shape?.length_per_piece_m;
  assert.ok(field, "the job form still has a length per piece");
  assert.equal(field.parse(""), null);
  assert.equal(field.parse("6"), 6);
  assert.equal(field.safeParse("0").success, false);
});

test("an order without a billet diameter saves, because nobody can fill that box on the Edit page", () => {
  const order = { customer_id: "11111111-1111-4111-8111-111111111111", quote_id: "", production_profile_id: "", production_die_id: "", production_quantity_kg: 0, production_pieces: 0,
    order_date: "2026-12-29", expected_dispatch_date: "2027-01-09", priority: "normal", current_stage: "order_confirmed", order_value: 0, production_notes: "", notes: "" };
  for (const value of ["", null, undefined]) {
    const result = orderSchema.safeParse({ ...order, billet_diameter_required_inch: value });
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
    assert.equal(result.data.billet_diameter_required_inch, null);
  }
  assert.equal(orderSchema.parse({ ...order, billet_diameter_required_inch: "7" }).billet_diameter_required_inch, 7);
  assert.equal(orderSchema.safeParse({ ...order, billet_diameter_required_inch: "0" }).success, false);
});

test("aluminium chips save without a piece count; every other metal still needs one", () => {
  const chips = { item_type: "aluminum_chips", weight_kg: "500", unit: "kg", source_origin: "Local trader", quantity: "" };
  assert.equal(externalAluminiumSourceSchema.safeParse(chips).success, true);
  assert.equal(externalAluminiumSourceSchema.safeParse({ ...chips, item_type: "aluminum_ingot" }).error?.issues[0].path[0], "quantity");
});

test("a heat moves on only through the foundry save function, because staff may not write to the table", () => {
  const source = readFileSync(new URL("../lib/actions/foundry-workstream.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from\("foundry_batches"\)\s*\.(update|insert|delete)/);
  assert.match(source, /save_foundry_record/);
});

test("editing a record loads every value it saves, also the ones without a box", () => {
  const { moduleConfigs } = require("../components/modules/operations/module-config.ts");
  const { hiddenFormValues, moduleFormProjection } = require("../components/modules/operations/read-projections.ts");
  const loaded = (key) => moduleFormProjection(moduleConfigs[key]).split(", ");
  for (const [key, config] of Object.entries(moduleConfigs)) for (const name of Object.keys(config.defaultValues ?? {}))
    if (!config.fields?.find((field) => field.name === name)?.formOnly) assert.ok(loaded(key).includes(name), `${key}: ${name} would be saved as blank`);
  assert.deepEqual(hiddenFormValues(moduleConfigs.customers), ["shipping_address", "contact_person", "payment_terms"]);
  assert.deepEqual(hiddenFormValues(moduleConfigs.orders), ["current_stage"]);
});
