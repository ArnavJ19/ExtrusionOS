import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("Physical stock and direct packing retain the exact producing order line", { timeout: 180_000 }, async () => {
  const f = await createCashFixture();
  try {
    await f.start();
    const order = nid(99200), line = nid(99201), otherLine = nid(99202), dispatch = nid(99203);
    await f.confirmOrder({ id: order, number: "FS6-ATTRIBUTION", lines: [{ id: line, kg: 100 }, { id: otherLine, kg: 100 }] });
    const plan = { order_id: order, profile_id: ids.profile2, die_id: ids.die, source_record_id: order, source_line_id: line,
      status: "planned", planned_quantity_kg: 60, pieces: 10, length_per_piece_m: 6, required_billet_count: 0 };
    const [created] = await f.asUser("select public.save_production_job_atomic(null,$1,$2) id", [plan, []], ids.productionManager);
    const recordedLink = await f.one("select linked_at,linked_by from production_job_lines where production_job_id=$1", [created.id]);
    await f.asUser("select public.save_production_job_atomic($1,$2,$3) id", [created.id, { ...plan, planned_quantity_kg: 50 }, []], ids.productionManager);
    assert.deepEqual(await f.one("select linked_at,linked_by from production_job_lines where production_job_id=$1", [created.id]), recordedLink);

    await f.seed("update production_jobs set status='completed',actual_quantity_kg=50,finishing_type='mill_finish' where id=$1", [created.id]);
    await f.seed("insert into quality_inspections(company_id,production_job_id,profile_id,batch_number,quantity_checked_kg,status,surface_finish_ok) values($1,$2,$3,'FS6-APPROVED',50,'approved',true)", [ids.company, created.id, ids.profile2]);
    const [stock] = await f.asUser("select public.create_stock_from_production_surplus($1,11.4,2,6,'FS6-PROD-STOCK','Rack 1',null) id", [created.id], ids.inventory);
    assert.deepEqual(await f.one("select production_order_item_id,production_job_id from profile_stock_batches where id=$1", [stock.id]),
      { production_order_item_id: line, production_job_id: created.id });
    await assert.rejects(f.raw("update profile_stock_batches set production_order_item_id=$2 where id=$1", [stock.id, otherLine]), /immutable/i);
    await assert.rejects(f.raw("delete from production_job_lines where production_job_id=$1", [created.id]), /fs_profile_stock_job_line_fk/i);

    await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg) values($1,$2,$3,'FS6-DIRECT',current_date,'pending',11.4)", [dispatch, ids.company, order]);
    const dispatcher = nid(22);
    const writeBundle = (orderLine, bundleNumber) => f.asOwnerFor(`insert into packing_list_items(company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,
      gross_weight_kg,tare_weight_kg,net_length_m,order_item_id,source_kind,source_record_id,source_line_id,operator_verified_by,operator_verified_at)
      values($1,$2,$3,$8,2,12.4,1,12,$4,'production',$5,$6,$7,now()) returning order_item_id,production_job_id,net_weight_kg`,
      [ids.company, dispatch, ids.profile2, orderLine, order, created.id, dispatcher, bundleNumber], dispatcher);
    const [corrected] = await writeBundle(otherLine, "FS6-PACKED-A");
    assert.equal(corrected.order_item_id, line, "The canonicalizer replaces a client-supplied line with the precise producing line");
    assert.equal(corrected.production_job_id, created.id);
    const [bundle] = await writeBundle(null, "FS6-PACKED-B");
    assert.equal(bundle.order_item_id, line);
    assert.equal(bundle.production_job_id, created.id);
    assert.equal(Number(bundle.net_weight_kg), 11.4);
  } finally {
    await f.db.close();
  }
});
