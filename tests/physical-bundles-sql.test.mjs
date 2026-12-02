import test from 'node:test';import assert from 'node:assert/strict';
import {createFactoryUpgradeFixture,cid} from '../scripts/lib/factory-upgrade-fixture.mjs';
import {physicalBundleListSchema} from '../lib/workflow/physical-bundles.ts';
let f;test.before(async()=>{f=await createFactoryUpgradeFixture();});test.after(async()=>f?.close());
test('94: immutable measured observations replay exactly and do not consume stock',async()=>{
  const first=await f.recordBundle(810),second=await f.recordBundle(810);assert.equal(first.id,second.id);assert.equal(second.replayed,true);
  await assert.rejects(f.recordBundle(810,{gross_weight_kg:11}),/different observations/);
  const balance=(await f.db.query('select total_weight_kg from profile_stock_batches where id=$1',[f.ids.batch])).rows[0];assert.equal(Number(balance.total_weight_kg),960);
  const list=physicalBundleListSchema.parse(await f.command('physical_bundle_command','bundles.list',{order_id:f.ids.order,page:1,search:'MEASURED-810'}));assert.equal(list.items.length,1);assert.equal(list.items[0].net_weight_kg,9.6);
});
test('94: tenant, role, source and observation validation also applies directly at the RPC',async()=>{
  for(const patch of [{company_id:f.ids.foreign},{source_line_id:cid(999)},{tare_weight_kg:20},{number_of_pieces:1.5},{net_length_m:'NaN'},{gross_weight_kg:1.0001}])await assert.rejects(f.recordBundle(811,patch));
  await f.actor(f.ids.dealer);await assert.rejects(f.recordBundle(811),/not permitted/);await f.actor();
  assert.equal((await f.db.query("select has_table_privilege('authenticated','prepared_physical_bundles','UPDATE') ok")).rows[0].ok,false);
});
test('94: bundle tags are unique per company and server lists remain ten-row paginated',async()=>{
  await assert.rejects(f.recordBundle(812,{bundle_number:'measured-810'}),/unique|duplicate/);
  for(let n=820;n<831;n++)await f.recordBundle(n);
  const first=await f.command('physical_bundle_command','bundles.list',{order_id:f.ids.order,page:1}),second=await f.command('physical_bundle_command','bundles.list',{order_id:f.ids.order,page:2});
  assert.equal(first.items.length,10);assert.equal(second.items.length,2);assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,12);
});
test('FS-126/19/115: approval, scan, weighing and physical dispatch use one stock posting',async()=>{
  const post=async(patch={})=>(await f.db.query('select save_ready_dispatch_atomic(null,$1,$2) id',[
    {order_id:f.ids.order,dispatch_date:'2026-10-29',total_weight_kg:9.6,total_tare_weight_kg:1},
    [{source_kind:'reservation',source_line_id:f.ids.reservation,reservation_id:f.ids.reservation,source_record_id:f.ids.order,profile_id:f.ids.profile,profile_stock_batch_id:f.ids.batch,bundle_number:'MEASURED-810',number_of_pieces:2,net_length_m:12,gross_weight_kg:10.6,tare_weight_kg:1,...patch}]
  ])).rows[0].id;
  await assert.rejects(post({gross_weight_kg:11}),/observations changed|exact whole-piece source ratio/);
  assert.equal((await f.db.query('select dispatch_id from prepared_physical_bundles where id=$1',[cid(810)])).rows[0].dispatch_id,null);
  const dispatch=await post();assert.equal((await f.db.query('select dispatch_id from prepared_physical_bundles where id=$1',[cid(810)])).rows[0].dispatch_id,dispatch);
  await assert.rejects(post(),/already dispatched|duplicate|unique/);
  const scalar = async (sql, args = []) => (await f.db.query(sql, args)).rows[0].value;
  const balance = async () => Number(await scalar("select total_weight_kg value from profile_stock_batches where id=$1", [f.ids.batch]));
  const gate = () => scalar("select get_dispatch_loading_gate($1) value", [dispatch]);
  const transition = () => scalar("select transition_dispatch_delivery_atomic($1,'dispatched') value", [dispatch]);
  const scan = code => scalar("select scan_dispatch_bundle($1,$2) value", [dispatch, code]);
  assert.equal(await balance(), 960);
  assert.equal((await gate()).status, "pending");
  assert.deepEqual([(await gate()).weight.expected, (await gate()).weight.loaded, (await gate()).weight.missing], [1, 0, 1]);
  await assert.rejects(transition(), /scan every bundle/i);
  await assert.rejects(scan("MEASURED-820"), /outside the approved manifest/i);
  await assert.rejects(f.db.query("update packing_list_items set bundle_number='EDITED' where dispatch_id=$1", [dispatch]), /locked for loading/i);
  await f.db.query("update profile_stock_batches set qc_status='on_hold' where id=$1", [f.ids.batch]);
  await assert.rejects(scan("MEASURED-810"), /QC hold/i);
  await f.db.query("update profile_stock_batches set qc_status='not_required' where id=$1", [f.ids.batch]);
  const packing = await scalar("select id value from packing_list_items where dispatch_id=$1", [dispatch]);
  const stockQr = "EO2:inventory_batch:" + f.ids.batch + ":fixture";
  await f.db.query("insert into qr_codes(company_id,entity_type,entity_id,qr_value,status) values($1,'inventory_batch',$2,$3,'active')",
    [f.ids.company, f.ids.batch, stockQr]);
  await assert.rejects(scan(stockQr), /packed bundle label for a partial stock batch/i);
  const qr = "EO2:dispatch_package:" + packing + ":fixture";
  await assert.rejects(scan(qr), /outside the approved manifest/i);
  await f.db.query("insert into qr_codes(company_id,entity_type,entity_id,qr_value,status) values($1,'dispatch_package',$2,$3,'inactive')", [f.ids.company, packing, qr]);
  await assert.rejects(scan(qr), /withdrawn or expired/i);
  await f.db.query("update qr_codes set status='active' where qr_value=$1", [qr]);
  await f.actor(f.ids.viewer);
  await assert.rejects(scan(qr), { code: "42501" });
  await f.actor();
  const firstScan = await scan(qr);
  await assert.rejects(scan("MEASURED-810"), /already loaded/i);
  await f.db.query("select remove_dispatch_bundle_scan($1,$2,'Bundle lifted for a check')", [dispatch, firstScan]);
  await assert.rejects(transition(), /scan every bundle/i);
  await scan(qr);
  const loaded = await gate();
  assert.equal(loaded.weight.packed_gross_kg, 10.6);
  assert.equal(loaded.rows[0].loaded_by, "owner");
  assert.ok(loaded.rows[0].loaded_at);
  assert.equal(await balance(), 960);
  await assert.rejects(transition(), /finalize the linked dispatch weighing/i);

  const session = cid(840), gross = cid(841), tare = cid(842);
  const day = await scalar("select private.business_today()::text value");
  await f.db.query("insert into weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,dispatch_id,instrument_ref,calibration_valid_until,tolerance_kg,opened_by) values($1,$2,'FABLE-01','DL11EOS1','dispatch',$3,'Synthetic weighbridge',$4,1,$5)",
    [session, f.ids.company, dispatch, day, f.ids.owner]);
  for (const [id, kind, kg] of [[gross, "gross", 110], [tare, "tare", 100]]) {
    await f.db.query("insert into weighing_readings(id,company_id,session_id,kind,weight_value,unit,weight_kg,read_at,source,stable,vehicle_registration_read,recorded_by) values($1,$2,$3,$4,$5,'kg',$5,now(),'manual',true,'DL11EOS1',$6)",
      [id, f.ids.company, session, kind, kg, f.ids.owner]);
  }
  await f.db.query("update weighing_sessions set status='paired',gross_reading_id=$2,tare_reading_id=$3,net_kg=10,expected_kg=10.6,difference_kg=-0.6 where id=$1", [session, gross, tare]);
  await assert.rejects(transition(), /independent approval/i);
  await assert.rejects(f.db.query("update weighing_sessions set status='finalized' where id=$1", [session]), /independent manager approval/i);
  const hash = await scalar("select private.fs_weighing_evidence_hash(w) value from weighing_sessions w where id=$1", [session]);
  await assert.rejects(f.db.query("select approve_manual_weighing($1,$2,'Synthetic signed slip verified')", [session, hash]), /different manager/i);
  await f.actor(f.ids.admin);
  await f.db.query("select approve_manual_weighing($1,$2,'Synthetic signed slip verified')", [session, hash]);
  await f.actor();
  await f.db.query("update weighing_sessions set status='finalized',finalized_at=now(),finalized_by=$2 where id=$1", [session, f.ids.owner]);
  await assert.rejects(transition(), /company-approved dispatch weight tolerance/i);
  await f.db.query("select approve_metal_tolerance($1,'dispatch',0.5,0,'Synthetic owner weight limit')", [cid(843)]);
  assert.equal((await gate()).weight.state, "outside_tolerance");
  assert.equal((await gate()).weight.difference_kg, 0.6);
  await assert.rejects(transition(), /beyond the approved tolerance/i);
  assert.equal(await scalar("select count(*)::int value from private.fs_connection_issues($1) where entity_id=$2 and issue='dispatch_gate_outside_tolerance'", [f.ids.company, dispatch]), 1);
  await f.db.query("select approve_metal_tolerance($1,'dispatch',1,0,'Synthetic revised owner limit')", [cid(844)]);
  await f.db.query("update dispatches set vehicle_number='DL11EOS2' where id=$1", [dispatch]);
  assert.equal((await gate()).weight.state, "weighing_vehicle_mismatch");
  await assert.rejects(transition(), /different vehicle/i);
  await f.db.query("update dispatches set vehicle_number='DL11EOS1' where id=$1", [dispatch]);
  await f.db.query("update profile_stock_batches set qc_status='on_hold' where id=$1", [f.ids.batch]);
  await assert.rejects(transition(), /QC hold/i);
  await f.db.query("update profile_stock_batches set qc_status='not_required' where id=$1", [f.ids.batch]);
  await transition();
  await transition();
  await assert.rejects(scan(qr), /choose an open dispatch/i);
  assert.equal(await balance(), 950.4);
  assert.equal((await gate()).weight.policy_revision, 2);
  assert.equal(await scalar("select count(*)::int value from profile_stock_consumptions where dispatch_id=$1", [dispatch]), 1);
});
