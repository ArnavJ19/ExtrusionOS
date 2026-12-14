import test from "node:test";
import assert from "node:assert/strict";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { advisorInputsSchema } from "../lib/foundry/charge-advisor.ts";
import { costListSchema, costPreviewSchema, setupListSchema } from "../lib/workflow/foundry-intel.ts";

// Phase 6 §17–20 (migration 20261213950000) on the full migration chain: actual heat costing with credits carried once,
// maker-checker cost standards with variance, charge-advisor inputs that hide prices outside accounts, and
// charge-material / recovery setup. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const intel = (command, payload = {}, actor = i.accounts) => f.call("foundry_intel_command", command, payload, actor);
const refused = async (promise, pattern) => { await assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; }); };
const CONVERSION = { energy: { amount: 9000, reference: "Furnace meter 14 Dec" }, fuel: { amount: 6000, reference: "LDO issue 22" },
  consumables: { amount: 1000, reference: "Flux and filters" }, labour: { amount: 3000, reference: "Shift roster" },
  casting: { amount: 2000, reference: "Casting table" }, homogenizing: { amount: 1500, reference: "Oven 2 run" }, other: { amount: 0, reference: "none" } };

/** Heat 6063: 800 kg purchased scrap at 150/kg landed + 200 kg ingot at 240/kg landed; 960 good, 20 reject, 10 dross. */
async function costedHeatSetup({ inHouse = null } = {}) {
  const heat = f.next(), sheet = f.next(), bought = f.next(), ingot = f.next(), reject = f.next(), dross = f.next(), tag = heat.slice(-6);
  await f.seed(`insert into foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,scrap_quality,status,alloy,vendor_id,base_amount,freight_amount,discount_amount)
    values($1,$2,'SCR-P6-B'||$4,'incoming',1000,1000,'clean','available','6063',$3,148000,3000,1000)`, [bought, i.company, i.vendor, tag]);
  await f.seed(`insert into foundry_external_aluminium_sources(id,company_id,source_number,item_type,weight_kg,quantity,source_origin,alloy,status,base_amount)
    values($1,$2,'EXT-P6'||$3,'aluminum_ingot',500,20,'Smelter','6063','available',120000)`, [ingot, i.company, tag]);
  await f.seed(`insert into foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,scrap_quality,status,alloy,scrap_category)
    values($1,$2,'SCR-P6-R'||$4,'in_house',20,20,'clean','available','6063','saw_cut'),($3,$2,'SCR-P6-D'||$4,'in_house',10,10,'mixed','available','6063','dross')`, [reject, i.company, dross, tag]);
  await f.seed(`insert into foundry_batches(id,company_id,batch_number,batch_sequence,furnace_number,alloy,temper,billet_diameter_mm,billet_length_mm,billet_count,status,production_date)
    values($1,$2,'HEAT-P6-'||$3,1,'MF-01','6063','T5',177.8,750,20,'cast',current_date)`, [heat, i.company, tag]);
  await f.seed(`insert into foundry_charge_sheets(id,company_id,heat_id,alloy,charged_kg,predicted_chemistry,weighed_lots,reviewed_fingerprint,posted_by)
    values($1,$2,$3,'6063',$4,'{}','[]','fixture',$5)`, [sheet, i.company, heat, inHouse ? 1000 + inHouse.kg : 1000, i.production]);
  await f.seed(`insert into foundry_charge_lines(company_id,sheet_id,scrap_lot_id,external_lot_id,source_label,charge_kg,weight_reference)
    values($1,$2,$3,null,'SCR-P6-B',800,'WT-1'),($1,$2,null,$4,'EXT-P6',200,'WT-2')`, [i.company, sheet, bought, ingot]);
  if (inHouse) await f.seed(`insert into foundry_charge_lines(company_id,sheet_id,scrap_lot_id,external_lot_id,source_label,charge_kg,weight_reference)
    values($1,$2,$3,null,'In-house lot',$4,'WT-3')`, [i.company, sheet, inHouse.lot, inHouse.kg]);
  await f.seed(`insert into foundry_cast_results(company_id,foundry_batch_id,planned_billet_count,good_billet_count,rejected_billet_count,measured_good_weight_kg,
      theoretical_good_weight_kg,dross_kg,charged_kg,measured_reject_kg,reject_scrap_lot_id,dross_lot_id,recorded_by)
    values($1,$2,20,19,1,960,970,10,$3,20,$4,$5,$6)`, [i.company, heat, inHouse ? 1000 + inHouse.kg : 1000, reject, dross, i.production]);
  return { heat, bought, ingot, reject, dross };
}

test("heat cost: landed metal value, conversion, reject and dross credits give the actual cost per accepted kg", async () => {
  const { heat, reject, dross } = await costedHeatSetup();
  const incomplete = await intel("cost.preview", { heat_id: heat });
  assert.equal(incomplete.sheet.finalizable, false);
  assert.ok(incomplete.sheet.missing.some((m) => /conversion cost/i.test(m)) && incomplete.sheet.missing.some((m) => /dross credit/i.test(m)));
  await refused(intel("cost.finalize", { heat_id: heat }), /Heat cost is incomplete/);

  const preview = await intel("cost.preview", { heat_id: heat, conversion: CONVERSION, dross_credit_per_kg: 40 });
  const s = preview.sheet;
  assert.ok(costPreviewSchema.safeParse(preview).success, JSON.stringify(costPreviewSchema.safeParse(preview).error?.issues));
  // Metal: 800 x (148000+3000-1000)/1000 = 120000; 200 x 120000/500 = 48000. GST is not part of cost.
  assert.equal(Number(s.metal_cost), 168000);
  assert.equal(Number(s.conversion_cost), 22500);
  assert.equal(Number(s.melt_value_per_kg), 168);
  assert.equal(Number(s.reject_credit), 3360);
  assert.equal(Number(s.dross_credit), 400);
  assert.equal(Number(s.irrecoverable_kg), 10);
  assert.equal(Number(s.net_cost), 168000 + 22500 - 3360 - 400);
  assert.equal(Number(s.actual_per_kg), Number(((168000 + 22500 - 3360 - 400) / 960).toFixed(4)));
  assert.equal(s.standard, null, "no standard is invented");
  assert.equal(s.variance, null);

  await refused(intel("cost.finalize", { heat_id: heat, conversion: CONVERSION, dross_credit_per_kg: 40 }, i.production), /requires an authorised company user/);
  const done = await intel("cost.finalize", { heat_id: heat, conversion: CONVERSION, dross_credit_per_kg: 40 });
  assert.ok(done.id);
  const carried = (await f.db.query("select scrap_lot_id, value_per_kg::float v, basis from foundry_metal_values order by basis")).rows;
  assert.deepEqual(carried.map((r) => [r.scrap_lot_id, r.v, r.basis]), [[dross, 40, "heat_dross"], [reject, 168, "heat_reject"]]);
  await refused(intel("cost.finalize", { heat_id: heat, conversion: CONVERSION, dross_credit_per_kg: 40 }), /already costed/);
  const list = costListSchema.safeParse(await intel("cost.list"));
  assert.ok(list.success, JSON.stringify(list.error?.issues));
  assert.equal(list.data.costed[0].heat_id, heat);
  const fixed = costPreviewSchema.parse(await intel("cost.preview", { heat_id: heat }));
  assert.equal(fixed.final, true);
  await refused(f.raw("update foundry_heat_costs set net_cost = 1"), /immutable/);
  assert.equal((await one("select count(*)::int n from audit_logs where action='foundry_heat_cost.finalized' and entity_id=$1", [heat])).n, 1);
});

test("remelt: a credited reject lot is charged at its carried value, never revalued or credited twice", async () => {
  const first = await costedHeatSetup();
  await intel("cost.finalize", { heat_id: first.heat, conversion: CONVERSION, dross_credit_per_kg: 40 });
  await refused(intel("lot.value", { lot_id: first.reject, value_per_kg: 200, reference: "Manual try" }), /already carries a metal value/);
  await refused(intel("lot.value", { lot_id: first.bought, value_per_kg: 200, reference: "Manual try" }), /purchase bill/);
  const second = await costedHeatSetup({ inHouse: { lot: first.reject, kg: 20 } });
  const s = (await intel("cost.preview", { heat_id: second.heat, conversion: CONVERSION, dross_credit_per_kg: 40 })).sheet;
  const line = s.lines.find((l) => l.lot_id === first.reject);
  assert.equal(Number(line.value_per_kg), 168);
  assert.equal(line.basis, "heat_reject");
  assert.equal(Number(s.metal_cost), 168000 + 20 * 168);
  // An in-house lot without a value blocks the cost; accounts record it once.
  const loose = f.next();
  await f.seed(`insert into foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,scrap_quality,status,alloy)
    values($1,$2,'SCR-P6-L','in_house',50,50,'clean','available','6063')`, [loose, i.company]);
  const third = await costedHeatSetup({ inHouse: { lot: loose, kg: 50 } });
  const blocked = (await intel("cost.preview", { heat_id: third.heat, conversion: CONVERSION, dross_credit_per_kg: 40 })).sheet;
  assert.ok(blocked.missing.some((m) => /In-house lot: in-house lot has no recorded metal value/.test(m)));
  await intel("lot.value", { lot_id: loose, value_per_kg: 160, reference: "Press scrap at billet cost" });
  assert.equal((await intel("cost.preview", { heat_id: third.heat, conversion: CONVERSION, dross_credit_per_kg: 40 })).sheet.finalizable, true);
});

test("cost standards: a different person approves; variance is reported against the approved standard only", async () => {
  const { heat } = await costedHeatSetup();
  const proposed = await intel("standard.propose", { alloy: "6063", effective_from: "2020-01-01", metal_per_kg: 170, additions_per_kg: 0,
    conversion_per_kg: 22, credits_per_kg: 4, basis: "Budget 2026 for 6063 heats" });
  let s = (await intel("cost.preview", { heat_id: heat, conversion: CONVERSION, dross_credit_per_kg: 40 })).sheet;
  assert.equal(s.standard, null, "a proposed standard is not used");
  await refused(intel("standard.approve", { id: proposed.id }), /different person/);
  await intel("standard.approve", { id: proposed.id }, i.owner);
  await refused(f.raw("update foundry_cost_standards set metal_per_kg = 1 where id=$1", [proposed.id]), /fixed once proposed/);
  s = (await intel("cost.preview", { heat_id: heat, conversion: CONVERSION, dross_credit_per_kg: 40 })).sheet;
  assert.equal(Number(s.standard.total_per_kg), 188);
  assert.equal(Number(s.variance.total_per_kg), Number((Number(s.actual_per_kg) - 188).toFixed(4)));
  assert.equal(Number(s.variance.metal_per_kg), Number((168000 / 960 - 170).toFixed(4)));
});

test("pricing stays with accounts: foundry roles get the advisor without prices and cannot read cost tables", async () => {
  const { bought } = await costedHeatSetup();
  await f.seed(`insert into alloy_specifications(company_id,alloy,revision,source_reference,limits,status,created_by,approved_by,approved_at)
    values($1,'6063',1,'IS 733:2023 Table 1','{"Mg":{"min":0.45,"max":0.9},"Si":{"min":0.2,"max":0.6},"Fe":{"min":0,"max":0.35}}','approved',$2,$3,now())`, [i.company, i.quality, i.owner]);
  await f.seed("insert into foundry_lot_assays(company_id,scrap_lot_id,composition,certificate_reference,recorded_by) values($1,$2,'{\"Mg\":0.5,\"Si\":0.4,\"Fe\":0.2}','SPEC-1',$3)", [i.company, bought, i.quality]);
  const material = await intel("material.save", { name: "P1020 ingot", kind: "primary_aluminium", composition: { Mg: 0, Si: 0.08, Fe: 0.15 }, certificate_reference: "Mill cert 1" }, i.quality);
  await refused(intel("material.price", { material_id: material.id, cost_per_kg: 240, effective_from: "2020-01-01", reference: "PO 7" }, i.quality), /requires an authorised company user/);
  await intel("material.price", { material_id: material.id, cost_per_kg: 240, effective_from: "2020-01-01", reference: "PO 7" });
  await intel("recovery.set", { element: "Mg", recovery_percent: 92, assay_uncertainty_percent: 0.02, source_reference: "Trial heats Nov" }, i.quality);
  await refused(intel("material.save", { name: "Bad", kind: "master_alloy", composition: { Mg: 80, Si: 30 }, certificate_reference: "x1" }, i.quality), /total no more than 100/);

  const blind = await intel("advisor.inputs", { alloy: "6063" }, i.production);
  assert.equal(blind.can_see_cost, false);
  assert.ok(blind.lots.some((l) => l.lot_id === bought && l.composition.Mg === 0.5));
  assert.ok(blind.lots.every((l) => l.cost_per_kg === null) && blind.materials.every((m) => m.cost_per_kg === null));
  assert.equal(Number(blind.specification.revision), 1);
  assert.equal(Number(blind.recoveries.Mg.recovery_percent), 92);
  const priced = await intel("advisor.inputs", { alloy: "6063" }, i.accounts);
  for (const raw of [blind, priced]) { const parsed = advisorInputsSchema.safeParse(raw); assert.ok(parsed.success, JSON.stringify(parsed.error?.issues)); }
  const setup = setupListSchema.safeParse(await intel("setup.list", {}, i.production));
  assert.ok(setup.success, JSON.stringify(setup.error?.issues));
  assert.equal(setup.data.can_see_cost, false);
  assert.equal(setup.data.materials[0].cost_per_kg, null);
  assert.equal(Number(priced.lots.find((l) => l.lot_id === bought).cost_per_kg), 150);
  assert.equal(Number(priced.materials[0].cost_per_kg), 240);

  for (const table of ["foundry_heat_costs", "foundry_cost_standards", "foundry_metal_values", "foundry_charge_material_prices"]) {
    assert.equal((await f.asUser(`select count(*)::int n from ${table}`, [], i.production))[0].n, 0, table);
  }
  assert.equal((await f.asUser("select count(*)::int n from foundry_charge_material_prices", [], i.accounts))[0].n, 1);
  assert.equal((await f.asUser("select count(*)::int n from foundry_charge_materials", [], i.production))[0].n, 1);
  await assert.rejects(f.asUser("insert into foundry_element_recoveries(company_id,element,recovery_percent,assay_uncertainty_percent,source_reference,set_by) values($1,'Si',99,0,'x1',$2)", [i.company, i.production], i.quality));
  await refused(intel("cost.preview", { heat_id: f.next() }, i.quality), /requires an authorised company user/);
});
