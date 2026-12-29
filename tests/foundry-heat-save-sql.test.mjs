import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createPhase4Fixture } from "../scripts/lib/fs-phase4-fixture.mjs";
import { ids } from "../scripts/lib/fs-planning-fixture.mjs";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const { foundryBatchSchema } = require("../lib/validations/schemas.ts");

// The heat form and save_foundry_record each keep their own list of fields. A field the form sends must be accepted.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

test("a new weighed heat saves with every field the form sends", async () => {
  const record = foundryBatchSchema.parse({ charge_basis: "weighed", furnace_number: "F1", batch_sequence: 9, production_date: "2026-12-26", scrap_id: "", external_source_id: "",
    scrap_percentage: 0, external_aluminium_percentage: 100, furnace_efficiency_percent: 80, alloy: "6063", temper: "T6", alloy_density_kg_m3: 2700,
    billet_length_mm: 5800, billet_diameter_mm: 152.4, billet_diameter_inch: 6, billet_count: 24, status: "planned" });
  delete record.batch_number;
  record.scrap_id = null; record.external_source_id = null;
  const rows = await f.asUser("select public.save_foundry_record('heat',$1,null,null,$2::jsonb) id", [f.next(), JSON.stringify(record)], ids.productionManager);
  const heat = (await f.db.query("select charge_basis,status from public.foundry_batches where id=$1", [(rows.rows ?? rows)[0].id])).rows[0];
  assert.deepEqual(heat, { charge_basis: "weighed", status: "planned" });
});
