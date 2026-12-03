import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";
import { nids as staffIds } from "../scripts/lib/nov-batch3-fixture.mjs";
import { buildInvoiceItems } from "../lib/pcda/invoice.ts";

test("a shared press run carries exact planned and measured output into tagged dispatch bundles", { timeout: 180_000 }, async t => {
  const f = await createCashFixture();
  try {
    await f.start();
    const order = nid(99300), north = nid(99301), south = nid(99302), coated = nid(99303), otherOrder = nid(99304), otherLine = nid(99305);
    await f.confirmOrder({ id: order, number: "FS7-SHARED-ORDER", lines: [
      { id: north, kg: 300, description: "North lot" }, { id: south, kg: 300, description: "South lot" }, { id: coated, kg: 300 },
    ] });
    await f.confirmOrder({ id: otherOrder, lines: [{ id: otherLine, kg: 100 }] });
    await f.seed("update order_items set net_rate=case when id=$2 then 420 else 350 end, finishing_type=case when id=$3 then 'powder_coating' else 'mill_finish' end where order_id=$1", [order, south, coated]);
    const plan = { order_id: order, profile_id: ids.profile2, die_id: ids.die, source_record_id: order, source_line_id: north,
      status: "planned", planned_quantity_kg: 100, pieces: 18, length_per_piece_m: 6, required_billet_count: 0 };
    const [job] = await f.asUser("select public.save_production_job_atomic(null,$1,$2) id", [plan, []], ids.productionManager);
    const version = await f.one("select updated_at::text as version from production_jobs where id=$1", [job.id]);
    const allocations = [{ order_item_id: north, planned_quantity_kg: 60 }, { order_item_id: south, planned_quantity_kg: 40 }];
    const save = (lines, actor = ids.productionManager, expected = version.version) =>
      f.asUser("select public.set_production_line_plan($1,$2,$3::jsonb)", [job.id, expected, JSON.stringify(lines)], actor);
    const rows = () => f.db.query("select order_item_id, planned_quantity_kg, actual_quantity_kg, actual_pieces, actual_meters, allocation_id from production_job_lines where production_job_id=$1 order by order_item_id", [job.id]).then(result => result.rows);
    const measured = [{ order_item_id: north, actual_quantity_kg: 57, actual_pieces: 10 }, { order_item_id: south, actual_quantity_kg: 38.001, actual_pieces: 6 }];
    const record = async (lines, actor = ids.production, correction = false, expected = null) => f.asUser(
      "select public.record_production_line_output($1,$2::jsonb,$3::jsonb,$4,$5,$6)", [job.id, JSON.stringify(lines), "[]",
        correction ? "Verified scale recheck" : null, correction, expected ?? (await f.one("select updated_at::text as version from production_jobs where id=$1", [job.id])).version], actor);

    await t.test("validates planning scope, quantities and roles and records one audited allocation", async () => {
      await assert.rejects(save(allocations, ids.sales), /planning permission/i);
      await assert.rejects(f.asUser("update production_job_lines set planned_quantity_kg=1 where production_job_id=$1", [job.id], ids.productionManager), /permission denied/i);
      await assert.rejects(save([{ ...allocations[0], planned_quantity_kg: 301 }, allocations[1]]), /remaining kilogram balance/i);
      for (const bad of [coated, otherLine]) {
        await assert.rejects(save([allocations[0], { ...allocations[1], order_item_id: bad }]), /must match/i);
      }
      await assert.rejects(save([allocations[0], { ...allocations[1], order_item_id: north }]), /distinct order lines/i);
      await save(allocations);
      await save(allocations);
      assert.deepEqual((await rows()).map(line => Number(line.planned_quantity_kg)), [60, 40]);
      assert.equal(Number((await f.one("select count(*) as n from audit_logs where entity_id=$1 and action='production_line_plan_saved'", [job.id])).n), 1);
      await assert.rejects(save([{ ...allocations[0], planned_quantity_kg: 55 }, { ...allocations[1], planned_quantity_kg: 45 }]), /job plan changed/i);
      const observed = () => f.one("select updated_at::text as version from production_jobs where id=$1", [job.id]);
      await save(allocations.map(line => ({ ...line, planned_quantity_kg: 200 })), ids.productionManager, (await observed()).version);
      assert.equal(Number((await f.one("select planned_quantity_kg from production_jobs where id=$1", [job.id])).planned_quantity_kg), 400);
      assert.deepEqual((await rows()).map(line => Number(line.planned_quantity_kg)), [200, 200]);
      await save(allocations, ids.productionManager, (await observed()).version);
      await assert.rejects(f.asUser("select public.save_production_job_atomic(null,$1,$2)", [
        { ...plan, source_line_id: south, planned_quantity_kg: 261 }, [],
      ], ids.productionManager), /remaining kilogram balance/i);
      const [progress] = await f.asUser("select public.order_partial_progress($1,1) result", [order], ids.productionManager);
      assert.equal(progress.result.items.find(line => line.id === north).planned_open_kg, 60);
      assert.equal(progress.result.items.find(line => line.id === south).planned_open_kg, 40);
      const [health] = await f.asUser("select public.get_production_line_link_health(1,'') result", [], ids.productionManager);
      assert.ok(!health.result.rows.some(line => line.id === job.id));
    });

    await t.test("completes the job and output atomically and supports a reviewed zero-output line", async () => {
      await f.seed("update production_jobs set status='in_progress' where id=$1", [job.id]);
      await f.asUser("select public.record_production_input_exception($1,'Synthetic independently recorded input')", [job.id], ids.productionManager);
      await assert.rejects(record(measured, ids.sales), /output permission/i);
      await assert.rejects(record(measured, ids.production, false, "2000-01-01T00:00:00Z"), /job changed/i);
      await assert.rejects(record([measured[0], { ...measured[1], actual_quantity_kg: 301.001 }]), /remaining kilogram balance/i);
      assert.equal((await rows()).filter(row => row.actual_quantity_kg != null).length, 0);
      await assert.rejects(f.asUser("select public.complete_production_job_with_scrap_atomic($1,95,16,96,'[]'::jsonb)", [job.id], ids.production), /every allocated order line/i);
      await record([measured[0], { ...measured[1], actual_quantity_kg: 0, actual_pieces: 0 }]);
      const [progress] = await f.asUser("select public.order_partial_progress($1,1) result", [order], ids.productionManager);
      assert.equal(progress.result.items.find(line => line.id === south).produced_kg, 0);
      assert.equal(progress.result.items.find(line => line.id === south).planned_open_kg, 0);
      await record(measured, ids.productionManager, true);
      assert.deepEqual((await rows()).map(row => [Number(row.actual_quantity_kg), row.actual_pieces, Number(row.actual_meters)]), [[57, 10, 60], [38.001, 6, 36]]);
      assert.equal(Number((await f.one("select actual_quantity_kg from production_jobs where id=$1", [job.id])).actual_quantity_kg), 95.001);
      await assert.rejects(record(measured), /job status changed/i);
      assert.equal(Number((await f.one("select count(*) as n from audit_logs where entity_id=$1 and action='production_line_output_recorded'", [job.id])).n), 1);
    });

    await t.test("requires the whole-run release and keeps the selected line and its rate through packing and invoicing", async () => {
      const packing = await f.one("select id from packaging_jobs where production_job_id=$1", [job.id]);
      const qc = nid(99306), material = nid(99307), prepared = nid(99308);
      await f.seed("insert into packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate) values($1,$2,'FS7-WRAP','Line release wrap','stretch_film','meter',250,1)", [material, ids.company]);
      await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,batch_number,quantity_checked_kg,status,surface_finish_ok) values($1,$2,$3,$4,'FS7-QC',57,'approved',true)", [qc, ids.company, job.id, ids.profile2]);
      const dbLine = (await rows())[1];
      const observation = { id: prepared, order_id: order, source_line_id: dbLine.allocation_id, source_kind: "production", bundle_number: "FS7-SOUTH",
        number_of_pieces: 6, net_length_m: 36, gross_weight_kg: 39.001, tare_weight_kg: 1 };
      const recordTag = () => f.asUser("select public.physical_bundle_command('bundle.record',$1)", [observation], ids.owner);
      const preview = (user = staffIds.dispatch, orderId = order) => f.asUser("select * from public.get_shared_dispatch_release($1)", [orderId], user);
      const send = ({ line = south, tag = "FS7-SOUTH", kg = 38.001, pieces = 6 } = {}) => f.asUser("select public.save_ready_dispatch_atomic(null,$1,$2::jsonb) id", [
        { order_id: order, dispatch_date: "2026-11-23", total_weight_kg: kg, total_tare_weight_kg: 1 },
        JSON.stringify([{ source_kind: "production", source_line_id: job.id, source_record_id: order, profile_id: ids.profile2, order_item_id: line,
          bundle_number: tag, number_of_pieces: pieces, net_length_m: pieces * 6, gross_weight_kg: kg + 1, tare_weight_kg: 1, net_rate: 1 }])
      ], ids.owner);
      await assert.rejects(preview(ids.sales), /not permitted/i);
      await assert.rejects(preview(ids.dealer), /not permitted/i);
      await assert.rejects(preview(ids.inactive), /authentication required/i);
      await assert.rejects(preview(ids.foreign), /order is unavailable/i);
      assert.deepEqual(await preview(), [{ production_job_id: job.id, released: false }]);
      await assert.rejects(recordTag(), /source is unavailable/i);
      await assert.rejects(send(), /whole job before dispatch/i);
      await f.seed("delete from quality_inspections where production_job_id=$1", [job.id]);
      await f.asUser(`insert into quality_inspections(id,company_id,production_job_id,profile_id,batch_number,quantity_checked_kg,status,surface_finish_ok,inspector_name)
        values($1,$2,$3,$4,'FS7-QC',95.001,'approved',true,'Factory quality inspector')`, [qc, ids.company, job.id, ids.profile2], ids.quality);
      const inspection = await f.one("select quantity_checked_kg, dispositioned_by from quality_inspections where id=$1", [qc]);
      assert.deepEqual([Number(inspection.quantity_checked_kg), inspection.dispositioned_by], [95.001, ids.quality]);
      assert.deepEqual(await preview(), [{ production_job_id: job.id, released: false }]);
      const completePacking = () => f.asUser("select public.save_packaging_job_atomic($1,$2,$3::jsonb) id", [packing.id, {
        order_id: order, production_job_id: job.id, status: "completed", pieces: 16, profile_weight_kg: 95.001, profile_length_m: 96,
      }, JSON.stringify([{ material_id: material, quantity_required: 1 }])], ids.production);
      await assert.rejects(completePacking(), /reconcile packaging opening stock/i);
      const centralStock = nid(99312);
      await f.seed(`insert into inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock)
        values($1,$2,'PKG-FS7-WRAP','Line release wrap','packing_material','meter',250)`, [centralStock, ids.company]);
      const [savedPacking] = await completePacking();
      assert.equal(savedPacking.id, packing.id);
      assert.equal(Number((await f.one(`select coalesce(sum(quantity),0) as issued from packaging_material_movements
        where company_id=$1 and packaging_job_id=$2 and material_id=$3 and movement_type='issue'`, [ids.company, packing.id, material])).issued), 1);
      assert.equal(Number((await f.one("select current_stock from inventory_items where id=$1", [centralStock])).current_stock), 249);
      assert.deepEqual(await preview(), [{ production_job_id: job.id, released: true }]);
      const splitQC = nid(99311);
      await f.seed("update quality_inspections set quantity_checked_kg=57 where id=$1", [qc]);
      await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,batch_number,quantity_checked_kg,status,surface_finish_ok) values($1,$2,$3,$4,'FS7-QC-RETEST',38.001,'approved',true)", [splitQC, ids.company, job.id, ids.profile2]);
      assert.deepEqual(await preview(), [{ production_job_id: job.id, released: false }]);
      await assert.rejects(send(), /whole job before dispatch/i);
      await f.seed("delete from quality_inspections where id=$1", [splitQC]);
      await f.seed("update quality_inspections set quantity_checked_kg=95.001 where id=$1", [qc]);
      const reject = nid(99310);
      await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,batch_number,quantity_checked_kg,status) values($1,$2,$3,$4,'FS7-REJECT',0.001,'rejected')", [reject, ids.company, job.id, ids.profile2]);
      assert.deepEqual(await preview(), [{ production_job_id: job.id, released: false }]);
      await assert.rejects(send(), /whole job before dispatch/i);
      await f.seed("delete from quality_inspections where id=$1", [reject]);
      await assert.rejects(send({ line: otherLine }), /exact order line/i);
      await assert.rejects(send({ tag: "FS7-OVER", kg: 38.002 }), /remaining measured output|measured output remaining/i);
      await recordTag();
      const [dispatch] = await send();
      const packed = await f.one("select * from packing_list_items where dispatch_id=$1", [dispatch.id]);
      assert.deepEqual([packed.production_job_id, packed.order_item_id, Number(packed.net_weight_kg), Number(packed.net_rate)], [job.id, south, 38.001, 420]);
      assert.equal((await f.one("select dispatch_id from prepared_physical_bundles where id=$1", [prepared])).dispatch_id, dispatch.id);
      await assert.rejects(send({ tag: "FS7-DOUBLE", kg: 1, pieces: 1 }), /remaining measured output|measured output remaining/i);
      await assert.rejects(record(measured.map(line => ({ ...line, actual_quantity_kg: line.actual_quantity_kg - 1 })), ids.productionManager, true), /downstream|correction|packaging|consumed/i);
      const [invoice] = await f.asUser("select public.save_invoice_atomic(null,$1,$2::jsonb,true) id", [
        { order_id: order, dispatch_id: dispatch.id, invoice_date: "2026-11-23", status: "draft" },
        JSON.stringify(buildInvoiceItems([packed], nid(99309), ids.company))
      ], ids.owner);
      await f.immediate();
      const billed = await f.one("select packing_list_item_id,order_item_id,quantity,unit_rate,line_total from invoice_items where invoice_id=$1", [invoice.id]);
      assert.deepEqual([billed.packing_list_item_id, billed.order_item_id, Number(billed.quantity), Number(billed.unit_rate), Number(billed.line_total)],
        [packed.id, south, 38.001, 420, 15960.42]);
    });
  } finally {
    await f.db.close();
  }
});
