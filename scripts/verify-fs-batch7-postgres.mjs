import assert from "node:assert/strict";

const id = n => `f5270000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const prior = n => `f5170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = prior(1), owner = prior(10), planner = prior(21);
const actor = user => `set local request.jwt.claim.sub='${user}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;

async function waitFor(condition, description) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(description);
}

export async function serialize(pg, statement, competingStatement, expectedRejection, app, { waitsForLock = true } = {}) {
  const first = pg.session();
  const firstEnd = first.completed.catch(error => error);
  let secondEnd;
  try {
    first.child.stdin.write(`${statement}\n\\echo FS_FIRST_READY\n`);
    await waitFor(() => first.output().includes("FS_FIRST_READY") || first.child.exitCode !== null, `${app}: first transaction did not reach the barrier`);
    if (!first.output().includes("FS_FIRST_READY")) throw await firstEnd;
    const second = pg.session();
    secondEnd = second.completed.catch(error => error);
    second.child.stdin.end(`begin; set local application_name='${app}'; ${competingStatement} commit;`);
    let immediateResult;
    if (waitsForLock) {
      await waitFor(() => pg.sql(`select exists(select 1 from pg_stat_activity where application_name='${app}' and cardinality(pg_blocking_pids(pid))>0)`) === "t",
        `${app}: the competing transaction did not wait for the first`);
    } else {
      immediateResult = await secondEnd;
    }
    first.child.stdin.end("commit;\n");
    const committed = await firstEnd;
    if (committed instanceof Error) throw committed;
    const competing = immediateResult ?? await secondEnd;
    if (expectedRejection instanceof RegExp) {
      assert.ok(competing instanceof Error, `${app}: competing write unexpectedly committed`);
      assert.match(competing.message, expectedRejection);
    } else {
      if (competing instanceof Error) throw competing;
      expectedRejection(JSON.parse(competing));
    }
    return committed;
  } finally {
    if (!first.child.stdin.writableEnded) first.child.stdin.end("rollback;\n");
    await firstEnd;
    await secondEnd;
  }
}

export async function verifyFsBatch7Postgres(pg) {
  const order = id(1), north = id(2), south = id(3), profile = prior(51), customer = prior(50), die = id(4);
  pg.sql(`begin; set local session_replication_role=replica;
    insert into public.dies(id,company_id,profile_id,die_number,die_status) values('${die}','${company}','${profile}','FS7-DIE','active');
    insert into public.orders(id,company_id,customer_id,order_number,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg)
      values('${order}','${company}','${customer}','FS7-SHARED',current_date,'order_confirmed',900,900);
    insert into public.order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,
      section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,finishing_type) values
      ('${north}','${company}','${order}','${profile}','${die}','North lot',50,6,1,450,450,350,18,'mill_finish'),
      ('${south}','${company}','${order}','${profile}','${die}','South lot',50,6,1,450,450,420,18,'mill_finish');
    commit;`);
  const job = pg.sql(`begin; ${actor(planner)} select public.save_production_job_atomic(null,'${JSON.stringify({
    order_id: order, profile_id: profile, die_id: die, source_record_id: order, source_line_id: north, status: "planned",
    planned_quantity_kg: 80, length_per_piece_m: 6, pieces: 16, required_billet_count: 0,
  })}'::jsonb,array[]::uuid[]); commit;`);
  const plan = [{ order_item_id: north, planned_quantity_kg: 43 }, { order_item_id: south, planned_quantity_kg: 37 }];
  const currentVersion = () => pg.sql(`select updated_at from production_jobs where id='${job}'`);
  pg.sql(`begin; ${actor(planner)} select public.set_production_line_plan('${job}','${currentVersion()}','${JSON.stringify(plan)}'::jsonb); commit;`);
  pg.sql(`begin; set local session_replication_role=replica;
    update production_jobs set status='in_progress' where id='${job}'; commit;
    begin; ${actor(planner)} select public.record_production_input_exception('${job}','Synthetic independently recorded input'); commit;`);
  const version = currentVersion();
  const outputs = [{ order_item_id: north, actual_quantity_kg: 43, actual_pieces: 9 }, { order_item_id: south, actual_quantity_kg: 37.001, actual_pieces: 7 }];
  const complete = `${actor(planner)} select public.record_production_line_output('${job}','${JSON.stringify(outputs)}','[]',null,false,'${version}');`;
  await serialize(pg, `begin; ${complete}`, complete, /job status changed/i, "fs7_completion_race");
  assert.equal(pg.sql(`select count(*) from audit_logs where entity_id='${job}' and action='production_line_output_recorded'`), "1");
  assert.equal(pg.sql(`select count(*)||'|'||sum(actual_quantity_kg) from production_job_lines where production_job_id='${job}'`), "2|80.001");

  pg.sql(`begin; set local session_replication_role=replica;
    insert into public.packaging_materials (id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate)
      values('${id(5)}','${company}','FS7-WRAP','Native wrap','stretch_film','meter',100,1);
    update packaging_jobs set status='completed',profile_weight_kg=80.001 where production_job_id='${job}';
    insert into packaging_job_materials(company_id,job_id,material_id,quantity_required)
      select '${company}',id,'${id(5)}',1 from packaging_jobs where production_job_id='${job}';
    insert into quality_inspections(company_id,production_job_id,profile_id,batch_number,quantity_checked_kg,status,surface_finish_ok)
      values('${company}','${job}','${profile}','FS7-NATIVE',80.001,'approved',true);
    commit;`);
  assert.equal(pg.sql(`begin; ${actor(owner)} select released from public.get_shared_dispatch_release('${order}'); commit;`), "t");
  const allocation = pg.sql(`select allocation_id from production_job_lines where production_job_id='${job}' and order_item_id='${south}'`);
  const recorded = {
    id: id(6), order_id: order, source_line_id: allocation, source_kind: "production", bundle_number: "FS7-NATIVE-1",
    number_of_pieces: 7, net_length_m: 42, gross_weight_kg: 38.001, tare_weight_kg: 1,
  };
  const prepare = observation => `${actor(owner)} select public.physical_bundle_command('bundle.record','${JSON.stringify(observation)}'::jsonb);`;
  await serialize(pg, `begin; ${prepare(recorded)}`, prepare({ ...recorded, gross_weight_kg: 38 }),
    /identity was used for different observations/i, "fs7_prepare_race");
  assert.equal(JSON.parse(pg.sql(`begin; ${prepare(recorded)} commit;`)).replayed, true);
  const send = tag => `${actor(owner)} select public.save_ready_dispatch_atomic(null,'${JSON.stringify({
    order_id: order, dispatch_date: "2026-11-23", total_weight_kg: 37.001, total_tare_weight_kg: 1,
  })}'::jsonb,'${JSON.stringify([{
    source_kind: "production", source_line_id: job, source_record_id: order, order_item_id: south, profile_id: profile,
    bundle_number: tag, number_of_pieces: 7, net_length_m: 42, gross_weight_kg: 38.001, tare_weight_kg: 1,
  }])}'::jsonb);`;
  await serialize(pg, `begin; ${send("FS7-NATIVE-1")}`, send("FS7-NATIVE-2"), /(remaining measured output|measured output remaining)/i, "fs7_dispatch_race");
  assert.equal(pg.sql(`select count(*)||'|'||sum(net_weight_kg) from packing_list_items where production_job_id='${job}' and order_item_id='${south}'`), "1|37.001");
  assert.equal(pg.sql(`select count(*) from prepared_physical_bundles where id='${recorded.id}' and dispatch_id is not null`), "1");
  console.log("FS batch 7: independent sessions committed one shared completion, one prepared tag and one exact-line dispatch at recorded precision.");
  await verifyPhysicalBilletLaboratory(pg, profile, customer);
}

async function verifyPhysicalBilletLaboratory(pg, profile, customer) {
  const lot = id(40), order = id(42), vendor = id(43), request = id(44);
  assert.equal(pg.sql(`select exists(select 1 from pg_trigger where tgrelid='public.production_push_events'::regclass
    and tgname='fs_guard_press_push_billet_quality' and tgenabled='O')`), "t");
  const quality = pg.sql(`select id from app_users where company_id='${company}' and is_active and role='quality' order by id limit 1`);
  assert.match(quality, /^[0-9a-f-]{36}$/);
  const inventory = pg.sql(`select id from app_users where company_id='${company}' and is_active and role='inventory_manager' order by id limit 1`);
  assert.match(inventory, /^[0-9a-f-]{36}$/);
  const po = id(46), line = id(47), receipt = id(48), receiptLine = id(49), competingLot = id(53);
  pg.sql(`begin; set local session_replication_role=replica;
    insert into vendors(id,company_id,vendor_name,vendor_type)
      values('${vendor}','${company}','Synthetic laboratory and supplier','aluminum_billets');
    update aluminium_profiles set alloy='6063',temper='T6' where id='${profile}' and company_id='${company}';
    insert into orders(id,company_id,customer_id,order_number,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg,
      production_profile_id,production_quantity_kg,billet_diameter_required_inch)
      values('${order}','${company}','${customer}','FS7-LAB-NATIVE',current_date,'order_confirmed',400,400,'${profile}',400,7);
    insert into purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,status,idempotency_key,request_hash,created_by,updated_by)
      values('${po}','${company}','${vendor}','Synthetic laboratory and supplier','FS7-PO',current_date,'open','${id(50)}','fs7-test','${owner}','${owner}');
    insert into purchase_order_lines(id,company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent)
      values('${line}','${company}','${po}',1,'Billet receipt fixture','6063 T6','kg',65.670,0,0);
    insert into purchase_receipts(id,company_id,purchase_order_id,receipt_date,reference,idempotency_key,request_hash,created_by)
      values('${receipt}','${company}','${po}',current_date,'FS7-GRN','${id(51)}','fs7-test','${inventory}');
    insert into purchase_receipt_lines(id,company_id,receipt_id,purchase_order_id,purchase_order_line_id,received_quantity,accepted_quantity,rejected_quantity,held_quantity)
      values('${receiptLine}','${company}','${receipt}','${po}','${line}',65.670,0,0,65.670);
    commit; select public.rebuild_order_billet_requirements('${order}');`);
  assert.equal(pg.sql(`select billets_required from order_billet_requirements where order_id='${order}'`), "2");

  const note = "Synthetic sample trace acceptance";
  const assurance = (command, payload) => `select public.assurance_command('${command}','${JSON.stringify(payload)}'::jsonb);`;
  const receiptPreview = (id, mutation, user) => JSON.parse(pg.sql(`begin; ${actor(user)} ${assurance("preview", { request_id: id, mutation })} commit;`));
  const receiptCommit = (preview, user) => `${actor(user)} ${assurance("commit", { request_id: preview.request_id, fingerprint: preview.fingerprint })}`;
  const accepted = receiptPreview(id(52), { action: "incoming.dispose", receipt_line_id: receiptLine,
    disposition: "accept", quantity: 65.670, certificate_ref: "FS7-NATIVE-MTC", evidence: note, note }, quality);
  assert.equal(JSON.parse(pg.sql(`begin; ${receiptCommit(accepted, quality)} commit;`)).state, "confirmed");
  const decision = pg.sql(`select id from incoming_dispositions where receipt_line_id='${receiptLine}' and disposition='accept'`);
  assert.match(decision, /^[0-9a-f-]{36}$/);
  const stock = () => JSON.parse(pg.sql(`begin; ${actor(owner)} select public.get_stock_snapshot(); commit;`));
  const beforeReceipt = stock();
  const release = { action: "incoming.release_physical", receipt_line_id: receiptLine, receipt_acceptance_id: decision,
    receipt_lot_label: "FS7-LAB-LOT", heat_number: "FS7-NATIVE-HEAT", alloy: "6063", temper: "T6",
    diameter_inch: 7, diameter_mm: 178, length_mm: 1000, billet_weights_kg: [65.670], note };
  const intake = receiptPreview(lot, release, inventory);
  const competing = receiptPreview(competingLot, { ...release, receipt_lot_label: "FS7-COMPETING-LOT" }, inventory);
  const winningRelease = await serialize(pg, `begin; ${receiptCommit(intake, inventory)}`, receiptCommit(competing, inventory), result => {
    assert.equal(result.state, "rejected");
    assert.match(result.result.message, /only 0 kg remains for this certificate/i);
  }, "fs7_purchased_billet_receipt_race");
  assert.match(winningRelease, /"state":\s*"confirmed"/);
  assert.equal(JSON.parse(pg.sql(`begin; ${receiptCommit(intake, inventory)} commit;`)).state, "confirmed");
  assert.equal(pg.sql(`select count(*)||'|'||sum(quantity_kg) from incoming_stock_releases where receipt_line_id='${receiptLine}'`), "1|65.670");
  assert.equal(pg.sql(`select count(*) from outsourced_billet_batches where purchase_receipt_line_id='${receiptLine}'`), "1");
  const billet = pg.sql(`select id from foundry_billets where company_id='${company}' and outsourced_batch_id='${lot}'`);
  assert.match(billet, /^[0-9a-f-]{36}$/);
  const batchNumber = pg.sql(`select batch_number from outsourced_billet_batches where id='${lot}'`);
  const freeLot = () => pg.sql(`select kg from private.fs_purchasing_billet_stock('${company}','6063',7) where batch='${batchNumber}'`);
  assert.equal(freeLot(), "65.670");
  assert.equal((stock().billetKg-beforeReceipt.billetKg).toFixed(3), "65.670");
  assert.equal(pg.sql(`select count(*)||'|'||sum(quantity_kg) from billet_stock_events where foundry_billet_id='${billet}' and movement_type='receipt'`), "1|65.670");
  console.log("FS batch 7: concurrent stores sessions posted one certified physical receipt and one 65.670 kg stock movement.");

  const cutover = (command, payload, user) => JSON.parse(pg.sql(`begin; ${actor(user)} select public.ap_cutover('${command}','${JSON.stringify(payload)}'::jsonb); commit;`));
  const cutoverDate = pg.sql("select private.business_today()::text");
  const code = pg.sql(`select billet_code from foundry_billets where id='${billet}'`);
  const section = "billet_stock";
  cutover("start", { cutover_date: cutoverDate }, owner);
  const counted = cutover("load", { section, file_name: "synthetic-count.csv", file_sha256: "a".repeat(64),
    rows: [{ row: 2, values: { billet_code: code, weight_kg: 65.670 } }], control: { count: 1, quantity: 65.670 } }, inventory);
  assert.equal(counted.state, "loaded");
  assert.deepEqual(cutover("sign_off_section", { section }, owner).ledger_totals, { count: 1, quantity: 65.670, amount: 0 });
  assert.equal(pg.sql(`select counted_billet_id from cutover_opening_lines where company_id='${company}' and counted_billet_id='${billet}'`), billet);
  assert.equal(cutover("reverse_section", { section, reason: "Superseded synthetic counts" }, inventory).state, "open");
  assert.equal(pg.sql(`select opening_evidence->'lines'->0->>'counted_billet_id' from cutover_reversal_records where section='billet_stock' and company_id='${company}'`), billet);
  assert.equal(pg.sql(`select count(*)||'|'||sum(quantity_kg) from billet_stock_events where foundry_billet_id='${billet}'`), "1|65.670");
  console.log("FS batch 7: the signed opening count used the received physical billet and reversal archived its identity without a new movement.");

  const due = pg.sql("select (private.ist_today()+3)::text");
  const review = mutation => `select public.specialist_command('preview','${JSON.stringify(mutation)}'::jsonb);`;
  const confirm = preview => `select public.specialist_command('commit','${JSON.stringify({
    request_id: preview.request_id, fingerprint: preview.fingerprint,
  })}'::jsonb);`;
  const preview = JSON.parse(pg.sql(`begin; ${actor(quality)} ${review({ request_id: request, mutation: {
    action: "lab.request", material_kind: "purchased_billet_lot", canonical_outsourced_batch_id: lot,
    sample_ref: "FS7-NATIVE-SAMPLE", lab_vendor_id: vendor,
    tests: [{ code: "tensile", method: "Synthetic method rev 1" }], promised_date: due, note,
  } })} commit;`));
  assert.equal(preview.state, "prepared");

  const allocate = `begin; set local statement_timeout='4s'; ${actor(planner)} select public.allocate_billet_to_order('${billet}','${order}'); commit;`;
  const hold = pg.session();
  const finish = hold.completed.catch(error => error);
  try {
    hold.child.stdin.write(`begin; ${actor(quality)} ${confirm(preview)}\n\\echo FS7_PHYSICAL_LAB_READY\n`);
    await waitFor(() => hold.output().includes("FS7_PHYSICAL_LAB_READY") || hold.child.exitCode !== null,
      "The laboratory transaction did not reach its pre-commit barrier");
    if (!hold.output().includes("FS7_PHYSICAL_LAB_READY")) throw await finish;
    assert.match(hold.output(), /"state":\s*"confirmed"/);
    assert.throws(() => pg.sql(allocate), /another laboratory or stock operation in progress/i);
    hold.child.stdin.end("commit;\n");
    const committed = await finish;
    if (committed instanceof Error) throw committed;
  } finally {
    if (!hold.child.stdin.writableEnded) hold.child.stdin.end("rollback;\n");
    await finish;
  }

  assert.throws(() => pg.sql(allocate), /held for laboratory review/i);
  assert.equal(freeLot(), "");
  assert.equal((stock().billetKg-beforeReceipt.billetKg).toFixed(3), "65.670");
  assert.equal(pg.sql(`select status from foundry_billets where id='${billet}'`), "cast");
  assert.equal(JSON.parse(pg.sql(`begin; ${actor(quality)} ${confirm(preview)} commit;`)).state, "confirmed");
  assert.equal(pg.sql(`select count(*) from lab_requests where canonical_outsourced_batch_id='${lot}'`), "1");
  const stop = JSON.parse(pg.sql(`begin; ${actor(quality)} ${review({ request_id: id(45), mutation: {
    action: "lab.stop", id: request, outcome: "cancelled", note,
  } })} commit;`));
  assert.equal(JSON.parse(pg.sql(`begin; ${actor(quality)} ${confirm(stop)} commit;`)).state, "confirmed");
  const allocation = pg.sql(allocate);
  assert.match(allocation, /^[0-9a-f-]{36}$/);
  assert.equal(pg.sql(`select status||'|'||allocation_requirement_id from foundry_billets where id='${billet}'`), `allocated|${allocation}`);
  assert.equal(freeLot(), "");
  assert.equal((stock().billetKg-beforeReceipt.billetKg).toFixed(3), "65.670");
  console.log("FS batch 7: independent laboratory and stock sessions refused the competing allocation and allocated once after the sample was cancelled before testing.");
}
