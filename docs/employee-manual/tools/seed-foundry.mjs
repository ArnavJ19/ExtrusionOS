// Foundry records for Book 4: metal lots, a planned heat to walk through, a failed heat, recipes, tolerances, requests and sales. Made-up names only.
// Run after seed-production.mjs. Written through the app's own commands and rules wherever there is one.
import { loadState, q, rows, sql, uid, insert } from "./local.mjs";
const s = loadState(), U = k => s.users[k].id, C = s.company, problems = [];
const day = n => { const d = new Date(Date.now() + 5.5 * 36e5); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const at = (n, time) => new Date(`${day(n)}T${time}:00+05:30`).toISOString();
const act = (what, text, as) => { try { return sql(text, { as }); } catch (e) { problems.push(`${what}: ${e.message.split("\n").find(l => /ERROR/.test(l))?.slice(0, 260) ?? e.message.slice(0, 200)}`); } };
const put = (table, r, as = U("prodmanager")) => act(`${table} ${r.batch_number ?? r.source_number ?? r.scrap_number ?? r.name ?? ""}`, insert(table, { company_id: C, ...r }), as);
const call = (who, fn, ...a) => act(fn, `select public.${fn}(${a.join(",")})`, U(who)), j = v => `${q(JSON.stringify(v))}::jsonb`;

put("machines", { id: uid("machine:homog1"), machine_code: "MACH-2026-0020", machine_name: "Homogenising furnace 1", machine_type: "aging_oven", status: "active" });
put("treatment_recipes", { id: uid("recipe:homog"), recipe_code: "homog_6063", revision: 1, name: "6063 homogenising", process: "homogenising", target_temper: "T4", temp_min_c: 560, temp_max_c: 580, soak_min_minutes: 60, soak_max_minutes: 900, min_readings: 2, status: "approved", created_by: U("prodmanager"), approved_by: U("quality"), approved_at: at(-20, "12:00"), alloys: ["6063"] });
for (const [stage, kg, pc] of [["melting", 25, 3], ["extrusion", 10, 1.5], ["finishing", 5, 1], ["dispatch", 5, 0.5], ["plant", 50, 2]]) call("owner", "approve_metal_balance_tolerance", q(stage), kg, pc, q("Owner note of 1 December"));
call("quality", "draft_foundry_alloy_spec", q("6061"), q("Demo limits for training only"), j({ Si: { min: 0.4, max: 0.8 }, Mg: { min: 0.8, max: 1.2 }, Fe: { min: 0, max: 0.7 }, Cu: { min: 0.15, max: 0.4 } }));

call("owner", "approve_heat_recall_policy", q("quality"), q(U("quality")), q("Owner note of 1 December"));

// Bought metal and scrap from our own presses.
[["EXT-2026-0001", "aluminum_ingot", 6000, "Tapi Metals", "P1020"], ["EXT-2026-0002", "aluminum_wire_rods", 800, "Tapi Metals", "EC grade"]].forEach(([n, type, kg, from, alloy], i) =>
  put("foundry_external_aluminium_sources", { id: uid(`ext:${i + 1}`), source_number: n, item_type: type, weight_kg: kg, available_weight_kg: kg, quantity: i ? 40 : 240, unit: "kg", source_origin: from, received_date: day(-4 + i), alloy, quality_grade: "Good", status: "available", weighbridge_reference: `WB-22${10 + i}`, created_by: U("prodmanager") }));
[["SCR-2026-0101", "in_house", 5200, "clean", "Butt ends and crops, press 1"], ["SCR-2026-0102", "in_house", 380, "painted", "Coated rejects"]].forEach(([n, src, kg, ql, ref], i) =>
  put("foundry_aluminium_scrap", { id: uid(`scr:${i + 1}`), scrap_number: n, scrap_source: src, weight_kg: kg, available_weight_kg: kg, unit: "kg", scrap_quality: ql, received_date: day(-2), origin_reference: ref, status: "available", alloy: "6063", weighbridge_reference: `WB-23${10 + i}`, created_by: U("prodmanager") }));
call("quality", "record_foundry_lot_assay", q("external"), q(uid("ext:1")), j({ Si: 0.08, Fe: 0.12, Mg: 0.01 }), q("Mill certificate MC-771"));
call("quality", "record_foundry_lot_assay", q("scrap"), q(uid("scr:1")), j({ Si: 0.44, Fe: 0.2, Mg: 0.52 }), q("Lab slip L-118"));

// F1 is the heat the lessons follow from plan to billets. F2 failed its chemistry.
const heat = (key, n, d) => put("foundry_batches", { id: uid(`heat:${key}`), batch_number: `HT-2026-${n}`, heat_number: `HT-2026-${n}`, furnace_name: "Furnace 1", furnace_number: "F-1", production_date: day(d), alloy: "6063", temper: "T6", billet_length_mm: 5800, billet_diameter_mm: 152.4, billet_diameter_inch: 6, billet_count: 24, status: "planned", batch_sequence: Number(n), alloy_density_kg_m3: 2700, furnace_efficiency_percent: 90, extrusion_efficiency_percent: 75, charge_basis: "weighed", created_by: U("prodmanager") });
heat("F1", "0071", 0); heat("F2", "0072", -1);

call("owner", "foundry_intel_command", q("material.save"), j({ name: "Primary ingot P1020", kind: "primary_aluminium", composition: { Al: 99.7, Fe: 0.15, Si: 0.08, Mg: 0 }, certificate_reference: "MC-771" }));
call("owner", "foundry_intel_command", q("material.save"), j({ name: "Silicon metal", kind: "alloying_metal", composition: { Si: 98.5, Fe: 0.5, Mg: 0 }, certificate_reference: "MC-802" }));
call("owner", "foundry_intel_command", q("material.save"), j({ name: "Magnesium ingot", kind: "alloying_metal", composition: { Mg: 99.8, Fe: 0, Si: 0 }, certificate_reference: "MC-803" }));
call("prodmanager", "ap_scrap_receipt", q("types"), j({})); // the app adds its standard scrap types on first use
const type = rows("select id from foundry_scrap_types where name ilike 'Extrusion scrap%' limit 1")[0]?.id;
call("prodmanager", "ap_scrap_receipt", q("request"), j({ scrap_type_id: type, alloy: "6063", quantity_kg: 2500, required_by: day(4), purpose: "6063 charge for furnace 1 next week" }));
if (problems.length) { console.log(problems.join("\n")); process.exitCode = 1; }
console.log(rows("select (select count(*) from foundry_external_aluminium_sources) ext,(select count(*) from foundry_aluminium_scrap) scrap,(select count(*) from foundry_batches where charge_basis='weighed') heats,(select count(*) from foundry_charge_materials) materials,(select count(*) from foundry_scrap_requests) requests,(select count(*) from metal_balance_tolerances) tolerances,(select count(*) from foundry_lot_assays) assays"));
