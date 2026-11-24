import assert from "node:assert/strict";
import { overlap } from "./verify-fs-batch3-postgres.mjs";

const id = n => `f5260000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const fixture = n => `f5170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = fixture(1);
const owner = fixture(10);
const planner = fixture(21);
const asUser = actor => `set local request.jwt.claim.sub='${actor}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;

export async function verifyFsBatch6Postgres(pg) {
  const { sql } = pg;
  const request = id(1);
  const result = await overlap(pg, `hashtextextended('fs-commercial:${company}:${request}',0)`, request,
    `begin; ${asUser(owner)} select public.create_manual_task('${request}','{"title":"Synthetic concurrent task request"}'::jsonb)->>'id'; commit;`);
  assert.equal(result.results[0], result.results[1]);
  const task = result.results[0];
  assert.match(task, /^[0-9a-f-]{36}$/);
  assert.equal(sql(`select count(*) from tasks where company_id='${company}' and title='Synthetic concurrent task request'`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${task}' and action_type='task_created' and actor_user_id='${owner}'`), "1");

  const order = id(12), line = id(13), die = id(14), profile = fixture(51), customer = fixture(50);
  sql(`begin; set local session_replication_role=replica;
    insert into public.dies(id,company_id,profile_id,die_number,die_status) values('${die}','${company}','${profile}','FS6-PRESS-DIE','active');
    insert into public.orders(id,company_id,customer_id,order_number,order_date,current_stage,production_profile_id)
      values('${order}','${company}','${customer}','FS6-PRESS-ORDER',current_date,'order_confirmed','${profile}');
    insert into public.order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,
      length_per_piece_m,section_weight_kg_per_m,quantity_kg,manufacturing_weight_kg)
      values('${line}','${company}','${order}','${profile}','${die}','Synthetic press line',20,5,1,100,100);
    commit;`);
  const saveJob = kg => `select public.save_production_job_atomic(null,'${JSON.stringify({
    order_id: order, profile_id: profile, die_id: die, source_record_id: order, source_line_id: line,
    status: "planned", planned_quantity_kg: kg, length_per_piece_m: 5, pieces: kg / 5, required_billet_count: 0,
  })}'::jsonb,array[]::uuid[]);`;

  const first = pg.session();
  const firstFinished = first.completed.then(value => ({ value }), error => ({ error }));
  let secondFinished;
  try {
    first.child.stdin.write(`begin; ${asUser(planner)} ${saveJob(60)} select 'fs6_first_job_ready';\n`);
    const deadline = Date.now() + 8_000;
    while (!first.output().includes("fs6_first_job_ready") && first.child.exitCode === null && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!first.output().includes("fs6_first_job_ready")) {
      first.child.stdin.end("rollback;\n");
      const outcome = await firstFinished;
      throw outcome.error ?? new Error("First independent production session did not reach the test barrier");
    }
    const second = pg.session();
    secondFinished = second.completed.then(value => ({ value }), error => ({ error }));
    second.child.stdin.end(`begin; set local application_name='fs6_second_plan'; ${asUser(planner)} ${saveJob(60)} commit;`);
    const waitDeadline = Date.now() + 8_000;
    let queued = false;
    while (!queued && second.child.exitCode === null && Date.now() < waitDeadline) {
      queued = sql("select exists(select 1 from pg_stat_activity where application_name='fs6_second_plan' and cardinality(pg_blocking_pids(pid))>0)") === "t";
      if (!queued) await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(queued, "The second authentic planning session must wait on the first order transaction");
    first.child.stdin.end("commit;\n");
    const committed = await firstFinished;
    if (committed.error) throw committed.error;
    const competing = await secondFinished;
    assert.match(competing.error?.message ?? "", /remaining kilogram balance/i);
  } finally {
    if (!first.child.stdin.writableEnded) first.child.stdin.end("rollback;\n");
    await firstFinished;
    await secondFinished;
  }
  sql(`begin; ${asUser(planner)} ${saveJob(40)} commit;`);
  assert.equal(sql(`select count(*)||'|'||sum(planned_quantity_kg) from production_job_lines where company_id='${company}' and order_item_id='${line}'`), "2|100.000");
  console.log("FS batch 6: independent sessions committed one manual task and audit, and 60 + 40 kg of valid production planning against a 100 kg line.");
}
