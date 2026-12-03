import assert from "node:assert/strict";

const prior = (n) => `f5170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const id = (n) => `f5080000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const auth = (actor) => `set local request.jwt.claim.sub='${actor}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;

async function ready(check) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error("Phase 8 concurrent transaction did not reach its barrier");
}

export async function verifyFsBatch8Postgres(pg) {
  const company = prior(1), quality = prior(11), owner = prior(10), factoryManager = prior(24);
  const profile = id(1), order = id(2), signed = id(3), recheck = id(4);
  pg.sql(`begin; set local session_replication_role=replica;
    insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m)
      values('${profile}','${company}','FS8-TEST','Synthetic finished stock',1);
    insert into public.orders(id,company_id,customer_id,order_number,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg)
      values('${order}','${company}','${prior(50)}','FS8-ORD',current_date,'order_confirmed',80,80);
    insert into public.order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m,
      section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,finishing_type)
      values('${id(5)}','${company}','${order}','${profile}','Native synthetic line',8,5,1,40,40,350,18,'mill_finish');
    commit;`);
  const batch = pg.sql(`begin; ${auth(owner)} select public.record_opening_stock_batch('${profile}','mill_finish',20,4,5,
    '6063','T5','FS8-TEST-BATCH','Test rack','Synthetic signed opening count'); commit;`);
  const body = (status) => JSON.stringify({ profile_stock_batch_id: batch, quantity_checked_kg: 20,
    inspection_date: "2026-11-24T09:00:00+05:30", surface_finish_ok: true, notes: "Synthetic visual inspection evidence", status });
  const save = (key, status) => `select public.save_quality_inspection('${key}',null,null,'${body(status)}'::jsonb);`;
  assert.throws(() => pg.sql(`begin; ${auth(factoryManager)} select public.save_quality_inspection('${id(9)}',null,null,
    '{"production_job_id":"${prior(53)}","profile_id":"${prior(51)}","quantity_checked_kg":1,"inspection_date":"2026-11-24","status":"pending"}'); commit;`), /production inspection requires quality/i);
  assert.equal(pg.sql(`begin; ${auth(factoryManager)} ${save(signed, "approved")} commit;`), signed);

  const reserve = `insert into public.profile_stock_reservations(company_id,profile_stock_batch_id,profile_id,order_id,reserved_weight_kg,
    reserved_length_m,reserved_pieces,status,created_by) values('${company}','${batch}','${profile}','${order}',5,5,1,'active','${owner}');`;
  const session = pg.session();
  const end = session.completed.catch(error => error);
  let duplicate;
  try {
    session.child.stdin.write(`begin; ${auth(quality)} ${save(recheck, "rework")}\n\\echo FS8_HOLD_READY\n`);
    await ready(() => session.output().includes("FS8_HOLD_READY") || session.child.exitCode !== null);
    if (!session.output().includes("FS8_HOLD_READY")) throw await end;
    assert.throws(() => pg.sql(`begin; ${auth(owner)} ${reserve} commit;`), /stock is being updated/i);

    const retry = pg.session();
    duplicate = retry.completed.catch(error => error);
    retry.child.stdin.end(`begin; set local application_name='fs8_repeat_inspection'; ${auth(quality)} ${save(recheck, "rework")} commit;`);
    await ready(() => pg.sql("select exists (select 1 from pg_stat_activity where application_name='fs8_repeat_inspection' and cardinality(pg_blocking_pids(pid))>0)") === "t");
    session.child.stdin.end("commit;\n");
    const first = await end;
    const second = await duplicate;
    if (first instanceof Error) throw first;
    if (second instanceof Error) throw second;
    assert.ok(first.includes(recheck));
    assert.equal(second, recheck);
  } finally {
    if (!session.child.stdin.writableEnded) session.child.stdin.end("rollback;\n");
    await end;
    await duplicate;
  }

  assert.throws(() => pg.sql(`begin; ${auth(owner)} ${reserve} commit;`), /QC hold/i);
  assert.equal(pg.sql(`select qc_status || '|' || total_weight_kg from public.profile_stock_batches where id='${batch}'`), "on_hold|20.000");
  assert.equal(pg.sql(`select count(*) from public.quality_inspections where profile_stock_batch_id='${batch}'`), "2");
  assert.equal(pg.sql(`select count(*) from public.profile_stock_reservations where profile_stock_batch_id='${batch}'`), "0");
  console.log("FS Batch 8 independent sessions verified a competing reservation and replay of the same QC hold without duplicate records or stock movement.");
}
