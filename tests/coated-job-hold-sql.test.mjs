import test from "node:test";
import assert from "node:assert/strict";
import { mustChooseRejectionSource } from "../lib/workflow/nonconforming.ts";
import { createAutopilotFixture, apIds as i, istDay } from "../scripts/lib/autopilot-batch1-fixture.mjs";

// A lot held on a powder-coated or anodized job (migration 20261229130000): the hold can be released before, during and
// after coating, rejected metal is not sent for coating, and QC after coating stays the approval. All triggers run.
let f;
let seq = 1000;
const id = () => `0e291300-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const q = async (sql, p = []) => (await f.db.query(sql, p)).rows;
const one = async (sql, p = []) => (await q(sql, p))[0];
async function seed(sql, p = []) {
  await f.db.exec("set session_replication_role = replica");
  await f.db.query(sql, p);
  await f.db.exec("set session_replication_role = origin");
}
const qc = (command, payload, actor = i.quality) => f.call("quality_containment_command", command, payload, actor);
const move = (job, status, extra = {}) => f.asUser("select public.transition_finishing_job_atomic($1,$2,$3,$4,$5,$6,$7,$8) id",
  [job, status, extra.vendor ?? null, extra.sent ?? null, extra.received ?? null, extra.output ?? null, extra.rejected ?? null, extra.remarks ?? null], i.production);
const inspect = (record, actor = i.quality) => f.asUser("select public.save_quality_inspection($1,null,null,$2) id", [id(), record], actor);
const num = Number;
const day = offset => istDay(offset);
const M = "0e291300-0000-4000-8000-000000000001";

test.before(async () => {
  f = await createAutopilotFixture();
  await seed("insert into machines(id,company_id,machine_name,machine_type,status,is_active) values($1,$2,'Press A','extrusion_press','active',true)", [M, i.company]);
});
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

/** A completed job with its automatic coating plan for the whole output. */
async function coatedJob({ type = "powder_coating", kg = 1000 } = {}) {
  const o = id(), line = id(), job = id(), plan = id();
  await seed(`insert into orders(id,company_id,order_number,customer_id,order_date,expected_dispatch_date,priority,current_stage,manufacturing_weight_kg,requested_weight_kg,production_quantity_kg)
    values($1,$2,$3,$4,current_date,current_date+10,'normal','extruded',$5,$5,$5)`, [o, i.company, `SO-CH-${o.slice(-4)}`, i.customer2, kg]);
  await seed("insert into order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg,section_weight_kg_per_m) values($1,$2,$3,$4,$5,'Sliding track',100,6,$6,0.95)",
    [line, i.company, o, i.profile2, i.die, kg]);
  await seed(`insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,die_id,machine_id,status,planned_date,planned_quantity_kg,actual_quantity_kg,actual_pieces,actual_meters,completed_at,job_number,finishing_type)
    values($1,$2,$3,$4,$5,$6,$7,'completed',current_date,$8,$8,100,600,now(),$9,$10)`, [job, i.company, o, line, i.profile2, i.die, M, kg, `JOB-CH-${job.slice(-4)}`, type]);
  if (type !== "mill_finish") await seed(`insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,planned_date,input_weight_kg,output_weight_kg,rejection_weight_kg,status)
    values($1,$2,$3,$4,$5,current_date,$6,0,0,'planned')`, [plan, i.company, o, job, type, kg]);
  return { order: o, job, plan, line };
}
const hold = (job, extra = {}) => qc("open", { job_id: job, scope_kg: 1000, stage: "first_stage", defect: "Wall thickness below drawing minimum", defect_kind: "non_destructive", ...extra });
async function results(c, list) { for (const [ref, result, kg] of list) await qc("result", { id: c.id, reference: ref, result, quantity_kg: kg, method: "Micrometer on every piece" }); }
const release = (c, extra = {}) => qc("release", { id: c.id, note: "Every bundle measured one by one", ...extra });
async function coat(a, { output, rejected = 0 }) {
  await move(a.plan, "sent_to_vendor", { vendor: i.vendor, sent: day(-4) });
  await move(a.plan, "in_process");
  await move(a.plan, "received", { received: day(-2), output, rejected, remarks: "Counted and weighed on return" });
  await move(a.plan, "completed", { received: day(-2) });
}
const records = job => q("select status, quantity_checked_kg::float kg, finishing_job_id is not null coated from quality_inspections where production_job_id=$1 order by status, kg", [job]);

for (const type of ["powder_coating", "anodizing"]) test(`${type}: a hold before coating is released, and rejected metal leaves the coating plan`, async () => {
  const a = await coatedJob({ type });
  const c = await hold(a.job);
  await results(c, [["B1", "accepted", 800], ["B2", "rejected", 200]]);
  const detail = await qc("get", { id: c.id });
  assert.equal(detail.qc_after_coating, true);
  assert.deepEqual(detail.rejection_sources.map(s => [s.source, num(s.room_kg)]), [["before_coating", 1000]]);
  const r = await release(c);
  assert.deepEqual([r.status, num(r.accepted_kg), num(r.rejected_kg), num(r.held_kg), r.final_qc_after_coating, r.plan_results_required], ["resolved", 800, 200, 0, true, false]);
  assert.deepEqual(await records(a.job), [{ status: "rejected", kg: 200, coated: false }], "releasing does not approve material that still has to be coated");
  assert.deepEqual((await q("select kind, status, quantity_kg::float kg from material_lots where containment_id=$1 and kind<>'production' order by kind", [c.id])).map(l => [l.kind, l.status, l.kg]),
    [["accepted", "released", 800], ["rejected", "rejected", 200]]);
  const plan = await one("select status, input_weight_kg::float kg, remarks from finishing_jobs where id=$1", [a.plan]);
  assert.deepEqual([plan.status, plan.kg], ["planned", 800]);
  assert.match(plan.remarks, /200 kg rejected before coating/);
  const rejected = await one("select id from quality_inspections where production_job_id=$1", [a.job]);
  assert.equal((await f.call("remelt_command", "propose", { source_type: "qc_reject", source_id: rejected.id, quantity_kg: 200, reason: "Wall below minimum" }, i.quality)).status, "proposed");

  // The good part goes on: coated, received, then approved by final QC as usual.
  await coat(a, { output: 790, rejected: 10 });
  await inspect({ production_job_id: a.job, finishing_job_id: a.plan, profile_id: i.profile2, quantity_checked_kg: 790, status: "approved", batch_number: "CT-1", surface_finish_ok: true, inspection_date: new Date().toISOString() });
  const flow = (await one("select private.olo_job_quality_flow($1,$2) k", [i.company, a.job])).k;
  assert.deepEqual([num(flow.held_kg), num(flow.awaiting_decision_kg), num(flow.approved_kg)], [0, 0, 790], "nothing of the job still waits for QC");
});

test("a whole lot rejected before coating closes its coating plan, and nothing of it can be sent", async () => {
  const a = await coatedJob();
  const c = await hold(a.job, { defect_kind: "destructive", sampling_reference: "SP-01", required_samples: 2 });
  await qc("result", { id: c.id, reference: "S1", result: "rejected", method: "Webster hardness" });
  const r = await release(c, { decision: "reject_lot" });
  assert.deepEqual([r.status, num(r.rejected_kg), r.final_qc_after_coating], ["resolved", 1000, false]);
  assert.equal((await one("select status from finishing_jobs where id=$1", [a.plan])).status, "not_required");
  await assert.rejects(() => move(a.plan, "sent_to_vendor", { vendor: i.vendor, sent: day(-4) }));
  await assert.rejects(() => f.db.query(`insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,planned_date,input_weight_kg,output_weight_kg,rejection_weight_kg,status)
    values($1,$2,$3,$4,'powder_coating',current_date,100,0,0,'planned')`, [id(), i.company, a.order, a.job]), /rejected before coating|exceeds captured production/);
});

test("a hold placed while the lot is away for coating waits for the coating receipt and is then released on it", async () => {
  const a = await coatedJob();
  await move(a.plan, "sent_to_vendor", { vendor: i.vendor, sent: day(-4) });
  const c = await hold(a.job);
  await results(c, [["B1", "accepted", 850], ["B2", "rejected", 150]]);
  await assert.rejects(() => release(c), /1000 kg of this job is with coating\. Record its coating receipt first/);
  await move(a.plan, "in_process");
  await move(a.plan, "received", { received: day(-2), output: 900, rejected: 100, remarks: "Coater rejected 100 kg" });
  await move(a.plan, "completed", { received: day(-2) });
  const start = async () => {
    await f.db.exec("savepoint pack");
    try { await f.db.query("update packaging_jobs set status='in_progress' where production_job_id=$1", [a.job]); } finally { await f.db.exec("rollback to savepoint pack"); }
  };
  assert.equal((await one("select status from packaging_jobs where production_job_id=$1", [a.job])).status, "scheduled", "the receipt queues its packing");
  await assert.rejects(start, /under QC containment/, "packing cannot start while the lot is held");
  const r = await release(c);
  assert.deepEqual([r.status, num(r.rejected_kg)], ["resolved", 150]);
  assert.deepEqual(await records(a.job), [{ status: "rejected", kg: 150, coated: true }]);
  const approve = kg => inspect({ production_job_id: a.job, finishing_job_id: a.plan, profile_id: i.profile2, quantity_checked_kg: kg, status: "approved", batch_number: "CT-2", surface_finish_ok: true, inspection_date: new Date().toISOString() });
  await assert.rejects(() => approve(900), /exceeds available source output/, "rejected metal cannot be approved afterwards");
  await approve(750);
});

test("metal the coater already rejected does not leave the hold stuck", async () => {
  const a = await coatedJob();
  await move(a.plan, "sent_to_vendor", { vendor: i.vendor, sent: day(-4) });
  const c = await hold(a.job);
  await move(a.plan, "in_process");
  await move(a.plan, "received", { received: day(-2), output: 900, rejected: 100, remarks: "Coater rejected 100 kg" });
  await move(a.plan, "completed", { received: day(-2) });
  await results(c, [["B1", "rejected", 1000]]);
  const r = await release(c);
  assert.equal(r.status, "resolved");
  assert.deepEqual(await records(a.job), [{ status: "rejected", kg: 900, coated: true }], "the 100 kg keeps its own coating rejection");
});

test("with part of the job coated, the person says where the rejected material is", async () => {
  const a = await coatedJob();
  await seed("update finishing_jobs set input_weight_kg=600 where id=$1", [a.plan]);
  await coat(a, { output: 600 });
  const c = await hold(a.job);
  await results(c, [["B1", "accepted", 900], ["B2", "rejected", 100]]);
  const { rejection_sources: from } = await qc("get", { id: c.id });
  assert.deepEqual(from.map(s => [s.source, num(s.room_kg)]), [["before_coating", 400], [a.plan, 600]]);
  assert.equal(mustChooseRejectionSource(from, 100), true, "the screen asks the same question");
  assert.equal(mustChooseRejectionSource(from, 500), true, "also when only one place could hold all of it");
  await assert.rejects(() => release(c), /Choose where the rejected material is now/);
  await assert.rejects(() => release(c, { rejected_from: id() }), /no longer holds undecided material/);
  await release(c, { rejected_from: a.plan });
  assert.deepEqual(await records(a.job), [{ status: "rejected", kg: 100, coated: true }]);
});

test("held material cannot be sent for coating until quality decides it", async () => {
  const a = await coatedJob();
  const send = () => move(a.plan, "sent_to_vendor", { vendor: i.vendor, sent: day(-4) });
  const c = await hold(a.job, { scope_kg: 300 });
  await assert.rejects(send, /under QC containment QCH\/.* and cannot be sent for coating until quality decides it/);
  await assert.rejects(() => move(a.plan, "in_process"), /cannot be sent for coating/, "coating in our own shop is stopped too");
  await results(c, [["B1", "accepted", 200]]);
  assert.equal((await release(c)).status, "partially_resolved");
  await assert.rejects(send, /100 kg of this job is still held under QC containment/, "the plan is for the whole output, part of which is still held");
  await results(c, [["B2", "rejected", 100]]);
  assert.equal((await release(c)).status, "resolved");
  await send();
  assert.equal(num((await one("select input_weight_kg kg from finishing_jobs where id=$1", [a.plan])).kg), 900);
});

test("a cancelled hold frees the job for coating", async () => {
  const a = await coatedJob();
  const c = await hold(a.job);
  await qc("cancel", { id: c.id, reason: "Opened on the wrong job by mistake" });
  await move(a.plan, "in_process");
});

test("a rounding remainder of the coating weight is no reason to ask", async () => {
  const a = await coatedJob();
  await seed("update finishing_jobs set input_weight_kg=999.4 where id=$1", [a.plan]);
  await coat(a, { output: 999.4 });
  const c = await hold(a.job);
  await results(c, [["B1", "accepted", 900], ["B2", "rejected", 100]]);
  const { rejection_sources: from } = await qc("get", { id: c.id });
  assert.equal(from.length, 2);
  assert.equal(mustChooseRejectionSource(from, 100), false);
  await release(c);
  assert.deepEqual(await records(a.job), [{ status: "rejected", kg: 100, coated: true }]);
});

test("output that final QC already approved cannot be put on hold, coated or not", async () => {
  const a = await coatedJob();
  await coat(a, { output: 1000 });
  await inspect({ production_job_id: a.job, finishing_job_id: a.plan, profile_id: i.profile2, quantity_checked_kg: 1000, status: "approved", batch_number: "CT-3", surface_finish_ok: true, inspection_date: new Date().toISOString() });
  await assert.rejects(() => hold(a.job), /not yet dispositioned by QC/);
  assert.ok(!(await qc("candidates", {})).rows.some(row => row.job_id === a.job));
  const b = await coatedJob();
  await coat(b, { output: 900, rejected: 100 });
  await assert.rejects(() => hold(b.job), /between 0 and the 900 kg/, "what the coater rejected is decided already");
});

const finalQc = (a, kg) => inspect({ production_job_id: a.job, finishing_job_id: a.plan, profile_id: i.profile2, quantity_checked_kg: kg, status: "approved", batch_number: "CT-P", surface_finish_ok: true, inspection_date: new Date().toISOString() });
test("after a partial release final QC approves the released coated weight, and not the part still held", async () => {
  const a = await coatedJob();
  await coat(a, { output: 1000 });
  const c = await hold(a.job);
  await assert.rejects(() => finalQc(a, 100), /under QC containment/, "nothing is released yet");
  await results(c, [["B1", "accepted", 600]]);
  assert.equal((await release(c)).status, "partially_resolved");
  await assert.rejects(() => finalQc(a, 601), /under QC containment/);
  await finalQc(a, 600);
  await assert.rejects(() => finalQc(a, 1), /under QC containment/);
});

test("a rejection from two places makes two lots, each with the results that fit it", async () => {
  const a = await coatedJob();
  await seed("update finishing_jobs set input_weight_kg=600 where id=$1", [a.plan]);
  await coat(a, { output: 600 });
  const c = await hold(a.job);
  await results(c, [["B1", "accepted", 500], ["B2", "rejected", 400], ["B3", "rejected", 100]]);
  await release(c, { rejected_from: "before_coating" });
  const lots = await q(`select l.quantity_kg::float kg, (select string_agg(r.reference, ',') from containment_results r where r.released_lot_id=l.id) refs
    from material_lots l where l.containment_id=$1 and l.kind='rejected' order by l.quantity_kg desc`, [c.id]);
  assert.deepEqual(lots, [{ kg: 400, refs: "B2" }, { kg: 100, refs: "B3" }]);
  assert.equal((await one("select count(*)::int n from containment_results where containment_id=$1 and released_lot_id is null", [c.id])).n, 0);
});

test("lots assigned to order lines do not leave the hold stuck, and stop at the weight that is still good", async () => {
  const a = await coatedJob();
  const line = id(), other = id();
  await seed("insert into production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg,allocation_id,actual_quantity_kg,actual_pieces,actual_meters) values($1,$2,$3,1000,$4,1000,100,600)", [i.company, a.job, a.line, line]);
  await seed("update finishing_jobs set production_allocation_id=$2, lot_root_id=id, input_weight_kg=600, issued_pieces=60, issued_length_m=360, lot_source_reference='Lot slip 1', allocated_by=$3 where id=$1", [a.plan, line, i.production]);
  await seed(`insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,planned_date,input_weight_kg,output_weight_kg,rejection_weight_kg,status,production_allocation_id,lot_root_id,issued_pieces,issued_length_m,lot_source_reference,allocated_by)
    values($1,$2,$3,$4,'powder_coating',current_date,400,0,0,'planned',$5,$1,40,240,'Lot slip 2',$6)`, [other, i.company, a.order, a.job, line, i.production]);
  const c = await hold(a.job);
  await results(c, [["B1", "accepted", 900], ["B2", "rejected", 100]]);
  assert.equal((await release(c)).status, "resolved", "no coating receipt is asked for lots that never left");
  await move(a.plan, "in_process");
  await assert.rejects(() => move(other, "in_process"), /100 kg of this job was rejected before coating/);
});

test("a mill-finish hold still ends with a QC approval, and an ordinary inspection still needs its coating receipt", async () => {
  const mill = await coatedJob({ type: "mill_finish" });
  const c = await hold(mill.job);
  await results(c, [["B1", "accepted", 700], ["B2", "rejected", 300]]);
  const r = await release(c);
  assert.equal(r.final_qc_after_coating, false);
  assert.deepEqual((await records(mill.job)).map(x => [x.status, x.kg]), [["approved", 700], ["rejected", 300]]);
  const a = await coatedJob();
  for (const status of ["approved", "rejected"]) await assert.rejects(() => inspect({ production_job_id: a.job, profile_id: i.profile2, quantity_checked_kg: 100, status, batch_number: "X",
    surface_finish_ok: status === "approved", notes: "Rejected without a receipt", inspection_date: new Date().toISOString() }), /must link a final accepted finishing receipt/);
  await assert.rejects(() => qc("release", { id: c.id, note: "Every bundle measured one by one" }, i.production), e => e.code === "42501");
});
