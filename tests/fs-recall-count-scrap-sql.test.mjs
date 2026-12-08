import assert from "node:assert/strict";
import test from "node:test";
import { createPressFixture, nid, pIds as ids } from "../scripts/lib/autopilot-batch2-fixture.mjs";
import { nids as staff } from "../scripts/lib/nov-batch3-fixture.mjs";

test("FABLE recall, scheduled counts and foundry reconciliation use physical evidence", { timeout: 180000 }, async t => {
  const f = await createPressFixture();
  try {
    await f.start();
    const query = async (sql, args = []) => (await f.db.query(sql, args)).rows;
    const one = async (sql, args = []) => (await query(sql, args))[0];
    const as = async (sql, args = [], actor = ids.owner) => (await f.asUser(sql, args, actor))[0]?.value;
    const { day, month } = await one("select private.business_today()::text as day,date_trunc('month',private.business_today()::timestamp)::date::text as month");
    const note = "Synthetic signed factory verification";
    const stock = (label, rack, kg) => as("select public.record_opening_stock_batch($1,'mill_finish',$2,2,5,'6063','T5',$3,$4,$5) value",
      [ids.profile2, kg, label, rack, note]);

    await t.test("confirmed rejection places keyed descendants on hold and opens shipment follow-up", async () => {
      const goodStock = await stock("RC-REWORK", "Recall rack", 10);
      const scrapStock = await stock("RC-SCRAP", "Recall rack", 10.2);
      const [dispatch, packing, line] = [nid(7200), nid(7201), nid(7202)];
      await f.db.exec("savepoint recall_seed; set local session_replication_role=replica");
      try {
        await query("update production_jobs set status='completed',actual_quantity_kg=40,actual_pieces=8,actual_meters=40 where id=$1", [ids.jobA]);
        await query("update foundry_billets set status='consumed' where id=$1", [ids.billets[0]]);
        await query("update foundry_billets set status='cast',production_job_id=null,order_id=null where id=any($1)", [ids.billetsB]);
        await query("insert into production_billet_issues(company_id,production_job_id,billet_id,issued_by) values($1,$2,$3,$4)",
          [ids.company, ids.jobA, ids.billets[0], ids.production]);
        await query("update profile_stock_batches set production_job_id=$1,qc_status='released' where id=any($2)", [ids.jobA, [goodStock, scrapStock]]);
        await query("insert into order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m," +
          "section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,finishing_type) " +
          "values($1,$2,$3,$4,'Synthetic trace line',8,5,1,40,40,300,18,'mill_finish')", [line, ids.company, ids.order, ids.profile2]);
        await query("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,actual_dispatched_at,number_of_bundles,total_weight_kg) " +
          "values($1,$2,$3,'FABLE-TRACE',$4,'dispatched',now(),1,10)", [dispatch, ids.company, ids.order, day]);
        await query("insert into packing_list_items(id,company_id,dispatch_id,profile_id,source_kind,source_record_id,source_line_id," +
          "production_job_id,order_item_id,bundle_number,number_of_pieces,net_length_m,gross_weight_kg,tare_weight_kg) " +
          "values($1,$2,$3,$4,'production',$5,$6,$6,$7,'RC-SHIPPED',2,10,11,1)", [packing, ids.company, dispatch, ids.profile2, ids.order, ids.jobA, line]);
        await query("update invoices set dispatch_id=$1 where id=$2", [dispatch, ids.invoice]);
        await query("insert into invoice_items(company_id,invoice_id,line_kind,source_record_id,source_line_id) " +
          "values($1,$2,'goods',$3,$4)", [ids.company, ids.invoice, dispatch, packing]);
        // Seeds skip triggers, so rebuild the trace edges the lineage sync triggers would have written.
        await query("delete from lineage_edges where company_id=$1", [ids.company]);
        await query("insert into lineage_edges select * from private.fs_trace_source_edges e where e.company_id=$1 and (e.quantity_kg is null or e.quantity_kg >= 0)", [ids.company]);
        await f.db.exec("set local session_replication_role=origin; release savepoint recall_seed");
      } catch (error) {
        await f.db.exec("rollback to savepoint recall_seed; release savepoint recall_seed");
        throw error;
      }
      const trace = await as("select public.get_metal_trace('invoice',$1::text) value", [ids.invoice]);
      assert.equal(trace.rows[0].jobs[0].trace_state, "traced");
      assert.equal(trace.rows[0].jobs[0].sources[0].heat_id, ids.batch);
      const fail = await as("select public.record_foundry_chemistry_test($1,'retest',$2,'pass','Synthetic failing retest') value",
        [ids.batch, { Si: 2 }], ids.quality);
      const { invoice_number: verifiedNumber } = await one("select invoice_number from invoices where id=$1", [ids.invoice]);
      const confirm = (actor = ids.owner, invoice = verifiedNumber) => as(
        "select public.confirm_heat_rejection_and_contain($1,$2,$3,$4,$5) value", [ids.batch, fail, invoice, note, "Failed cast chemistry retest"], actor);
      await assert.rejects(confirm(), /approved heat recall policy/i);
      await assert.rejects(as("select public.approve_heat_recall_policy('admin',$1,$2) value", [staff.dispatch, note], ids.quality), { code: "42501" });
      await as("select public.approve_heat_recall_policy('admin',$1,$2) value", [staff.dispatch, note]);
      await assert.rejects(confirm(ids.quality), /different authorized employee/i);
      await assert.rejects(confirm(ids.owner, "unrelated invoice"), /trace by exact bundle/i);
      assert.deepEqual(await query("select s.*,t.trace_state from private.fs_heat_recall_shipping($1,$2) s " +
        "join lateral private.fs_dispatch_heat_trace($1,s.dispatch_id) t on t.bundle_id=s.packing_id", [ids.company, ids.batch]),
      [{ dispatch_id: dispatch, invoice_id: ids.invoice, packing_id: packing, trace_state: "traced" }]);
      const recall = await confirm();
      assert.equal(await confirm(), recall);
      await assert.rejects(as("select public.get_heat_recall($1) value", [ids.batch], ids.foreign), { code: "P0002" });
      const details = await as("select public.get_heat_recall($1) value", [ids.batch], ids.admin);
      assert.equal(details.recall.verified_invoice_id, ids.invoice);
      assert.equal(details.can_release, true);
      assert.deepEqual(details.shipments.map(row => [row.dispatch_id, row.invoice_ids]), [[dispatch, [ids.invoice]]]);
      assert.ok((await one("select description from tasks where id=$1", [details.shipments[0].task_id])).description.includes(verifiedNumber));
      assert.equal((await one("select qc_status from profile_stock_batches where id=$1", [goodStock])).qc_status, "on_hold");
      assert.equal((await one("select private.fs_heat_recall_hold_exists($1,null,null,$2) as held", [ids.company, goodStock])).held, true);
      const goodHold = details.holds.find(row => row.stock_id === goodStock), scrapHold = details.holds.find(row => row.stock_id === scrapStock);
      const disposition = (hold, command, payload, actor = ids.admin) =>
        as("select public.heat_recall_disposition($1,$2,$3,$4) value", [recall, hold, command, { reason: note, ...payload }], actor);
      await assert.rejects(disposition(goodHold.id, "release", {}, ids.owner), { code: "42501" });
      await assert.rejects(disposition(goodHold.id, "release", {}), /passing reinspection/i);
      await disposition(goodHold.id, "start_rework", { process: "re_age" }, ids.productionManager);
      await assert.rejects(disposition(goodHold.id, "complete_rework", { good_kg: 9, rejected_kg: 0, loss_kg: 0, cost_inr: 15 }, ids.productionManager), /add up/i);
      await disposition(goodHold.id, "complete_rework", {
        good_kg: 9.5, rejected_kg: 0.4, loss_kg: 0.1, cost_inr: 15, good_pieces: 2, good_metres: 10,
      }, ids.productionManager);
      assert.equal(Number((await one("select total_weight_kg from profile_stock_batches where id=$1", [goodStock])).total_weight_kg), 9.5);
      assert.equal(Number((await one("select weight_kg from foundry_aluminium_scrap where source_recalled_stock_id=$1", [goodStock])).weight_kg), 0.4);
      await assert.rejects(disposition(goodHold.id, "release", {}), /passing reinspection/i);
      const reinspect = async (inspection, approval, source) => {
        const record = { ...source, inspection_date: new Date().toISOString(), surface_finish_ok: true, status: "pending" };
        await as("select public.save_quality_inspection($1,null,null,$2) value", [inspection, record], ids.quality);
        await as("select public.inspection_plan_command('results.record',$1) value", [{
          inspection_id: inspection, plan_id: ids.plan,
          results: [{ item_id: ids.item1, observed: 1.4 }, { item_id: ids.item2, visual_ok: true }],
        }], ids.quality);
        const version = (await one("select updated_at::text from quality_inspections where id=$1", [inspection])).updated_at;
        await as("select public.save_quality_inspection($1,$2,$3,$4) value", [approval, inspection, version, { ...record, status: "approved" }], ids.quality);
      };
      await reinspect(nid(7210), nid(7211), { profile_stock_batch_id: goodStock, profile_id: ids.profile2, quantity_checked_kg: 9.5 });
      assert.equal((await one("select qc_status from profile_stock_batches where id=$1", [goodStock])).qc_status, "on_hold");
      // Owner policy: the quality recall opened by the same failed chemistry wins over the heat recall's bundle release.
      await assert.rejects(disposition(goodHold.id, "release", {}), /close that quality recall first/i);
      const qualityRecall = (await as("select public.get_heat_recall($1) value", [ids.batch], ids.admin)).quality_recall;
      assert.equal(qualityRecall.reason, "Foundry chemistry failed for this heat");
      await assert.rejects(as("select public.close_quality_recall($1,$2) value", [qualityRecall.id, note], ids.quality),
        /customer notification tasks|approved passing heat retest/i);
      const { limits } = await one("select s.limits from alloy_specifications s join foundry_batches b on (b.company_id,b.alloy)=(s.company_id,s.alloy) " +
        "where b.id=$1 and s.status='approved' order by s.revision desc limit 1", [ids.batch]);
      const passing = Object.fromEntries(Object.entries(limits).map(([element, range]) =>
        [element, Number(((Number(range.min ?? 0) + Number(range.max ?? range.min ?? 0)) / 2).toFixed(3))]));
      const retest = await as("select public.record_foundry_chemistry_test($1,'retest',$2,'pass','Synthetic passing retest') value",
        [ids.batch, passing], ids.quality);
      await as("select public.approve_foundry_chemistry_test($1) value", [retest], ids.owner);
      for (const { task_id: task } of await query("select task_id from private.fs_quality_recall_notices where recall_id=$1", [qualityRecall.id])) {
        await as("select public.set_manual_task_status($1,'completed') value", [task], ids.owner);
      }
      await as("select public.close_quality_recall($1,$2) value", [qualityRecall.id, note], ids.quality);
      assert.equal((await as("select public.get_heat_recall($1) value", [ids.batch], ids.admin)).quality_recall, null);
      await disposition(goodHold.id, "release", {});
      await assert.rejects(disposition(scrapHold.id, "scrap", { weighed_kg: 10.199 }), /weighed on-site bundle/i);
      await disposition(scrapHold.id, "scrap", { weighed_kg: 10.2 });
      const lot = await one("select id,scrap_quality,alloy from foundry_aluminium_scrap where source_recalled_stock_id=$1", [scrapStock]);
      assert.deepEqual([lot.scrap_quality, lot.alloy], ["segregation_required", null]);
      assert.equal((await as("select public.get_scrap_lot_ledger($1) value", [lot.id])).ledger_kg, 10.2);
      const closure = { root_cause: "Mechanism verified", corrective_action: "Add independent checks" };
      await assert.rejects(disposition(null, "close", closure), /resolve all holds and shipment tasks/i);
      const pressHold = details.holds.find(hold => hold.production_job_id === ids.jobA);
      await reinspect(nid(7212), nid(7213), { production_job_id: ids.jobA, profile_id: ids.profile2, batch_number: "RC-PRESS", quantity_checked_kg: 40 });
      await disposition(pressHold.id, "release", {});
      await assert.rejects(disposition(null, "close", closure), /shipment tasks/i);
      await as("select public.set_manual_task_status($1,'completed') value", [details.shipments[0].task_id], ids.owner);
      assert.equal(await disposition(null, "close", closure), recall);
      assert.ok((await as("select public.get_heat_recall($1) value", [ids.batch], ids.admin)).recall.closed_at);
    });

    await t.test("scheduled blind counting uses signed discrepancies and independent recount and approval", async () => {
      const batch = await stock("CC-SIGNED", "Signed count rack", 10);
      const nextDue = (await one("select (private.business_today()+20)::text as day")).day;
      await as("select public.save_cycle_count_schedule('signed count rack',20,$1,true) value", [nextDue], ids.inventory);
      assert.equal(await as("select public.open_due_cycle_counts() value", [], ids.inventory), 0);
      await f.db.exec("set local session_replication_role=replica");
      try {
        await query("update stock_ledger_accounts set opening_snapshot=jsonb_build_object('basis','observed_projection') where profile_stock_batch_id=$1", [batch]);
      } finally {
        await f.db.exec("set local session_replication_role=origin");
      }
      const review = await one("select private.fs_finished_position(b) custody,e.id latest_event_id from profile_stock_batches b " +
        "join stock_ledger_accounts a on a.profile_stock_batch_id=b.id join stock_custody_events e on e.account_id=a.id where b.id=$1", [batch]);
      await as("select public.review_signed_opening_count('finished',$1,$2,$3,$4,$5) value",
        [batch, nid(7230), day, note, { kg: 9, pieces: 2, length_m: 10, ...review }], ids.inventory);
      assert.equal(await as("select public.open_due_cycle_counts() value", [], ids.inventory), 1);
      assert.equal(await as("select public.open_due_cycle_counts() value", [], ids.inventory), 0);
      const programme = await as("select public.get_cycle_count_programme() value");
      assert.equal(programme.schedules[0].schedule_reason, "data_health");
      const countId = programme.schedules[0].count_id;
      const { id: line } = await one("select id from cycle_count_lines where count_id=$1", [countId]);
      assert.deepEqual(await f.asUser("select expected_kg from cycle_count_lines where id=$1", [line], ids.inventory), []);
      const detail = await f.call("assurance_command", "detail", { view: "counts", id: countId }, ids.inventory);
      assert.equal(detail.row.details.lines[0].expected_kg, null);
      const apply = async (mutation, actor) => {
        const request_id = f.nextId();
        const prepared = await f.call("assurance_command", "preview", { request_id, mutation: { note, ...mutation } }, actor);
        const result = await f.call("assurance_command", "commit", { request_id, fingerprint: prepared.fingerprint }, actor);
        assert.equal(result.state, "confirmed");
      };
      const record = { action: "count.record", count_id: countId, line_id: line, counted_pieces: 2 };
      await assert.rejects(apply(record, ids.inventory), /weigh the bundle/i);
      await apply({ ...record, counted_kg: 9 }, ids.inventory);
      await assert.rejects(apply({ action: "count.review", line_id: line, decision: "adjust" }, ids.accounts), /independent recount/i);
      await apply({ action: "count.review", line_id: line, decision: "recount" }, ids.accounts);
      await assert.rejects(apply({ ...record, counted_kg: 9 }, staff.dispatch), /independent supervisor/i);
      await apply({ ...record, counted_kg: 9 }, ids.factory);
      await assert.rejects(apply({ action: "count.review", line_id: line, decision: "adjust" }, ids.factory), /reviewer must be independent/i);
      await apply({ action: "count.review", line_id: line, decision: "adjust" }, ids.accounts);
      assert.equal(Number((await one("select total_weight_kg from profile_stock_batches where id=$1", [batch])).total_weight_kg), 9);
      assert.equal(Number((await one("select sum(quantity) kg from stock_movements where source_type='cycle_count' and source_id=$1", [countId])).kg), -1);
      await apply({ action: "count.close", count_id: countId }, ids.inventory);
      const latest = await as("select public.get_cycle_count_programme() value");
      assert.deepEqual(latest.accuracy.map(row => [row.observed, row.matched]), [[1, 0]]);
    });

    await t.test("monthly scrap bridge balances furnace issues and returns, sales and yard stock", async () => {
      const lot = await as("select public.save_foundry_record('scrap',$1,null,null,$2) value", [nid(7240), {
        weight_kg: 20, scrap_source: "in_house", scrap_quality: "clean", alloy: "6063", origin_reference: note, status: "available",
      }]);
      const heat = await as("select public.save_foundry_record('heat',$1,null,null,$2) value", [nid(7241), {
        furnace_number: "RC-F1", batch_sequence: 7000, alloy: "6063", temper: "F", billet_length_mm: 100, billet_diameter_mm: 152,
        billet_diameter_inch: 6, billet_count: 1, status: "planned", scrap_id: lot, scrap_percentage: 100, external_aluminium_percentage: 0,
      }]);
      const bridge = () => as("select public.get_foundry_scrap_reconciliation($1) value", [month]);
      const charged = await bridge();
      assert.ok(charged.totals.remelted_kg > 0);
      assert.equal(charged.charge_checks.charge_kg, charged.charge_checks.posted_kg);
      const version = (await one("select updated_at::text from foundry_batches where id=$1", [heat])).updated_at;
      await as("select public.save_foundry_record('heat',$1,$2,$3,$4) value", [nid(7242), heat, version, { status: "cancelled" }]);
      await as("select public.record_scrap_lot_outflow($1,$2,'sale',5,$3) value", [nid(7243), lot, note]);
      const report = await bridge();
      assert.equal(report.totals.remelted_kg, report.totals.furnace_return_kg);
      assert.equal(report.totals.sold_kg, 5);
      assert.equal(report.rows.find(row => row.alloy === "6063").generated_kg, 20);
      assert.equal(report.totals.closing_kg, Number((report.totals.generated_kg - 5).toFixed(3)));
      assert.equal(report.totals.yard_projection_kg, report.totals.closing_kg);
      await assert.rejects(as("select public.get_foundry_scrap_reconciliation($1) value", [day === month ? "2026-01-02" : day]), /calendar month/i);
      const foreign = await as("select public.get_foundry_scrap_reconciliation($1) value", [month], ids.foreign);
      assert.equal(foreign.totals.closing_kg, 0);
    });
  } finally {
    await f.close();
  }
});
