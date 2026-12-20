import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { integrationMapSchema, integritySummarySchema, INTEGRATION_KEYS } from "../lib/systems-configurator/integration.ts";

// Phase 14 (migration 20261215800000): configurator manufacturing output is checked against the controlled profile,
// drawing, hardware, glass, quotation, customer and order records. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = (command, payload, actor = i.owner) => f.ap("configurator_integration_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const enumFirst = async (table, column) => (await f.db.query(`select e.enumlabel v from pg_type t join pg_enum e on e.enumtypid=t.oid join pg_attribute a on a.atttypid=t.oid
  join pg_class c on c.oid=a.attrelid where c.relname=$1 and a.attname=$2 order by e.enumsortorder limit 1`, [table, column])).rows[0].v;

async function configuration({ status = "calculated", customer = i.customer2, profile = i.profile2, kgm = null, code = null } = {}) {
  const id = f.next(); const series = f.next();
  const p = (await f.db.query("select profile_code, section_weight_kg_per_m w from aluminium_profiles where id=$1", [profile])).rows[0];
  await f.seed("insert into system_series(id,company_id,series_code,series_name,system_type) values($1,$2,$3,'P14 series','sliding_window')", [series, i.company, `P14-${series.slice(-4)}`]);
  await f.seed(`insert into system_configurations(id,company_id,customer_id,series_id,width_mm,height_mm,status,configuration_number,project_name,finish_type,created_by,internal_cost)
    values($1,$2,$3,$4,1800,1500,$5,$6,'Villa 14 sliding window','mill_finish',$7,12000)`, [id, i.company, customer, series, status, `SYS-14-${id.slice(-4)}`, i.sales]);
  await f.seed(`insert into system_profile_cuts(id,company_id,configuration_id,profile_id,component_role,profile_code,profile_name,cut_length_mm,quantity,total_length_m,section_weight_kg_per_m,total_weight_kg,stock_length_mm,sort_order)
    values($1,$2,$3,$4,$5,$6,'Outer frame',1800,2,3.6,$7,$8,6000,0)`, [f.next(), i.company, id, profile, await enumFirst("system_profile_cuts", "component_role"), code ?? p.profile_code, kgm ?? p.w, 3.6 * (kgm ?? p.w)]);
  return id;
}
const codes = async (id) => integrationMapSchema.parse(await cmd("configuration", { configuration_id: id })).findings.map((x) => x.code).sort();

test("P14 §45: a configuration built only from controlled records has no findings, and its integration map names all sixteen integrations", async () => {
  await f.seed("update aluminium_profiles set drawing_approval_status='approved', is_active=true where id=$1", [i.profile2]);
  const id = await configuration();
  const map = integrationMapSchema.parse(await cmd("configuration", { configuration_id: id }));
  assert.deepEqual(map.findings, []);
  assert.deepEqual(map.integrations.map((x) => x.key), [...INTEGRATION_KEYS]);
  const byKey = Object.fromEntries(map.integrations.map((x) => [x.key, x]));
  assert.equal(byKey.profile_master.state, "linked");
  assert.equal(byKey.drawing_revisions.state, "linked");
  assert.equal(byKey.cutting_lists.state, "linked");
  assert.equal(byKey.costing.state, "linked");
  assert.equal(byKey.quotations.state, "not_recorded", "a calculated configuration does not need a quotation yet");
  for (const key of ["hardware_procurement", "installation_documentation", "warranty"]) assert.equal(byKey[key].state, "not_in_release");
  // Drafts are not checked; cancelled configurations are not checked.
  const draft = await configuration({ status: "draft" });
  assert.equal((await codes(draft)).length, 0);
});

test("P14 §45: engineering drift is found — unlinked, inactive or unapproved profiles, weights off the master, uncontrolled hardware and glass", async () => {
  await f.seed("update aluminium_profiles set drawing_approval_status='pending' where id=$1", [i.profile2]);
  const w = (await f.db.query("select section_weight_kg_per_m w from aluminium_profiles where id=$1", [i.profile2])).rows[0].w;
  const id = await configuration({ kgm: Number(w) * 1.05, code: "OLD-CODE" });
  await f.seed(`insert into system_profile_cuts(id,company_id,configuration_id,profile_id,component_role,profile_code,profile_name,cut_length_mm,quantity,total_length_m,section_weight_kg_per_m,total_weight_kg,stock_length_mm,sort_order)
    values($1,$2,$3,null,$4,'FREE-TEXT','Typed profile',900,2,1.8,1.1,1.98,6000,1)`, [f.next(), i.company, id, await enumFirst("system_profile_cuts", "component_role")]);
  await f.seed("insert into system_hardware_bom(id,company_id,configuration_id,item_code,item_name,hardware_category,quantity,unit) values($1,$2,$3,'H-TYPED','Typed roller',$4,4,'pcs')",
    [f.next(), i.company, id, await enumFirst("system_hardware_bom", "hardware_category")]);
  const glass = f.next();
  await f.seed("insert into glass_items(id,company_id,glass_code,glass_name,glass_type,thickness_mm,rate_per_sqft,rate_per_sqm,is_active) values($1,$2,'GL-P14','Clear 6','clear',6,100,1076,true)", [glass, i.company]);
  await f.seed(`insert into system_glass_cuts(id,company_id,configuration_id,panel_index,glass_id,glass_label,width_mm,height_mm,area_sqm,area_sqft,quantity,rate,amount,thickness_mm)
    values($1,$2,$3,1,$4,'Clear',800,1400,1.12,12.06,1,100,1206,5)`, [f.next(), i.company, id, glass]);
  assert.deepEqual(await codes(id), ["glass_thickness_drift", "hardware_unlinked", "profile_code_drift", "profile_drawing_unapproved", "profile_unlinked", "profile_weight_drift"]);

  // Within the 2 % tolerance (D-35) the weight is not drift; a deactivated profile is.
  await f.seed("update system_profile_cuts set section_weight_kg_per_m=$2 where configuration_id=$1 and profile_id is not null", [id, Number(w) * 1.01]);
  await f.seed("update aluminium_profiles set is_active=false where id=$1", [i.profile2]);
  const after = await codes(id);
  assert.ok(!after.includes("profile_weight_drift"));
  assert.ok(after.includes("profile_inactive"));
  const map = integrationMapSchema.parse(await cmd("configuration", { configuration_id: id }));
  const byKey = Object.fromEntries(map.integrations.map((x) => [x.key, x]));
  for (const key of ["profile_master", "drawing_revisions", "hardware_library", "glass_specifications"]) assert.equal(byKey[key].state, "gap", key);
});

test("P14 §45: commercial and manufacturing records must be the controlled ones — quotation, customer, order lines and production hand-off", async () => {
  await f.seed("update aluminium_profiles set drawing_approval_status='approved', is_active=true where id=$1", [i.profile2]);
  const quoted = await configuration({ status: "quoted" });
  assert.deepEqual(await codes(quoted), ["quote_missing"]);

  const q = await f.reviewQuote({ total: 40000 });
  const quoteCustomer = (await f.db.query("select customer_id from quotes where id=$1", [q])).rows[0].customer_id;
  await f.seed("update system_configurations set quote_id=$2, customer_id=null where id=$1", [quoted, q]);
  assert.deepEqual(await codes(quoted), ["customer_mismatch"]);
  await f.seed("update system_configurations set customer_id=$2 where id=$1", [quoted, quoteCustomer]);
  assert.deepEqual(await codes(quoted), []);

  const o = await f.order({ kg: 300, customer: quoteCustomer });
  await f.seed("update system_configurations set order_id=$2, status='in_production' where id=$1", [quoted, o.order]);
  assert.deepEqual(await codes(quoted), ["not_handed_off", "order_without_lines"]);
  // A successful link (configuration_updated = true) is not stale by itself.
  await f.seed("insert into system_order_links(company_id,configuration_id,order_id,lines,linked_by,configuration_updated,linked_at) values($1,$2,$3,'[]',$4,true,clock_timestamp())", [i.company, quoted, o.order, i.sales]);
  assert.deepEqual(await codes(quoted), ["not_handed_off"]);
  // The output changing after the order lines were saved makes the link stale.
  // Linked cut lists are immutable, so the output revision counter is moved directly (as any later output change would).
  await f.seed(`insert into configuration_output_revisions(company_id,configuration_id,revision,updated_at) values($1,$2,1,clock_timestamp())
    on conflict(company_id,configuration_id) do update set revision=configuration_output_revisions.revision+1, updated_at=clock_timestamp()`, [i.company, quoted]);
  assert.deepEqual(await codes(quoted), ["not_handed_off", "order_link_stale"]);
  assert.equal(integrationMapSchema.parse(await cmd("configuration", { configuration_id: quoted })).released, false, "no approved snapshot, so not released");

  const summary = integritySummarySchema.parse(await cmd("summary", {}));
  assert.ok(summary.areas.manufacturing.configurations >= 1);
  const row = summary.rows.find((r) => r.configuration_id === quoted);
  assert.ok(row && row.codes.includes("order_link_stale") && row.href.endsWith("/integration"));
  assert.ok(summary.rows.length <= 10);
  const filtered = integritySummarySchema.parse(await cmd("summary", { area: "engineering" }));
  assert.ok(filtered.rows.every((r) => r.configuration_id !== quoted), "an area filter shows only that area's findings");
  const searched = integritySummarySchema.parse(await cmd("summary", { search: "no such project" }));
  assert.equal(searched.total, 0);
});

test("P14 security: signed-in configurator roles only; no other company's configuration; inputs validated; no money in the read", async () => {
  const id = await configuration();
  await refused(cmd("configuration", { configuration_id: id }, i.foreign), /not found|not permitted/);
  await refused(cmd("configuration", { configuration_id: "x" }), /must be a uuid/);
  await refused(cmd("summary", { area: "money" }), /Unknown area/);
  await refused(cmd("delete", {}), /Unknown configurator integration command/);
  const quality = await f.ap("configurator_integration_command", "summary", {}, i.quality).then(() => "allowed", (e) => e.message);
  assert.match(quality, /not permitted/);
  const read = JSON.stringify(await cmd("configuration", { configuration_id: id }, i.production));
  assert.doesNotMatch(read, /internal_cost|selling_price|margin|12000/);
  await refused(f.asUser("select private.p14_configuration_findings($1)", [i.company], i.owner), /permission denied/);
});
