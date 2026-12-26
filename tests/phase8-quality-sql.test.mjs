import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture, ids } from "../scripts/lib/fs-phase4-fixture.mjs";
import { analyticsSchema, decisionSchema, descendantsSchema, documentPageSchema, restrictionPageSchema } from "../lib/quality/release.ts";

// Phase 8 §24–26 (migration 20261215100000) on the full migration chain: the release decision over the existing holds,
// restrictions enforced at movements, concessions with a second approver, genealogy additions, engineering documents,
// first-pass yield and SPC capability gating. Synthetic data only.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const q = (command, payload = {}, actor = ids.quality) => f.ap("quality_release_command", command, payload, actor);
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
/** Seeds run with triggers suspended, so lineage edges are filled from the source view as the triggers would. */
const syncEdges = () => f.raw("insert into lineage_edges select * from private.fs_trace_source_edges where quantity_kg is null or quantity_kg >= 0 on conflict do nothing");

/** A completed, QC-approved, packaged job on a fresh order, and a released stock bundle made from it. */
async function madeStock() {
  const o = await f.order({});
  const job = await f.readyJob({ order: o.order, line: o.line, kg: 570 });
  const stock = f.next();
  await f.seed(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,quantity_pieces,total_weight_kg,bundle_number,status,origin_type,alloy,temper,qc_status,piece_length_m,production_job_id)
    values($1,$2,$3,'mill_finish',120,20,114,$4,'available','production_surplus','6063','T5','released',6,$5)`, [stock, ids.company, ids.profile2, `STK-P8-${stock.slice(-4)}`, job]);
  await syncEdges();
  return { ...o, job, stock };
}

test("decision: released material reads clean; a final-inspection hold and a recall on an ancestor both show with their source", async () => {
  const m = await madeStock();
  const clean = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock }));
  assert.equal(clean.released, true, JSON.stringify(clean.holds));
  assert.ok(clean.lineage_records >= 2);

  await f.seed("update profile_stock_batches set qc_status='on_hold' where id=$1", [m.stock]);
  const held = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock }));
  assert.equal(held.released, false);
  assert.deepEqual(held.holds.map((h) => h.code), ["final_inspection"]);
  await f.seed("update profile_stock_batches set qc_status='released' where id=$1", [m.stock]);

  const evidence = f.next();
  await f.seed(`insert into quality_recalls(company_id,source_kind,source_id,evidence_id,reason,owner_id) values($1,'job',$2,$3,'Failed hardness on the job sample',$4)`,
    [ids.company, m.job, evidence, ids.quality]);
  const recalled = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock }));
  assert.ok(recalled.holds.some((h) => h.code === "recall" && /recall hold/.test(h.reason)));
  await refused(q("decision", { kind: "stock", id: f.next() }), /unavailable/);
  await f.seed("update app_users set dealer_id=gen_random_uuid() where id=$1", [ids.dealer]); // a working dealer login, refused by its role
  await refused(q("decision", { kind: "stock", id: m.stock }, ids.dealer), /permission|not permitted|role/i);
});

test("restrictions: identity and supplier restrictions hold descendants; a customer restriction holds only that customer; a different person lifts", async () => {
  const m = await madeStock();
  const opened = await q("restriction.open", { restriction_kind: "material_identity", subject_kind: "job", subject_id: m.job, reason: "Billet tags on this job were swapped at the press" });
  assert.ok(opened.id);
  assert.equal(Number(opened.descendants) >= 1, true);
  let d = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock }));
  assert.equal(d.released, false);
  assert.equal(d.holds[0].code, "restriction_material_identity");
  assert.equal(Number((await one("select count(*) n from audit_logs where entity_id=$1 and action='quality_restriction.opened'", [opened.id])).n), 1);

  await refused(q("restriction.open", { restriction_kind: "material_identity", subject_kind: "job", subject_id: m.job, reason: "Same restriction a second time" }), /duplicate|already|unique/i);
  await refused(q("restriction.lift", { id: opened.id, note: "Tags reconciled against the press log" }), /different person/);
  await refused(q("restriction.lift", { id: opened.id, note: "Tags reconciled against the press log" }, ids.production), /not permitted|role/i);
  await q("restriction.lift", { id: opened.id, note: "Tags reconciled against the press log" }, ids.owner);
  d = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock }));
  assert.equal(d.released, true);
  await refused(f.raw("update quality_material_restrictions set reason='Rewritten reason text' where id=$1", [opened.id]), /fixed/);

  const cust = await q("restriction.open", { restriction_kind: "customer", subject_kind: "stock", subject_id: m.stock, customer_id: ids.customer,
    reason: "Customer requires primary-metal billets only" });
  const other = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock, customer_id: ids.customer2 }));
  assert.equal(other.released, true);
  const anyone = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock }));
  assert.equal(anyone.released, true, JSON.stringify(anyone.holds));
  assert.equal(anyone.advisories[0].code, "restriction_customer");
  const blocked = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock, customer_id: ids.customer }));
  assert.equal(blocked.released, false);
  assert.equal(blocked.holds[0].restriction_id, cust.id);

  const list = restrictionPageSchema.parse(await q("restriction.list", { state: "all" }));
  assert.equal(list.total, 2);
  assert.equal(restrictionPageSchema.parse(await q("restriction.list", {})).total, 1);
});

test("concessions: only customer and drawing restrictions, a second approver, an expiry, and never past a recall", async () => {
  const m = await madeStock();
  const cust = await q("restriction.open", { restriction_kind: "customer", subject_kind: "stock", subject_id: m.stock, customer_id: ids.customer,
    reason: "Customer requires primary-metal billets only" });
  const ident = await q("restriction.open", { restriction_kind: "material_identity", subject_kind: "stock", subject_id: m.stock, reason: "Bundle label unreadable" });
  const today = (await one("select private.ist_today()::text d")).d;
  await refused(q("concession.request", { restriction_id: ident.id, customer_id: ids.customer, reason: "Customer will accept it anyway", valid_until: today }), /Only a customer or drawing-revision/);
  await refused(q("concession.request", { restriction_id: cust.id, customer_id: ids.customer2, reason: "Wrong customer on purpose", valid_until: today }), /only be waived for that customer/);
  const asked = await q("concession.request", { restriction_id: cust.id, customer_id: ids.customer, reason: "Customer QA accepted by email ref 4471", valid_until: today }, ids.dispatchManager);
  await refused(q("concession.approve", { id: asked.id, note: "Self approval" }, ids.dispatchManager), /not permitted|role|different person/i);
  await refused(q("concession.approve", { id: asked.id, note: "Checked email" }, ids.production), /not permitted|role/i);
  await q("concession.approve", { id: asked.id, note: "Checked customer email 4471" });
  await q("restriction.lift", { id: ident.id, note: "Label reprinted from the packing record" }, ids.owner);
  const d = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock, customer_id: ids.customer }));
  assert.equal(d.released, true, JSON.stringify(d.holds));
  assert.equal(d.concessions.length, 1);
  await refused(f.raw("update quality_concessions set valid_until=valid_until+30 where id=$1", [asked.id]), /fixed/);

  // A recall is never waived.
  await f.seed(`insert into quality_recalls(company_id,source_kind,source_id,evidence_id,reason,owner_id) values($1,'stock',$2,$3,'Customer complaint on this bundle',$4)`,
    [ids.company, m.stock, f.next(), ids.quality]);
  const recalled = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock, customer_id: ids.customer }));
  assert.equal(recalled.released, false);
  assert.ok(recalled.holds.some((h) => h.code === "recall"));

  await q("concession.revoke", { id: asked.id, note: "Customer withdrew acceptance" });
  const after = decisionSchema.parse(await q("decision", { kind: "stock", id: m.stock, customer_id: ids.customer }));
  assert.ok(after.holds.some((h) => h.code === "restriction_customer"));
});

test("enforcement: a restriction refuses stock transfer, production start and dispatch of restricted material", async () => {
  const m = await madeStock();
  await q("restriction.open", { restriction_kind: "material_identity", subject_kind: "job", subject_id: m.job, reason: "Billet tags on this job were swapped at the press" });
  await refused(f.raw("select private.p8_assert_unrestricted($1,'stock',$2,null,'Stock transfer')", [ids.company, m.stock]), /Stock transfer refused\. Material identity/);
  // Dispatch of the job's output.
  const dispatch = f.next();
  await f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles) values($1,$2,$3,$4,current_date,'pending',114,1)`,
    [dispatch, ids.company, m.order, `DC-P8-${dispatch.slice(-4)}`]);
  await refused(f.raw(`insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,order_item_id,source_kind,source_record_id,source_line_id)
    values($1,$2,$3,$4,'B-P8-1',20,120,6,120,$5,'production',$6,$7)`, [f.next(), ids.company, dispatch, ids.profile2, m.line, m.order, m.job]), /Dispatch refused\. Material identity/);

  // Production start of a planned job made to a restricted drawing revision.
  const planned = (await f.job({})).job;
  await refused(q("restriction.open", { restriction_kind: "drawing_revision", subject_kind: "drawing_revision", subject_id: f.next(), reason: "Superseded section dimension" }), /Drawing revision is unavailable/);
  await q("restriction.open", { restriction_kind: "material_identity", subject_kind: "job", subject_id: planned, reason: "Order line and job profile disagree" });
  await refused(f.raw("update production_jobs set status='in_progress' where id=$1", [planned]), /Production start refused\. Material identity/);
});

test("genealogy: treatment, returns, remelt, supplier and customer appear; descendants list dispatches and customers", async () => {
  const m = await madeStock();
  const dispatch = f.next(), item = f.next();
  await f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles,actual_dispatched_at) values($1,$2,$3,$4,current_date,'dispatched',114,1,now())`,
    [dispatch, ids.company, m.order, `DC-P8-${dispatch.slice(-4)}`]);
  await f.seed(`insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,order_item_id,source_kind,source_record_id,profile_stock_batch_id)
    values($1,$2,$3,$4,'B-P8-2',20,120,6,120,$5,'dealer_stock',$6,$7)`, [item, ids.company, dispatch, ids.profile2, m.line, m.order, m.stock]);
  await syncEdges();
  const customerEdge = await one("select material from lineage_edges where source_table='dispatches' and source_id=$1 and child_kind='customer'", [dispatch]);
  assert.equal(customerEdge.material, false);
  const down = descendantsSchema.parse(await q("descendants", { kind: "job", id: m.job }));
  assert.ok(down.nodes.some((n) => n.kind === "stock" && n.id === m.stock));
  assert.ok(down.dispatches.some((x) => x.id === dispatch));
  assert.equal(down.customers.length, 1);
  const node = await one("select label from private.fs_trace_nodes where kind='customer' and id=(select customer_id from orders where id=$1)", [m.order]);
  assert.ok(node.label);
});

test("engineering documents: prepared by one person, approved by another; approving a new revision supersedes the old", async () => {
  const doc = { document_kind: "control_plan", document_number: "CP-OM-0142", revision: "A", title: "Control plan for the sliding track",
    profile_id: ids.profile2, reference: "Document control register, QA office" };
  const a = await q("document.prepare", doc, ids.productionManager);
  await refused(q("document.prepare", doc, ids.productionManager), /duplicate|unique|already/i);
  await refused(q("document.approve", { id: a.id, note: "Reviewed against the PFMEA" }, ids.productionManager), /not permitted|role|different person/i);
  await q("document.approve", { id: a.id, note: "Reviewed against the PFMEA" });
  await refused(f.raw("update quality_engineering_documents set title='Changed after approval' where id=$1", [a.id]), /fixed/);
  const b = await q("document.prepare", { ...doc, revision: "B" }, ids.productionManager);
  await q("document.approve", { id: b.id, note: "Added the ageing check" });
  const list = documentPageSchema.parse(await q("document.list", { kind: "control_plan" }));
  assert.deepEqual(list.rows.map((r) => `${r.revision}:${r.status}`).sort(), ["A:superseded", "B:approved"]);
  await refused(q("document.prepare", { ...doc, revision: "C", customer_required: true }, ids.productionManager), /check|customer/i);
});

test("analytics: first-pass yield counts first final inspections only and flags small samples; scrap Pareto from postings", async () => {
  const m = await madeStock();
  const today = (await one("select private.ist_today()::text d")).d;
  const a = analyticsSchema.parse(await q("analytics", { from: today, to: today }));
  assert.ok(a.first_pass.inspected_jobs >= 1);
  assert.equal(a.first_pass.sufficient, false);
  assert.ok(a.first_pass.first_pass_jobs <= a.first_pass.inspected_jobs);
  await refused(q("analytics", { from: "2025-01-01", to: today }), /at most one year/);
  void m;
});

test("SPC capability: the chart withholds Cpk below 25 readings and states why", async () => {
  const keys = await f.db.query("select item_id, subgroup from private.ap8_spc_keys($1) limit 1", [ids.company]);
  if (!keys.rows.length) return;
  const chart = (await one("select private.ap8_spc_chart($1,$2,$3) c", [ids.company, keys.rows[0].item_id, keys.rows[0].subgroup])).c;
  assert.ok("capability_note" in chart);
  if (chart.count < 25) { assert.equal(chart.cpk, null); assert.equal(chart.ppk, null); }
});
