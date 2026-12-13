import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serialize } from "./verify-fs-batch7-postgres.mjs";

const id = number => `f5100000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const company = id(40), foreignCompany = id(41), owner = id(42), viewer = id(43), foreign = id(44), planner = id(45);
const profile = id(46), customer = id(47), order = id(1), north = id(2), south = id(3), die = id(4), wrap = id(5);
const literal = text => `'${String(text).replaceAll("'", "''")}'`;
const json = value => `${literal(JSON.stringify(value))}::jsonb`;
const asActor = actor => `set local request.jwt.claim.sub='${actor}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;

export async function verifyFsBatch10Postgres(pg) {
  const run = (actor, sql) => pg.sql(`begin; ${asActor(actor)} ${sql} commit;`);
  const seed = sql => pg.sql(`begin; set local session_replication_role=replica; ${sql} commit;`);
  const actors = [[owner, company, "owner"], [viewer, company, "viewer"], [foreign, foreignCompany, "owner"], [planner, company, "production_manager"]];
  const day = pg.sql("select private.business_today();");
  seed(`insert into public.companies(id,name) values('${company}','FS10 synthetic company'),('${foreignCompany}','FS10 isolation fixture');
    ${actors.map(([staff, tenant, role]) => `insert into auth.users(id,email) values('${staff}','${staff}@example.test');
      insert into public.app_users(id,company_id,email,full_name,role,is_active)
        values('${staff}','${tenant}','${staff}@example.test','FS10 ${role}','${role}',true);`).join("\n")}
    insert into public.customers(id,company_id,customer_name) values('${customer}','${company}','FS10 fixture customer');
    insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper)
      values('${profile}','${company}','FS10-PROFILE','FS10 fixture profile',1,'6063','F');
    insert into public.dies(id,company_id,profile_id,die_number,die_status) values('${die}','${company}','${profile}','FS10-DIE','active');
    insert into public.orders(id,company_id,customer_id,order_number,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg)
      values('${order}','${company}','${customer}','FS10-SHARED','${day}','order_confirmed',900,900);
    insert into public.order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,
      section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,finishing_type) values
      ('${north}','${company}','${order}','${profile}','${die}','North lot',60,5,1,450,450,350,18,'powder_coating'),
      ('${south}','${company}','${order}','${profile}','${die}','South lot',60,5,1,450,450,420,18,'powder_coating');`);
  const job = run(planner, `select public.save_production_job_atomic(null,${json({ order_id: order, profile_id: profile, die_id: die,
    source_record_id: order, source_line_id: north, status: "planned", planned_quantity_kg: 90,
    length_per_piece_m: 5, pieces: 18, finishing_type: "powder_coating", required_billet_count: 0 })},array[]::uuid[]);`);
  const version = (relation, key) => pg.sql(`select updated_at from public.${relation} where id='${key}';`);
  run(planner, `select public.set_production_line_plan('${job}',${literal(version("production_jobs", job))},${json([
    { order_item_id: north, planned_quantity_kg: 60 }, { order_item_id: south, planned_quantity_kg: 30 }
  ])});`);
  seed(`update public.production_jobs set status='in_progress' where id='${job}';`);
  run(planner, `select public.record_production_input_exception('${job}','Synthetic input for independent lot checks');`);
  const output = [
    { order_item_id: north, actual_quantity_kg: 60, actual_pieces: 12 },
    { order_item_id: south, actual_quantity_kg: 30, actual_pieces: 6 }
  ];
  run(planner, `select public.record_production_line_output('${job}',${json(output)},${json([{ category: "saw_cut", weight_kg: 5 }])},
    null,false,${literal(version("production_jobs", job))});`);
  assert.equal(pg.sql(`select count(*) from public.finishing_jobs where production_job_id='${job}';`), "0");
  const line = item => pg.sql(`select allocation_id from public.production_job_lines where production_job_id='${job}' and order_item_id='${item}';`);
  const [firstLine, secondLine] = [line(north), line(south)];
  const [firstLot, secondLot] = [id(6), id(7)];
  const allocate = (request, allocation, kg, pcs) => `select public.record_shared_finishing_lot('${request}','${allocation}',${kg},${pcs},${pcs * 5},'FS10 signed issue sheet');`;
  assert.throws(() => run(viewer, allocate(firstLot, firstLine, 40, 8)), /not permitted/i);
  assert.throws(() => run(foreign, allocate(firstLot, firstLine, 40, 8)), /unavailable/i);
  await serialize(pg, `begin; ${asActor(planner)} ${allocate(firstLot, firstLine, 40, 8)}`,
    `${asActor(planner)} ${allocate(id(8), firstLine, 30, 6)}`, /(remaining measured output|measured output remaining)/i, "fs10_finishing_allocation_race");
  assert.equal(run(planner, allocate(firstLot, firstLine, 40, 8)), firstLot);
  run(planner, allocate(secondLot, secondLine, 30, 6));
  assert.equal(pg.sql(`select count(*) from public.finishing_jobs where production_job_id='${job}';`), "2");

  const transition = (lot, status, good = null, rejected = null) => run(planner,
    `select public.record_finishing_transition('${lot}',${literal(version("finishing_jobs", lot))},'${status}',null,null,
      ${status === "completed" ? literal(day) : "null"},${good ?? "null"},${rejected ?? "null"},'FS10 weighed receipt');`);
  transition(firstLot, "in_process");
  transition(firstLot, "completed", 34, 6);
  transition(secondLot, "in_process");
  transition(secondLot, "completed", 28, 1);
  const measure = (lot, pcs, metres) => run(planner,
    `select public.record_shared_finishing_measurements('${lot}',${literal(version("finishing_jobs", lot))},${pcs},${metres},'FS10 accepted count sheet');`);
  assert.throws(() => measure(firstLot, 9, 45), /fit the issued lot/i);
  measure(firstLot, 7, 35);
  measure(secondLot, 5, 25);
  seed(`insert into public.feature_flags(company_id,module_name,is_enabled) values('${company}','quality_compliance',true)
      on conflict(company_id,module_name) do update set is_enabled=excluded.is_enabled;
    insert into public.packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate)
      values('${wrap}','${company}','FS10-WRAP','FS10 native wrap','stretch_film','meter',100,1);
    update public.packaging_jobs set status='completed' where finishing_job_id in ('${firstLot}','${secondLot}');
    insert into public.packaging_job_materials(company_id,job_id,material_id,quantity_required)
      select company_id,id,'${wrap}',1 from public.packaging_jobs where finishing_job_id in ('${firstLot}','${secondLot}');
    insert into public.quality_inspections(company_id,production_job_id,finishing_job_id,profile_id,batch_number,quantity_checked_kg,status,surface_finish_ok)
      values('${company}','${job}','${firstLot}','${profile}','FS10-N',18,'approved',true),
        ('${company}','${job}','${secondLot}','${profile}','FS10-S',28,'pending',true);`);
  const sources = allocation => JSON.parse(run(owner, `select public.get_finishing_packing_sources('${order}','${allocation}');`));
  assert.deepEqual(sources(firstLine).map(row => [row.id, row.available_kg]), [[firstLot, 18]]);
  assert.deepEqual(sources(secondLine), []);
  const bundle = { id: id(9), order_id: order, source_line_id: firstLine, source_kind: "production", finishing_job_id: firstLot,
    bundle_number: "FS10-NORTH-01", number_of_pieces: 5, net_length_m: 25, gross_weight_kg: 15, tare_weight_kg: 1 };
  const bundleCommand = observations => `select public.physical_bundle_command('bundle.record',${json(observations)});`;
  const prepare = observations => run(owner, bundleCommand(observations));
  assert.throws(() => prepare({ ...bundle, finishing_job_id: secondLot }), /different order line/i);
  const competingBundle = { ...bundle, id: id(10), bundle_number: "FS10-EXCESS", gross_weight_kg: 6, number_of_pieces: 2, net_length_m: 10 };
  const savedBundle = await serialize(pg, `begin; ${asActor(owner)} ${bundleCommand(bundle)}`,
    `${asActor(owner)} ${bundleCommand(competingBundle)}`, /quality evidence is being updated/i, "fs10_prepared_lot_race", { waitsForLock: false });
  assert.equal(JSON.parse(savedBundle.split("\n", 1)[0]).id, bundle.id);
  assert.equal(sources(firstLine)[0].available_kg, 4);
  assert.throws(() => prepare(competingBundle), /remaining released/i);
  assert.throws(() => prepare({ ...bundle, id: id(11), bundle_number: "FS10-EXCESS-PCS", gross_weight_kg: 3, number_of_pieces: 4, net_length_m: 20 }), /remaining released/i);
  const dispatch = run(owner, `select public.save_ready_dispatch_atomic(null,${json({ order_id: order, dispatch_date: day, total_weight_kg: 14,
    total_tare_weight_kg: 1 })},${json([{ source_kind: "production", source_line_id: job, source_record_id: order, order_item_id: north,
    profile_id: profile, bundle_number: bundle.bundle_number, number_of_pieces: 5, net_length_m: 25, gross_weight_kg: 15, tare_weight_kg: 1 }])});`);
  const packing = pg.sql(`select id from public.packing_list_items where dispatch_id='${dispatch}' and finishing_job_id='${firstLot}';`);
  assert.ok(packing);
  assert.equal(sources(firstLine)[0].available_kg, 4);
  assert.equal(pg.sql(`select delivery_status from public.dispatches where id='${dispatch}'`), "pending");
  const activate = `select public.transition_dispatch_delivery_atomic('${dispatch}','dispatched');`;
  assert.throws(() => run(owner, activate), /scan every bundle/i);
  const label = `EO2:dispatch_package:${packing}:synthetic`;
  seed(`insert into public.qr_codes(company_id,entity_type,entity_id,qr_value,status)
    values('${company}','dispatch_package','${packing}','${label}','active');`);
  const scan = `select public.scan_dispatch_bundle('${dispatch}','${label}');`;
  assert.throws(() => run(viewer, scan), /not permitted/i);
  assert.throws(() => run(foreign, scan), /open dispatch/i);
  await serialize(pg, `begin; ${asActor(owner)} ${scan}`, `${asActor(owner)} ${scan}`, /already loaded/i, "fs11_dispatch_scan_race");
  assert.equal(pg.sql(`select count(*) from private.fs_dispatch_load_scans where dispatch_id='${dispatch}' and removed_at is null;`), "1");
  assert.throws(() => run(owner, activate), /finalize the linked dispatch weighing/i);
  seed(`insert into public.weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,dispatch_id,instrument_ref,
      calibration_valid_until,tolerance_kg,status,net_kg,opened_by,finalized_by,finalized_at)
      values('${id(22)}','${company}','FS10-BRIDGE','DL01FS10','dispatch','${dispatch}','FS10 bridge','${day}',0.2,'finalized',14.5,'${owner}','${owner}',now());`);
  run(owner, `select public.approve_metal_tolerance('${id(34)}','dispatch',0.2,0,'Synthetic initial plant dispatch tolerance');`);
  assert.throws(() => run(owner, activate), /beyond the approved tolerance/i);
  assert.equal(pg.sql(`select count(*) from private.fs_connection_issues('${company}')
    where issue='dispatch_gate_outside_tolerance' and entity_id='${dispatch}';`), "1");
  run(owner, `select public.approve_metal_tolerance('${id(35)}','dispatch',0.5,0,'Synthetic revised plant dispatch tolerance');`);
  assert.equal(run(owner, activate), order);
  assert.equal(run(owner, activate), order);
  assert.equal(pg.sql(`select count(*) from private.fs_dispatch_gate_releases where dispatch_id='${dispatch}';`), "1");

  const heat = id(15), billet = id(16), invoice = id(17), missingInvoice = id(18);
  seed(`insert into public.foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,status)
    values('${heat}','${company}','FS10-CAST','FS10-F1',10010,'6063','F',1000,152,1,'planned');
    insert into public.foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,
      billet_length_mm,alloy,temper,weight_kg,measured_weight_kg,production_job_id,status)
      values('${billet}','${company}','${heat}','FS10-BILLET',1,6,152,1000,'6063','F',95.250,95.250,'${job}','consumed');
    insert into public.production_billet_issues(company_id,production_job_id,billet_id,issued_by)
      values('${company}','${job}','${billet}','${planner}');
    insert into public.invoices(id,company_id,customer_id,order_id,dispatch_id,invoice_number,status)
      values('${invoice}','${company}','${customer}','${order}','${dispatch}','FS10-INVOICE','draft'),
      ('${missingInvoice}','${company}','${customer}','${order}','${dispatch}','FS10-MISSING','cancelled');
    insert into public.invoice_items(company_id,invoice_id,line_kind,source_record_id,source_line_id)
      values('${company}','${invoice}','goods','${dispatch}','${packing}');
    alter table public.invoice_items drop constraint fs_invoice_packed_line_required;
    insert into public.invoice_items(company_id,invoice_id,line_kind,source_record_id)
      values('${company}','${missingInvoice}','goods','${dispatch}');
    alter table public.invoice_items add constraint fs_invoice_packed_line_required check(line_kind<>'goods' or
      (packing_list_item_id is not null and packing_dispatch_id is not null)) not valid;`);
  const trace = (actor, kind, reference) => JSON.parse(run(actor, `select public.get_metal_trace('${kind}','${reference}');`));
  const forwards = trace(owner, "heat", "FS10-CAST").rows.find(row => row.invoice_id === invoice);
  assert.deepEqual([forwards.bundle_id, forwards.order_item_id, forwards.finishing_job_id, forwards.dispatch_id], [packing, north, firstLot, dispatch]);
  const backwards = trace(viewer, "invoice", "FS10-INVOICE").rows[0];
  assert.equal(backwards.jobs[0].sources[0].heat_id, heat);
  assert.equal(backwards.jobs[0].trace_state, "missing_heat_evidence");
  assert.ok(trace(owner, "invoice", "FS10-MISSING").rows[0].issues.includes("missing_bundle_link"));
  assert.throws(() => trace(foreign, "invoice", "FS10-INVOICE"), /does not identify/i);
  const press = JSON.parse(run(owner, `select public.get_metal_balance('extrusion','${job}');`)).rows[0];
  assert.deepEqual([press.basis_kg, press.accounted_kg, press.unexplained_kg], [95.25, 95, 0.25]);
  const load = JSON.parse(run(owner, `select public.get_metal_balance('dispatch','${dispatch}');`)).rows[0];
  assert.deepEqual([load.basis_kg, load.accounted_kg, load.unexplained_kg, load.details.packed_metal_kg], [15, 14.5, 0.5, 14]);

  const scrap = pg.sql(`select lot.id from public.foundry_aluminium_scrap lot join public.scrap_records r
    on (r.company_id,r.id)=(lot.company_id,lot.source_scrap_record_id) where (r.company_id,r.production_job_id)=('${company}','${job}');`);
  const withdrawal = (request, kg, kind) => `select public.record_scrap_lot_outflow('${request}','${scrap}','${kind}',${kg},'FS10 weighed withdrawal document');`;
  await serialize(pg, `begin; ${asActor(owner)} ${withdrawal(id(12), 3, "sale")}`,
    `${asActor(owner)} ${withdrawal(id(13), 3, "rework")}`, /remaining kilograms/i, "fs10_scrap_withdrawal_race");
  assert.equal(run(owner, withdrawal(id(12), 3, "sale")), id(12));
  assert.equal(run(owner, withdrawal(id(13), 2, "rework")), id(13));
  const ledger = JSON.parse(run(owner, `select public.get_scrap_lot_ledger('${scrap}');`));
  assert.equal(ledger.ledger_kg, 0);
  assert.deepEqual(ledger.rows.map(row => [row.movement_type, row.quantity]), [["scrap_rework", -2], ["scrap_sale", -3], ["scrap_receipt", 5]]);
  const rejectScrap = run(owner, `select public.record_material_disposition('finishing_reject','${firstLot}',null,'scrap',2,null,'FS10 weighed reject transfer');`);
  assert.equal(pg.sql(`select count(*) from public.material_dispositions d join public.foundry_aluminium_scrap s on s.id=d.foundry_scrap_id
    where d.id='${rejectScrap}' and s.source_finishing_job_id='${firstLot}';`), "1");

  const measuredScrap = run(owner, `select public.save_foundry_record('scrap','${id(23)}',null,null,${json({
    weight_kg: 20, scrap_source: "in_house", scrap_quality: "clean", alloy: "6063", origin_reference: "FS10 remelt trial lot", status: "available"
  })});`);
  const remelt = run(owner, `select public.save_foundry_record('heat','${id(24)}',null,null,${json({
    furnace_number: "FS10-F1", batch_sequence: 10501, alloy: "6063", temper: "F", billet_length_mm: 100,
    billet_diameter_mm: 152, billet_diameter_inch: 6, billet_count: 1, status: "planned", scrap_id: measuredScrap,
    scrap_percentage: 100, external_aluminium_percentage: 0
  })});`);
  const remeltLedger = () => JSON.parse(run(owner, `select public.get_scrap_lot_ledger('${measuredScrap}');`));
  const charged = remeltLedger().rows[0];
  assert.deepEqual([charged.movement_type, charged.source_id], ["remelt_issue", remelt]);
  assert.ok(charged.quantity < 0);
  run(owner, `select public.save_foundry_record('heat','${id(25)}','${remelt}',${literal(version("foundry_batches", remelt))},'{"status":"cancelled"}');`);
  const restored = remeltLedger();
  assert.equal(restored.ledger_kg, 20);
  assert.deepEqual([restored.rows[0].movement_type, restored.rows[0].source_id, restored.rows[0].quantity],
    ["remelt_return", remelt, -charged.quantity]);

  const finishingBalance = () => JSON.parse(run(owner, `select public.get_metal_balance('finishing','${secondLot}');`)).rows[0];
  assert.deepEqual([finishingBalance().unexplained_kg, finishingBalance().state], [1, "tolerance_pending"]);
  const approval = `select public.approve_metal_tolerance('${id(14)}','finishing',0.2,1,'Synthetic approved plant tolerance');`;
  assert.throws(() => run(viewer, approval), /not permitted/i);
  assert.equal(run(owner, approval), "1");
  assert.deepEqual([finishingBalance().tolerance_kg, finishingBalance().state], [0.3, "outside_tolerance"]);
  const stock = id(19);
  seed(`insert into public.profile_stock_batches(id,company_id,profile_id,finish,total_weight_kg,length_m,quantity_pieces,location,status,origin_type)
      values('${stock}','${company}','${profile}','mill_finish',10,10,2,'Count rack A','available','legacy_unverified');
    insert into public.stock_ledger_accounts(company_id,material_kind,profile_stock_batch_id,unit,observed_opening_quantity,
      opening_custody,opening_pieces,opening_length_m,opening_snapshot)
      values('${company}','finished_stock','${stock}','kg',10,'recorded:Count rack A',2,10,'{"basis":"observed_projection"}');`);
  const count = (request, kg) => `select public.review_signed_opening_count('finished','${stock}','${request}','${day}',
    'FS10 signed inventory count sheet',${json({ kg, pieces: 2, length_m: 10, latest_event_id: null, custody: "recorded:Count rack A" })});`;
  assert.throws(() => run(viewer, count(id(20), 9)), /not permitted/i);
  assert.equal(JSON.parse(run(owner, count(id(20), 9))).state, "discrepancy");
  pg.sql("select private.fs_run_nightly_connection_health();");
  const runs = JSON.parse(run(owner, "select public.get_connection_health_trend();"));
  assert.equal(runs[0].status, "succeeded");
  assert.equal(runs[0].trigger_source, "cron");
  const health = runs[0].snapshot;
  assert.ok(health.groups.some(group => group.issue === "finishing_weight_outside_tolerance"
    && group.sample.some(row => row.entity_id === secondLot && row.entity_type === "finishing_job")));
  assert.ok(health.groups.some(group => group.issue === "signed_opening_count_discrepancy" && group.sample.some(row => row.entity_id === stock)));
  assert.equal(JSON.parse(run(owner, count(id(21), 10))).state, "reconciled");
  assert.equal(JSON.parse(run(owner, count(id(21), 10))).id, id(21));
  const signed = JSON.parse(run(owner, `select public.get_opening_count_reviews('finished',array['${stock}'::uuid]);`));
  assert.deepEqual([signed[0].signed_on, signed[0].state, signed[0].measured.kg], [day, "reconciled", 10]);
  assert.ok(signed[0].signer_name);
  assert.match(pg.sql(readFileSync(new URL("../sql/fs-billet-compatibility-consumers.sql", import.meta.url), "utf8")), /billet_batches\|v/);
  console.log("FS batch 10: competing lot and scrap withdrawals, partial QC, exact manifest, two-way trace, three weight balances, signed counts, and nightly findings passed.");
}
