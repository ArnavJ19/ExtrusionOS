// Quality records for Book 5: approved plans, a dispatched order, bought billets, an aged batch, an NCR threshold. Made-up names only.
// Run after seed-foundry.mjs. Written through the app's own commands wherever there is one.
import { insert, loadState, q, rows, sql, uid } from "./local.mjs";
const s = loadState(), U = k => s.users[k].id, C = s.company, problems = [];
const day = n => { const d = new Date(Date.now() + 5.5 * 36e5); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const at = (n, time) => new Date(`${day(n)}T${time}:00+05:30`).toISOString(), j = v => `${q(JSON.stringify(v))}::jsonb`;
const note = (what, e) => problems.push(`${what}: ${e.message.split("\n").find(l => /ERROR/.test(l))?.slice(0, 300) ?? e.message.slice(0, 200)}`);
const call = (who, fn, ...a) => { try { return rows(`select public.${fn}(${a.join(",")}) r`, { as: U(who) })[0]?.r; } catch (e) { note(`${fn} ${a[0]}`, e); } };
const put = (table, r) => { try { sql(insert(table, { company_id: C, ...r }), { replica: true }); } catch (e) { note(table, e); } };

// Two approved plans: the company default and one for the heat sink. One draft waits for approval.
const plan = (key, profile, items, approve) => {
  call("quality", "inspection_plan_command", q("plan.save_draft"), j({ plan_id: uid(`plan:${key}`), profile_id: profile, sampling_instruction: "First piece, then one piece every 50 pushes", items }));
  if (approve) call("owner", "inspection_plan_command", q("plan.approve"), j({ plan_id: uid(`plan:${key}`) }));
};
const items = (wall, weight) => [
  { characteristic: "Wall thickness", unit: "mm", nominal: wall, lower_limit: +(wall - 0.15).toFixed(2), upper_limit: +(wall + 0.15).toFixed(2), method: "Vernier at 3 points", critical: true },
  { characteristic: "Weight per metre", unit: "kg/m", nominal: weight, lower_limit: +(weight * 0.95).toFixed(3), upper_limit: +(weight * 1.05).toFixed(3), method: "One metre on the scale", critical: true },
  { characteristic: "Hardness", unit: "HW", nominal: 12, lower_limit: 10, upper_limit: 16, method: "Webster gun, 3 readings", critical: true },
  { characteristic: "Surface", unit: "visual", nominal: "", lower_limit: "", upper_limit: "", method: "Daylight, one arm away", critical: true }];
const w = c => Number(rows(`select section_weight_kg_per_m w from aluminium_profiles where profile_code=${q(c)}`)[0].w);
plan("DX-401", uid("profile:DX-401"), items(1.6, w("DX-401")), true); plan("DX-102", uid("profile:DX-102"), items(1.4, w("DX-102")), true); plan("DX-501", uid("profile:DX-501"), items(2, w("DX-501")), true);
plan("DX-601", uid("profile:DX-601"), items(1.3, w("DX-601")), false);

// Orders 0104 and 0105 left the factory.
[["0104", "DX-102", "delivered", -9, 1560.24], ["0105", "DX-501", "dispatched", -2, 992.88]].forEach(([n, code, status, d, kg], k) => {
  const id = uid(`dispatch:${n}`), each = +(kg / 4).toFixed(3);
  put("dispatches", { id, order_id: uid(`order:${n}`), dispatch_number: `D-2026-000${k + 1}`, dispatch_date: day(d), number_of_bundles: 4, total_weight_kg: kg, total_tare_weight_kg: 0, transporter_name: "Sheetal Transport", vehicle_number: `MH12CD34${k}5`, driver_name: "Demo driver", delivery_status: status, actual_dispatched_at: at(d, "17:00"), delivered_at: status === "delivered" ? at(d + 1, "11:00") : null, created_by: U("dispatchmanager") });
  for (let i = 1; i <= 4; i++) put("packing_list_items", { id: uid(`pack:${n}:${i}`), dispatch_id: id, profile_id: uid(`profile:${code}`), bundle_number: `B-${n}-${i}`, number_of_pieces: 60, gross_weight_kg: each, tare_weight_kg: 0 });
});

// Billets bought from outside, waiting for their mill certificate.
put("outsourced_billet_batches", { id: uid("outs:1"), batch_number: "OB-2026-0001", vendor_id: rows("select id from vendors where vendor_name='Narmada Billets'")[0].id, received_date: day(-3), alloy: "6063", temper: "F", billet_count: 40, billet_diameter_inch: 6, billet_diameter_mm: 152.4, billet_length_mm: 700, weight_kg: 1379.04, status: "received", created_by: U("stores") });

call("quality", "ap_ncr", q("save_settings"), j({ job_reject_percent: 5, job_reject_kg: 100, receipt_reject_percent: 4 }));

// Reviewed commands are previewed first, then committed, exactly as the screens do.
const act = (who, fn, mutation) => {
  const request_id = crypto.randomUUID(), p = call(who, fn, q("preview"), j({ request_id, mutation }));
  return p && call(who, fn, q("commit"), j({ request_id, fingerprint: p.fingerprint }));
};
const one = (t, where) => rows(`select id from ${t} where ${where} limit 1`)[0]?.id;

// Inspections: 25 earlier readings for the control chart, then jobs in each state.
const job = n => uid(`job:${n}`), person = "Meena Joshi";
const inspect = (key, n, code, kg, values, status, d, extra = {}) => {
  const id = uid(`insp:${key}`), plan = one("inspection_plans", `status='approved' and profile_id=${q(uid(`profile:${code}`))}`);
  put("quality_inspections", { id, production_job_id: job(n), profile_id: uid(`profile:${code}`), inspection_date: at(d, "10:30"), quantity_checked_kg: kg, surface_finish_ok: true, status, inspector_name: person, batch_number: `PJ-2026-${n}`, inspector_id: U("quality"), inspector_user_id: U("quality"), inspection_plan_id: plan ?? null, die_id: uid(`die:${code}-D1`), created_at: at(d, "10:30"), ...extra });
  if (plan && values) rows(`select id, unit, lower_limit lo, upper_limit hi from inspection_plan_items where plan_id=${q(plan)} order by seq`).forEach((it, i) => put("inspection_results", { id: uid(`res:${key}:${i}`), inspection_id: id, plan_id: plan, item_id: it.id, observed: it.unit === "visual" ? null : values[i], visual_ok: it.unit === "visual" ? true : null, outcome: it.unit === "visual" || (values[i] >= it.lo && values[i] <= it.hi) ? "pass" : "fail", recorded_by: U("quality"), recorded_by_name: person, recorded_at: at(d, "10:40") }));
  return id;
};
const save = (id, status, more = {}) => { const r = rows(`select to_jsonb(i) r from quality_inspections i where id=${q(id)}`)[0].r; return call("quality", "save_quality_inspection", q(crypto.randomUUID()), q(id), q(r.updated_at), j({ production_job_id: r.production_job_id, profile_id: r.profile_id, inspection_date: r.inspection_date, quantity_checked_kg: r.quantity_checked_kg, surface_finish_ok: true, batch_number: r.batch_number, status, ...more })); };
save(inspect("0202", "0202", "DX-102", 1560.24, [1.41, w("DX-102"), 12.5], "pending", -10), "approved");
save(inspect("0207", "0207", "DX-401", 1500, [1.62, w("DX-401"), 12], "pending", -1), "approved");
inspect("0203", "0203", "DX-501", 200, null, "pending", 0);

// One oven batch, finished and reviewed, so that final QC is due.
const lot = act("prodmanager", "specialist_command", { action: "treat.create", recipe_id: uid("recipe:t6"), machine_id: one("machines", "machine_name='Ageing oven 1'"), inputs: [{ job_id: job("0207"), kg: 1500 }], load_note: "Two racks, spacers between layers" });
const oven = one("treatment_batches", "true");
if (oven) {
  act("prodmanager", "specialist_command", { action: "treat.start", id: oven });
  [175, 178].forEach(t => act("prodmanager", "specialist_command", { action: "treat.observe", id: oven, temperature_c: t, instrument_ref: "TC-01" }));
  sql(`update treatment_batches set created_at=created_at-interval '7 hours', started_at=started_at-interval '6 hours' where id=${q(oven)}; update treatment_observations set observed_at=observed_at-interval '3 hours' where batch_id=${q(oven)}`, { replica: true });
  act("prodmanager", "specialist_command", { action: "treat.end", id: oven, interrupted: false, note: "Cycle complete, racks out" });
  act("quality", "specialist_command", { action: "treat.review", id: oven, outcomes: [{ input_id: one("treatment_inputs", `batch_id=${q(oven)}`), accepted_kg: 1500, rejected_kg: 0, retreat_kg: 0 }], accept_deviation: false, note: "Temperatures inside the recipe" });
}

// Press samples on the running heat sink job.
const p501 = one("inspection_plans", `status='approved' and profile_id=${q(uid("profile:DX-501"))}`);
[["first_after_die_change", null, true], ["every_n_pushes", 50, false], ["last_piece", null, false]].forEach(([kind, n, blocks], i) => put("inspection_sampling_triggers", { id: uid(`trig:${i}`), plan_id: p501, kind, every_n: n, blocks_release: blocks, status: "active", created_by: U("quality") }));
[["0", 1], ["1", 50], ["1", 100]].forEach(([i, push], n) => sql(`select private.ap2_sample_require(${q(C)}, ${q(job("0208"))}, t, 'demo:${n}', ${push}, null, null) from inspection_sampling_triggers t where id=${q(uid(`trig:${i}`))}`));

// 27 press samples of the last heat sink job, so that the control chart has something to show.
const its = rows(`select id, unit, nominal n from inspection_plan_items where plan_id=${q(p501)} order by seq`);
const chart = [];
for (let i = 0; i < 27; i++) {
  const id = uid(`smp:${i}`), when = at(-14, `${String(8 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);
  chart.push(insert("qc_sample_requirements", { company_id: C, id, production_job_id: job("0203"), trigger_id: uid("trig:1"), plan_id: p501, kind: "every_n_pushes", occurrence_key: `old:${i}`, at_push: i + 1, due_at: when, blocks_release: false, status: "recorded", recorded_by: U("quality"), recorded_at: when }));
  its.forEach((it, k) => chart.push(insert("qc_sample_results", { company_id: C, recorded_by: U("quality"), recorded_at: when, id: uid(`smr:${i}:${k}`), requirement_id: id, item_id: it.id, ...(it.unit === "visual" ? { visual_ok: true } : { observed: +(it.n * (1 + [0.004, -0.006, 0.01, -0.002, 0.007, -0.009, 0.001][i % 7] + (i > 19 ? 0.018 : 0))).toFixed(3) }), outcome: "pass" })));
}
try { sql(chart.join(";\n"), { replica: true }); } catch (e) { note("chart", e); }

// Bought billets on a purchase order: 1,400 kg received, nothing decided yet.
const vendor = name => one("vendors", `vendor_name=${q(name)}`), hash = "0".repeat(64);
put("purchase_orders", { id: uid("po:1"), vendor_id: vendor("Narmada Billets"), vendor_name_snapshot: "Narmada Billets", po_number: "PO-2026-0041", order_date: day(-12), status: "open", idempotency_key: uid("po:1:k"), request_hash: hash, created_by: U("stores"), updated_by: U("stores") });
put("purchase_order_lines", { id: uid("pol:1"), purchase_order_id: uid("po:1"), line_number: 1, description: "6063 billet 6 inch", specification: "6063 F, 152 mm", unit: "kg", ordered_quantity: 2800, unit_rate: 215, gst_percent: 18 });
put("purchase_receipts", { id: uid("rcpt:1"), purchase_order_id: uid("po:1"), receipt_date: day(-1), reference: "CH-7781", idempotency_key: uid("rcpt:1:k"), request_hash: hash, created_by: U("stores") });
put("purchase_receipt_lines", { id: uid("rcl:1"), receipt_id: uid("rcpt:1"), purchase_order_id: uid("po:1"), purchase_order_line_id: uid("pol:1"), received_quantity: 1400, accepted_quantity: 0, rejected_quantity: 0, held_quantity: 1400 });

// Instruments, a laboratory, shade reference, a recurring problem and the compliance registers.
put("vendors", { id: uid("vendor:lab"), vendor_name: "Shuddh Metal Laboratory", vendor_type: "other", is_active: true });
[["VC-01", "Vernier caliper 150 mm", "mm", 0, 150], ["WH-01", "Webster hardness gun", "HW", 0, 20], ["SC-01", "Sample scale", "kg/m", 0, 15]].forEach(([code, name, unit, a, b], i) => {
  act("quality", "assurance_command", { action: "instrument.register", code, name, unit, range_min: a, range_max: b, location: "QC room", note: "Bought for the QC room" });
  if (i < 2) act("quality", "assurance_command", { action: "instrument.check", instrument_id: one("measuring_instruments", `code=${q(code)}`), checked_on: day(-200 - i * 140), valid_until: day(i ? 12 : 165), result: "pass", certificate_ref: `CAL-26-0${i + 1}`, note: "Yearly calibration" });
});
put("competencies", { id: uid("comp:1"), code: "VERNIER", name: "Vernier reading", is_active: true, created_by: U("owner") });
put("compliance_standards", { id: uid("std:1"), standard_code: "IS 733", standard_name: "Wrought aluminium bars, rods and sections", product_category: "Extruded sections", description: "Check the current edition before use", is_applicable: true });
put("calibration_records", { id: uid("cal:1"), equipment_name: "Webster hardness gun", equipment_id_code: "WH-01", calibration_date: day(-340), next_due_date: day(12), calibrated_by: "Shuddh Metal Laboratory", status: "due_soon" });
put("calibration_records", { id: uid("cal:2"), equipment_name: "Vernier caliper 150 mm", equipment_id_code: "VC-01", calibration_date: day(-200), next_due_date: day(165), calibrated_by: "Shuddh Metal Laboratory", status: "valid" });
put("compliance_audit_records", { id: uid("aud:1"), audit_name: "Internal quality audit", audit_type: "internal", audit_date: day(-20), auditor_name: "Kavita Nair", status: "completed", findings: "Two gauges without a sticker", corrective_actions: "Stickers fixed" });
if (problems.length) { console.log(problems.join("\n")); process.exitCode = 1; }
console.log(rows("select (select count(*) from inspection_plans where status='approved') plans,(select count(*) from inspection_plans where status='draft') drafts,(select count(*) from dispatches) dispatches,(select count(*) from packing_list_items) bundles,(select count(*) from outsourced_billet_batches) bought,(select count(*) from ncr_settings) thresholds,(select string_agg(distinct status,',') from quality_inspections) insp,(select string_agg(status,',') from treatment_batches) oven,(select count(*) from qc_sample_requirements) samples,(select count(*) from measuring_instruments) instruments,(select count(*) from purchase_receipt_lines) receipts"));
