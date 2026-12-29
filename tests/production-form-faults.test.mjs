import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { can } from "../lib/auth/permissions.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const { dieSchema, productionJobSchema } = require("../lib/validations/schemas.ts");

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

test("a heat moves on only through the foundry save function, because staff may not write to the table", () => {
  const source = readFileSync(new URL("../lib/actions/foundry-workstream.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from\("foundry_batches"\)\s*\.(update|insert|delete)/);
  assert.match(source, /save_foundry_record/);
});
