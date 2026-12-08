import assert from "node:assert/strict";
import test from "node:test";
import { createPressFixture, nid, pIds as ids } from "../scripts/lib/autopilot-batch2-fixture.mjs";
import { nids as staff } from "../scripts/lib/nov-batch3-fixture.mjs";

const day = "2026-11-24T10:00:00+05:30";

test("keyed stock inspections and job evidence gate reservations and packing", { timeout: 150_000 }, async (t) => {
  const f = await createPressFixture();
  try {
    await f.start();
    const save = (requestId, record, actor = ids.quality, inspection = null, version = null) => f.asUser(
      "select public.save_quality_inspection($1,$2,$3,$4) id", [requestId, inspection, version, record], actor);
    const query = async (sql, params = []) => (await f.db.query(sql, params)).rows;
    const currentVersion = async (id) => (await query("select updated_at::text version from quality_inspections where id=$1", [id]))[0].version;
    const holds = () => f.asUser("select * from public.get_dispatch_quality_holds($1)", [ids.order], staff.dispatch);
    const observations = { inspection_date: day, surface_finish_ok: true, status: "pending" };

    await f.db.exec("set local session_replication_role = replica");
    await query("update production_jobs set status='completed',actual_quantity_kg=22.040,actual_pieces=4,actual_meters=23.2 where id=$1", [ids.jobA]);
    await query("update foundry_billets set status='consumed' where id=$1", [ids.billets[0]]);
    await query("insert into production_billet_issues(company_id,production_job_id,billet_id,issued_by) values($1,$2,$3,$4),($1,$2,$5,$4)",
      [ids.company, ids.jobA, ids.billets[0], ids.production, ids.billets[1]]);
    await query(`insert into order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m,
      section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,finishing_type)
      values($1,$2,$3,$4,'FS8 test order line',4,5.8,0.95,22.040,22.040,350,18,'mill_finish')`, [nid(99700), ids.company, ids.order, ids.profile2]);
    await f.db.exec("set local session_replication_role = origin");

    const open = (number) => f.asUser("select public.record_opening_stock_batch($1,'mill_finish',11.020,2,5.8,'6063','T5',$2,'Rack Q','Signed test count sheet QA-8') id",
      [ids.profile2, number], ids.owner);
    const [stock] = await open("FS8-BATCH-A");
    const [sibling] = await open("FS8-BATCH-B");
    const inspected = { ...observations, profile_stock_batch_id: stock.id, quantity_checked_kg: 11.020 };
    const draft = nid(99701);
    const reserve = (batch, reservation, weight = 5.510) => f.asUser(`insert into profile_stock_reservations(id,company_id,profile_stock_batch_id,profile_id,order_id,
      reserved_weight_kg,reserved_length_m,reserved_pieces,status,created_by) values($1,$2,$3,$4,$5,$6,5.8,1,'active',$7) returning id`,
      [reservation, ids.company, batch, ids.profile2, ids.order, weight, ids.owner], ids.owner);
    const tag = (reservation, tagId) => f.asUser("select public.physical_bundle_command('bundle.record',$1) result", [{ id: tagId,
      order_id: ids.order, source_line_id: reservation, source_kind: "reservation", bundle_number: `FS8-${tagId.slice(-4)}`,
      number_of_pieces: 1, net_length_m: 5.8, gross_weight_kg: 6.510, tare_weight_kg: 1 }], staff.dispatch);

    await t.test("rejects untrusted writes and stale or inexact observations", async () => {
      for (const actor of [ids.sales, ids.inactive, ids.dealer, ids.productionManager]) {
        await assert.rejects(save(draft, inspected, actor), { code: "42501" });
      }
      await assert.rejects(save(draft, inspected, ids.foreign), { code: "P0002" });
      await assert.rejects(save(draft, { ...inspected, inspector_id: ids.owner }), /valid inspection observations/i);
      await assert.rejects(save(draft, { ...inspected, quantity_checked_kg: 11.019 }), /current on-hand weight/i);
      await assert.rejects(save(draft, { ...inspected, production_job_id: ids.jobA }), /choose one inspection source/i);
      await assert.rejects(f.asUser("insert into quality_inspections(company_id,profile_id) values($1,$2)", [ids.company, ids.profile2], ids.quality), { code: "42501" });
      await assert.rejects(reserve(stock.id, nid(99702)), /QC hold/i);
      assert.deepEqual(await save(draft, inspected), [{ id: draft }]);
      assert.deepEqual(await save(draft, inspected), [{ id: draft }]);
      await assert.rejects(save(draft, { ...inspected, notes: "Different observations" }), { code: "23505" });
      await assert.rejects(save(nid(99703), inspected), /pending inspection/i);
      await assert.rejects(save(nid(99703), inspected, ids.quality, draft, day), /inspection changed/i);
      await assert.rejects(f.asUser("update quality_inspections set status='approved' where id=$1", [draft], ids.owner), { code: "42501" });
      assert.deepEqual(await f.asUser("select id from quality_inspections where id=$1", [draft], ids.dealer), []);
      assert.deepEqual(await f.asUser("select id from quality_inspections where id=$1", [draft], ids.foreign), []);
      assert.deepEqual(await query("select profile_stock_batch_id,inspector_id,inspection_plan_id,production_job_id from quality_inspections where id=$1", [draft]), [{
        profile_stock_batch_id: stock.id, inspector_id: ids.quality, inspection_plan_id: ids.plan, production_job_id: null,
      }]);
    });

    await t.test("uses the pinned plan for approval and releases the exact batch only", async () => {
      const approved = { ...inspected, status: "approved" };
      const approval = nid(99704);
      const version = await currentVersion(draft);
      await assert.rejects(save(approval, { ...approved, surface_finish_ok: false }, ids.quality, draft, version), /passing surface/i);
      await assert.rejects(save(approval, approved, ids.quality, draft, version), /planned results are missing|\d+ missing and \d+ out-of-limit results/i);

      await query("update inspection_plans set status='superseded',superseded_at=clock_timestamp() where id=$1", [ids.plan]);
      await query(`insert into inspection_plans(id,company_id,profile_id,version,status,sampling_instruction,created_by,approved_by,approved_at)
        values($1,$2,$3,2,'approved','Revised test-only instructions',$4,$5,now())`, [nid(99708), ids.company, ids.profile2, ids.quality, ids.owner]);
      const [evaluation] = await f.asUser("select public.inspection_plan_command('inspection.plan',$1) r", [{ inspection_id: draft }], ids.quality);
      assert.equal(evaluation.r.plan_id, ids.plan);
      await f.asUser("select public.inspection_plan_command('results.record',$1)", [{ inspection_id: draft, plan_id: ids.plan,
        results: [{ item_id: ids.item1, observed: 1.4 }, { item_id: ids.item2, visual_ok: true }] }], ids.quality);
      const evidence = await query(`select plan_id,staff_id,result_kind,outcome from quality_result_history where source_id=$1
        and result_kind='plan_observation' order by id`, [draft]);
      assert.deepEqual(evidence, Array.from({ length: 2 }, () => ({ plan_id: ids.plan, staff_id: ids.quality, result_kind: "plan_observation", outcome: "pass" })));
      assert.deepEqual(await save(approval, approved, ids.owner, draft, version), [{ id: draft }]);
      assert.deepEqual(await save(approval, approved, ids.owner, draft, version), [{ id: draft }]);
      const rows = await query("select id, qc_status, qc_released_by from profile_stock_batches where id=any($1) order by bundle_number", [[stock.id, sibling.id]]);
      assert.deepEqual(rows.map(row => [row.id, row.qc_status, row.qc_released_by]), [[stock.id, "released", ids.owner], [sibling.id, "on_hold", null]]);
      const [{ lot }] = await f.asUser("select public.get_lot_release_evidence($1,null) lot", [stock.id], ids.owner);
      assert.deepEqual([lot.current_inspection_id, lot.hold_reason, lot.observation_count], [draft, null, 2]);
      await assert.rejects(reserve(sibling.id, nid(99705)), /QC hold/i);
    });

    await t.test("a new hold applies to existing reservations and tags without moving any metal", async () => {
      const reservation = nid(99706);
      await reserve(stock.id, reservation);
      await tag(reservation, nid(99707));
      assert.deepEqual(await holds(), []);
      await assert.rejects(save(nid(99709), { ...inspected, status: "rejected", notes: "Surface coating peeled" }), /open reservations/i);
      await save(nid(99709), { ...inspected, status: "rework", notes: "Surface coating peeled" });
      assert.deepEqual(await holds(), [{ source_kind: "reservation", source_id: reservation, reason: "stock_hold" }]);
      await assert.rejects(tag(reservation, nid(99710)), /QC hold|latest inspection on this stock batch is rework/i);
      await assert.rejects(f.asUser("select public.save_ready_dispatch_atomic(null,$1,$2)", [{ order_id: ids.order, dispatch_date: "2026-11-24",
        total_weight_kg: 5.51, total_tare_weight_kg: 1 }, [{ source_kind: "reservation", source_line_id: reservation, source_record_id: ids.order,
        reservation_id: reservation, profile_stock_batch_id: stock.id, profile_id: ids.profile2,
        bundle_number: "FS8-9707", number_of_pieces: 1, net_length_m: 5.8, gross_weight_kg: 6.51, tare_weight_kg: 1 }]], ids.owner), /QC hold|latest inspection on this stock batch is rework/i);
      assert.equal(Number((await query("select total_weight_kg from profile_stock_batches where id=$1", [stock.id]))[0].total_weight_kg), 11.02);
      assert.equal(Number((await query("select count(*) n from profile_stock_consumptions where reservation_id=$1", [reservation]))[0].n), 0);
      await f.asUser("update profile_stock_reservations set status='released' where id=$1", [reservation], ids.owner);
      assert.deepEqual(await holds(), []);
    });

    await t.test("failed sampling needs a passing linked retest and a laboratory hold survives separately", async () => {
      const trigger = nid(99711), sample = nid(99712), retest = nid(99713), lab = nid(99714);
      await f.db.exec("set local session_replication_role = replica");
      await query(`insert into inspection_sampling_triggers(id,company_id,plan_id,kind,blocks_release,status,created_by)
        values($1,$2,$3,'last_piece',true,'active',$4)`, [trigger, ids.company, ids.plan, ids.quality]);
      await query(`insert into qc_sample_requirements(id,company_id,production_job_id,trigger_id,plan_id,kind,occurrence_key,blocks_release)
        values($1,$2,$3,$4,$5,'last_piece','last',true)`, [sample, ids.company, ids.jobA, trigger, ids.plan]);
      await f.db.exec("set local session_replication_role = origin");
      assert.equal((await holds())[0].reason, "sample_due");
      const sampleResults = (value) => [{ item_id: ids.item1, observed: value }, { item_id: ids.item2, visual_ok: true }];
      await f.call("ap_sampling", "sample_record", { id: sample, results: sampleResults(1.6) }, ids.quality);
      assert.equal((await holds())[0].reason, "sample_failed");
      const jobDraft = nid(99715);
      const jobObservations = { ...observations, production_job_id: ids.jobA, profile_id: ids.profile2, quantity_checked_kg: 22.04 };
      await assert.rejects(save(jobDraft, { ...jobObservations, status: "approved" }), /passing linked retest/i);
      const startRetest = (actor = ids.quality, id = retest) => f.asUser("select public.start_quality_sample_retest($1,$2,$3) id",
        [sample, id, "Corrected setup and rechecked wall thickness"], actor);
      await assert.rejects(startRetest(ids.production), { code: "42501" });
      assert.deepEqual(await startRetest(), [{ id: retest }]);
      assert.deepEqual(await startRetest(), [{ id: retest }]);
      await assert.rejects(startRetest(ids.quality, nid(99716)), /open retest/i);
      await f.call("ap_sampling", "sample_waive", { id: retest, reason: "Repeat sample lost during handoff" }, ids.quality);
      assert.equal((await holds())[0].reason, "sample_failed");
      const replacement = nid(99716);
      await startRetest(ids.quality, replacement);
      await f.call("ap_sampling", "sample_record", { id: replacement, results: sampleResults(1.4) }, ids.quality);
      assert.deepEqual(await holds(), []);
      await assert.rejects(startRetest(ids.quality, nid(99717)), /already has a passing retest/i);

      await query(`insert into lab_requests(id,company_id,request_number,sample_ref,material_kind,production_job_id,lab_vendor_id,tests,promised_date,created_by)
        values($1,$2,'LAB-QA8','QA8-EXTERNAL','production_job',$3,$4,'[]',current_date,$5)`, [lab, ids.company, ids.jobA, ids.vendor, ids.quality]);
      assert.equal((await holds())[0].reason, "laboratory_hold");
      await assert.rejects(save(jobDraft, { ...jobObservations, status: "approved" }), /laboratory evidence/i);
      await query("update lab_requests set status='reviewed',decision='release',decided_by=$2,decided_at=now() where id=$1", [lab, ids.quality]);
      assert.deepEqual(await holds(), []);
      await save(jobDraft, jobObservations);
      await save(nid(99718), { ...jobObservations, status: "approved" }, ids.quality, jobDraft, await currentVersion(jobDraft));
      assert.deepEqual(await query("select inspection_die_id,inspection_machine_id,inspector_id from quality_inspections where id=$1", [jobDraft]), [{
        inspection_die_id: ids.die, inspection_machine_id: ids.press, inspector_id: ids.quality,
      }]);
      assert.deepEqual(await query("select foundry_batch_id from quality_inspection_billet_sources where inspection_id=$1", [jobDraft]), [{ foundry_batch_id: ids.batch }]);
      const [evidence] = await f.asUser("select public.get_job_quality_evidence($1) r", [ids.jobA], ids.quality);
      assert.deepEqual(new Set(evidence.r.rows.map(row => row.source_type)), new Set(["quality_inspection", "quality_sample", "lab_request"]));
      assert.equal(evidence.r.hold, null);
      assert.equal(evidence.r.total, 5);
      await assert.rejects(f.asUser("select public.get_job_quality_evidence($1)", [ids.jobA], ids.dealer), { code: "42501" });
      await assert.rejects(f.asUser("select public.get_job_quality_evidence($1)", [ids.jobA], ids.foreign), { code: "P0002" });
    });

    await t.test("dispatch trace scores exact proven bundles and keeps missing manifest evidence visible", async () => {
      const dispatch = nid(99730), empty = nid(99731), untracedJob = nid(99732);
      await f.db.exec("set local session_replication_role = replica");
      await query(`insert into production_jobs(id,company_id,order_id,profile_id,job_number,status)
        values($1,$2,$3,$4,'FS8-MISSING-ISSUE','completed')`, [untracedJob, ids.company, ids.order, ids.profile2]);
      await query(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,actual_dispatched_at)
        values($1,$3,$4,'FS8-TRACE',current_date,'dispatched',now()),($2,$3,$4,'FS8-EMPTY',current_date,'dispatched',now())`,
        [dispatch, empty, ids.company, ids.order]);
      await query(`insert into packing_list_items(company_id,dispatch_id,profile_id,bundle_number,source_kind,production_job_id,
        source_line_id,order_item_id,number_of_pieces,gross_weight_kg,tare_weight_kg)
        values($1,$2,$3,'FS8-PROVEN','production',$4,$4,$6,1,5,0),($1,$2,$3,'FS8-NO-ISSUE','production',$5,$5,$6,1,5,0),
          ($1,$2,$3,'FS8-NO-JOB',null,null,null,$6,1,5,0)`, [ids.company, dispatch, ids.profile2, ids.jobA, untracedJob, nid(99700)]);
      await f.db.exec("set local session_replication_role = origin");
      const [incomplete] = await f.asUser("select public.get_dispatch_heat_trace($1) r", [dispatch], staff.dispatch);
      assert.deepEqual([incomplete.r.traced, incomplete.r.total], [0, 3]);
      assert.equal(incomplete.r.rows.find(row => row.bundle_number === "FS8-PROVEN").trace_state, "missing_consumed_billet");
      await f.db.exec("set local session_replication_role = replica");
      await query("update foundry_billets set status='consumed',production_job_id=$2 where id=$1", [ids.billets[1], ids.jobA]);
      await f.db.exec("set local session_replication_role = origin");
      const [trace] = await f.asUser("select public.get_dispatch_heat_trace($1) r", [dispatch], staff.dispatch);
      assert.deepEqual([trace.r.traced, trace.r.total, trace.r.percent], [1, 3, 33.3]);
      assert.deepEqual(trace.r.rows.map(row => row.trace_state), ["missing_consumed_billet", "missing_production_link"]);
      const [noManifest] = await f.asUser("select public.get_dispatch_heat_trace($1) r", [empty], staff.dispatch);
      assert.deepEqual(noManifest.r, { total: 0, traced: 0, percent: null, rows: [] });
      const [month] = await f.asUser("select to_jsonb(x) r from public.get_monthly_dispatch_heat_trace() x", [], ids.owner);
      assert.deepEqual([month.r.dispatches, month.r.scored, month.r.bundles, month.r.average_percent], [2, 1, 3, 33.3]);
      await assert.rejects(f.asUser("select public.get_monthly_dispatch_heat_trace()", [], staff.dispatch), { code: "42501" });
      await assert.rejects(f.asUser("select public.get_dispatch_heat_trace($1)", [dispatch], ids.foreign), { code: "P0002" });
    });
  } finally {
    await f.db.close();
  }
});
