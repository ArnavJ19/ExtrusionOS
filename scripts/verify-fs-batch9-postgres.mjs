import assert from "node:assert/strict";
import { serialize } from "./verify-fs-batch7-postgres.mjs";

const prior = n => `f5170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const id = n => `f5090000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const auth = actor => `set local request.jwt.claim.sub='${actor}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${literal(JSON.stringify(value))}::jsonb`;

export async function verifyFsBatch9Postgres(pg) {
  const company = prior(1), owner = prior(10), viewer = prior(15), foreign = prior(16), production = prior(13);
  const profile = prior(51), customer = prior(50), location = id(1), order = id(2), job = id(3), vendor = id(4), finishing = id(5);
  const sibling = id(10), line = id(11), wrap = id(12);
  const run = (actor, statement) => pg.sql(`begin; ${auth(actor)} ${statement} commit;`);
  pg.sql(`begin; set local session_replication_role=replica;
    insert into public.inventory_locations(id,company_id,location_code,location_name,location_type)
      values('${location}','${company}','FS9-WH','FS9 Test Warehouse','warehouse');
    insert into public.vendors(id,company_id,vendor_name,vendor_type) values('${vendor}','${company}','FS9 Test Coater','powder_coating');
    insert into public.orders(id,company_id,customer_id,order_number,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg)
      values('${order}','${company}','${customer}','FS9-ORD',current_date,'order_confirmed',700,700);
    insert into public.order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m,
      section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,finishing_type)
      values('${line}','${company}','${order}','${profile}','Native synthetic finishing line',140,5,1,700,700,350,18,'powder_coating');
    insert into public.production_jobs(id,company_id,order_id,profile_id,source_record_id,source_line_id,job_number,planned_date,status,finishing_type,actual_quantity_kg,actual_pieces,actual_meters,completed_at)
      values('${job}','${company}','${order}','${profile}','${order}','${line}','FS9-JOB',current_date,'completed','powder_coating',70,14,70,now());
    insert into public.finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,input_weight_kg,status)
      values('${finishing}','${company}','${order}','${job}','powder_coating',50,'planned');
    commit;`);

  const batch = run(owner, `select public.record_opening_stock_batch('${profile}','mill_finish',20.001,4,5.125,
    '6063','T5','FS9-RACE','Test rack','Synthetic counted opening FS9');`);
  const day = pg.sql("select private.business_today();");
  const prepare = (requestId, mutation) => JSON.parse(run(owner, `select public.specialist_command('preview',${json({ request_id: requestId, mutation })});`));
  const received = { action: "transfer.receive", id: id(6), bundle_label: "FS9-RACE" };
  const commit = review => `${auth(owner)} select public.specialist_command('commit',${json({ request_id: review.request_id, fingerprint: review.fingerprint })});`;
  const confirm = review => assert.equal(JSON.parse(pg.sql(`begin; ${commit(review)} commit;`)).state, "confirmed");
  const note = "Synthetic FS9 independent session transfer";
  confirm(prepare(id(6), { action: "transfer.request", to_location_id: location, batch_ids: [batch], planned_date: day, note }));
  confirm(prepare(id(7), { action: "transfer.issue", id: id(6), transport_ref: "FS9 test van", note }));
  const first = prepare(id(8), received);
  const second = prepare(id(9), { ...received, condition_note: "Second receipt attempt" });
  const transfer = await serialize(pg, `begin; ${commit(first)}`, commit(second), result => {
    assert.equal(result.state, "rejected");
    assert.match(result.result.message, /only an issued transfer|already resolved/i);
  }, "fs9_transfer_receipt_race");
  assert.equal(JSON.parse(transfer.split("\n")[0]).state, "confirmed");
  confirm(first);
  assert.equal(pg.sql(`select inventory_location_id||'|'||total_weight_kg||'|'||quantity_pieces||'|'||length_m
    from public.profile_stock_batches where id='${batch}';`), `${location}|20.001|4|20.500`);
  assert.equal(pg.sql(`select count(*)||'|'||sum(m.quantity)||'|'||sum(m.quantity_pieces)||'|'||sum(m.length_m)
    from public.stock_movements m where m.source_type='stock_transfer' and m.source_id='${id(6)}';`), "4|0.000|0|0.000");
  assert.equal(pg.sql(`select count(*) from public.stock_custody_events where source_id='${id(6)}' and event_kind='transfer_receipt' and actor_staff_id='${owner}';`), "1");
  assert.throws(() => run(viewer, `select public.get_finished_stock_ledger('${batch}',1);`), /permission|not permitted/i);
  assert.throws(() => run(foreign, `select public.get_finished_stock_ledger('${batch}',1);`), /unavailable/i);
  assert.throws(() => run(owner, `update public.stock_movements set quantity=1 where source_id='${id(6)}';`), /permission denied/i);
  assert.throws(() => pg.sql(`update public.stock_custody_events set actor_name='Overwrite' where source_id='${id(6)}';`), /immutable|append.only/i);

  const version = (receipt = finishing) => pg.sql(`select updated_at from public.finishing_jobs where id='${receipt}';`);
  const transition = (expected, status, good, rejected, remarks, receipt = finishing) => `${auth(production)} select public.record_finishing_transition(
    '${receipt}',${literal(expected)},${literal(status)},'${vendor}',${status === "sent_to_vendor" ? literal(day) : "null"},
    ${status === "sent_to_vendor" ? "null" : literal(day)},${good ?? "null"},${rejected ?? "null"},${literal(remarks)});`;
  pg.sql(`begin; ${transition(version(), "sent_to_vendor", null, null, "Synthetic dispatch challan")} commit;`);
  const reviewed = version();
  const receipt = transition(reviewed, "received", 41.375, 8.625, "Measured first receipt");
  await serialize(pg, `begin; ${receipt}`, transition(reviewed, "received", 42, 8, "Competing receipt"), /receipt changed/i, "fs9_finishing_receipt_race");
  pg.sql(`begin; ${transition(version(), "completed", 41.375, 8.625, "Reviewed finishing quantities")} commit;`);
  const custody = JSON.parse(run(owner, `select public.get_finishing_custody('${finishing}');`));
  assert.deepEqual([custody.sent_kg, custody.vendor_kg, custody.accepted_kg, custody.rejected_in_custody_kg], [50, 0, 41.375, 8.625]);
  assert.ok(custody.signoff_at);
  assert.equal(pg.sql(`select count(*) from public.stock_custody_events where source_id='${finishing}' and event_kind='finishing_receipt' and actor_staff_id='${production}';`), "1");
  assert.equal(pg.sql(`select count(*) from public.stock_movements where source_id='${finishing}' and source_type='finishing_job';`), "4");
  // 20261202101000 adds a separate vendor-custody account; its issue and receipt legs must net to zero once received back.
  assert.equal(pg.sql(`select count(*)||'|'||sum(quantity) from public.stock_movements where source_id='${finishing}' and source_type='finishing_custody';`), "2|0.000");
  assert.equal(pg.sql(`select count(*) from public.packaging_jobs where finishing_job_id='${finishing}';`), "1");
  assert.throws(() => run(foreign, `select public.get_finishing_custody('${finishing}');`), /unavailable/i);
  assert.throws(() => run(production, `update public.finishing_jobs set output_weight_kg=50 where id='${finishing}';`), /permission denied/i);
  const disposition = run(owner, `select public.record_material_disposition('finishing_reject','${finishing}',null,'rework',2.125,null,'Native test reject kept for rework');`);
  assert.equal(pg.sql(`select quantity from public.stock_movements where source_id='${disposition}';`), "-2.125");
  assert.equal(JSON.parse(run(owner, `select public.get_finishing_custody('${finishing}');`)).rejected_in_custody_kg, 6.5);

  pg.sql(`begin; set local session_replication_role=replica;
    insert into public.finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,input_weight_kg,status)
      values('${sibling}','${company}','${order}','${job}','powder_coating',20,'planned');
    commit;`);
  pg.sql(`begin; ${transition(version(sibling), "in_process", null, null, "Second finishing lot", sibling)} commit;`);
  pg.sql(`begin; ${transition(version(sibling), "completed", 15, 5, "Verified second finishing lot", sibling)} commit;`);
  pg.sql(`begin; set local session_replication_role=replica;
    insert into public.feature_flags(company_id,module_name,is_enabled) values('${company}','quality_compliance',false)
      on conflict(company_id,module_name) do update set is_enabled=excluded.is_enabled;
    insert into public.packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate)
      values('${wrap}','${company}','FS9-WRAP','FS9 test wrap','stretch_film','meter',100,1);
    update public.packaging_jobs set status='completed' where finishing_job_id in ('${finishing}','${sibling}');
    insert into public.packaging_job_materials(company_id,job_id,material_id,quantity_required)
      select company_id,id,'${wrap}',1 from public.packaging_jobs where finishing_job_id in ('${finishing}','${sibling}');
    commit;`);
  const sources = JSON.parse(run(owner, `select public.get_finishing_packing_sources('${order}','${job}');`));
  assert.deepEqual(sources.map(row => [row.id,row.available_kg]), [[finishing,41.375],[sibling,15]]);
  const bundle = { id:id(13),order_id:order,source_line_id:job,source_kind:"production",bundle_number:"FS9-EXACT-LOT",number_of_pieces:2,
    net_length_m:10,gross_weight_kg:11,tare_weight_kg:1 };
  const saveBundle = observations => run(owner, `select public.physical_bundle_command('bundle.record',${json(observations)});`);
  assert.throws(() => saveBundle(bundle), /exact finishing receipt/i);
  assert.throws(() => saveBundle({ ...bundle, finishing_job_id: id(99) }), /receipt is unavailable/i);
  assert.throws(() => saveBundle({ ...bundle, finishing_job_id: sibling, gross_weight_kg: 16.001 }), /exceeds the remaining/i);
  assert.equal(JSON.parse(saveBundle({ ...bundle, finishing_job_id: finishing })).replayed,false);
  assert.equal(JSON.parse(saveBundle({ ...bundle, finishing_job_id: finishing })).replayed,true);
  assert.equal(pg.sql(`select finishing_job_id from public.prepared_physical_bundles where id='${bundle.id}';`),finishing);
  const ship = () => run(owner, `select public.save_ready_dispatch_atomic(null,${json({order_id:order,dispatch_date:day,total_weight_kg:10,total_tare_weight_kg:1})},${json([{
    source_kind:"production",source_line_id:job,source_record_id:order,order_item_id:line,profile_id:profile,bundle_number:bundle.bundle_number,
    number_of_pieces:2,net_length_m:10,gross_weight_kg:11,tare_weight_kg:1
  }])});`);
  const dispatch = ship();
  assert.equal(pg.sql(`select finishing_job_id from public.packing_list_items where dispatch_id='${dispatch}' and bundle_number='${bundle.bundle_number}';`),finishing);

  pg.sql("select private.fs_run_nightly_connection_health(); select private.fs_run_nightly_connection_health();");
  const report = JSON.parse(run(owner, "select public.get_connection_health_trend();"));
  assert.equal(report.length, 1);
  assert.equal(report[0].status, "succeeded");
  assert.equal(report[0].snapshot.as_of_date, day);
  assert.ok(report[0].snapshot.groups.some(row => row.issue === "job_missing_order_line"));
  assert.throws(() => run(viewer, "select public.get_connection_health_trend();"), /permission|not permitted/i);
  console.log("FS Batch 9 independent transfer and finishing receipts posted exactly once; custody, staff identity, role restrictions and nightly replay verified.");
}
