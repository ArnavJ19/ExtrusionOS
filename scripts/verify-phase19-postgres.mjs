import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { localFsPostgres } from "./lib/fs-postgres-client.mjs";

// Phase 19 (§54): native PostgreSQL scenarios for billet allocation, the transaction every order's production depends
// on. Independent psql sessions (separate backends, real row locks) prove what a single-connection test cannot:
//   10 billet chemistry failure       — billets of a heat whose chemistry failed cannot be allocated
//   11 failed chemistry after issue  — a later failing retest opens a heat recall and holds the heat's free billets
//   13 concurrent billet allocation   — two orders race for one billet; exactly one wins, the counts stay exact
//   14 wrong billet diameter          — refused; the billet stays free
//   15 wrong alloy                    — refused; the billet stays free
//   43 network interruption           — a session killed before commit leaves no allocation and no lock
//   42 duplicate submission           — the same allocation sent twice allocates once
//   44 cross-company access           — another company cannot see or allocate the billet
//   45 cross-department access        — a sales user is refused
// Synthetic, self-contained fixtures under their own ids; runs after the FS native gates or on its own.
const id = (n) => `f5190000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1), foreignCompany = id(2);
const owner = id(10), planner = id(11), sales = id(12), foreignOwner = id(13), quality = id(14);
const customer = id(20), profile = id(21), orderA = id(22), orderB = id(23), heat = id(24), failedHeat = id(25), spec = id(26);
const billet = { race: id(30), diameter: id(31), alloy: id(32), killed: id(33), duplicate: id(34), failed: id(35), spare: id(36) };
const actor = (user) => `set local request.jwt.claim.sub='${user}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;
const allocate = (user, b, order) => `begin; set local statement_timeout='5s'; ${actor(user)} select public.allocate_billet_to_order('${b}','${order}'); commit;`;

async function waitFor(condition, description, ms = 8000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(description);
}

function seed(pg) {
  assert.equal(pg.sql(`select count(*) from companies where id='${company}'`), "0", "Use a fresh replay; these are isolated synthetic fixtures");
  const users = [[owner, "owner", company], [planner, "production_manager", company], [sales, "sales", company], [foreignOwner, "owner", foreignCompany], [quality, "quality", company]];
  // In-house billet codes carry their heat identity: furnace, cast date, heat sequence and billet number.
  const billetRow = (bid, n, dia, alloy, batch = heat) => `('${bid}','${company}','${batch}',concat('P19-',to_char(current_date,'YYYYMMDD'),'-${batch === heat ? 1 : 2}-${n}'),${n},${dia},${(dia * 25.4).toFixed(1)},5800,'${alloy}','T6',200,'cast','in_house')`;
  const heatRow = (hid, n, status) => `('${hid}','${company}','P19-NATIVE-HEAT-${n}','P19','P19',${n},current_date,'${status}','6063','T6',5800,7,177.8,5,2700,80,0,100,200,1000,1250,0,1250,1250,'P19-H${n}')`;
  pg.sql(`begin; set local session_replication_role=replica;
    insert into companies(id,name) values('${company}','P19 native synthetic factory'),('${foreignCompany}','P19 isolation fixture');
    ${users.map(([u, role, c]) => `insert into auth.users(id,email) values('${u}','${u}@p19.invalid');
      insert into app_users(id,company_id,full_name,email,role,is_active) values('${u}','${c}','Synthetic ${role}','${u}@p19.invalid','${role}',true);`).join("\n")}
    insert into customers(id,company_id,customer_name) values('${customer}','${company}','SYNTHETIC P19 customer');
    insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper)
      values('${profile}','${company}','P19-NATIVE','SYNTHETIC P19 profile',1,'6063','T6');
    insert into orders(id,company_id,customer_id,order_number,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg,production_profile_id,production_quantity_kg,billet_diameter_required_inch)
      values('${orderA}','${company}','${customer}','P19-A',current_date,'order_confirmed',800,800,'${profile}',800,7),
            ('${orderB}','${company}','${customer}','P19-B',current_date,'order_confirmed',800,800,'${profile}',800,7);
    insert into foundry_batches(id,company_id,batch_number,furnace_number,furnace_name,batch_sequence,production_date,status,alloy,temper,
      billet_length_mm,billet_diameter_inch,billet_diameter_mm,billet_count,alloy_density_kg_m3,furnace_efficiency_percent,scrap_percentage,external_aluminium_percentage,
      billet_weight_density_kg,total_billet_weight_density_kg,required_furnace_charge_kg,scrap_aluminium_kg,external_aluminium_kg,ingot_kg,heat_number)
      values ${heatRow(heat, 1, "ready")}, ${heatRow(failedHeat, 2, "ready")};
    -- A released heat: approved specification and passing chemistry approved by someone other than the tester. The second heat failed.
    insert into alloy_specifications(id,company_id,alloy,revision,source_reference,limits,status,created_by,approved_by,approved_at)
      values('${spec}','${company}','6063',1,'SYNTHETIC P19 standard; never for manufacturing','{"Si":{"min":0,"max":1}}','approved','${quality}','${owner}',now());
    insert into foundry_chemistry_tests(company_id,foundry_batch_id,sample_stage,composition,result,tested_by,tested_at,approved_by,approved_at,specification_id)
      values('${company}','${heat}','cast','{"Si":0.5}','pass','${quality}',now(),'${owner}',now(),'${spec}'),
            ('${company}','${failedHeat}','cast','{"Si":1.4}','fail','${quality}',now(),'${owner}',now(),'${spec}');
    insert into foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,source_type)
      values ${[billetRow(billet.race, 1, 7, "6063"), billetRow(billet.diameter, 2, 8, "6063"), billetRow(billet.alloy, 3, 7, "6061"),
        billetRow(billet.killed, 4, 7, "6063"), billetRow(billet.duplicate, 5, 7, "6063"), billetRow(billet.failed, 6, 7, "6063", failedHeat), billetRow(billet.spare, 7, 7, "6063")].join(",")};
    commit;
    select public.rebuild_order_billet_requirements('${orderA}'); select public.rebuild_order_billet_requirements('${orderB}');`);
  // 800 kg at 75 % recovery is 1,067 kg of input; one 7-inch, 5.8 m billet weighs about 390 kg: three billets each.
  assert.equal(pg.sql(`select string_agg(billets_required::text, ',' order by order_id) from order_billet_requirements where order_id in ('${orderA}','${orderB}')`), "3,3");
}

const state = (pg, b) => pg.sql(`select status||'|'||coalesce(order_id::text,'-') from foundry_billets where id='${b}'`);
const allocatedTo = (pg, order) => pg.sql(`select coalesce(sum(billets_allocated),0) from order_billet_requirements where order_id='${order}'`);
const physicallyAllocated = (pg, order) => pg.sql(`select count(*) from foundry_billets where order_id='${order}' and status='allocated'`);
const outcome = (session) => session.completed.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error: error.message }));

export async function verifyPhase19Postgres(pg = localFsPostgres()) {
  const version = Number(pg.sql("select current_setting('server_version_num')"));
  assert.ok(version >= 170000, "PostgreSQL 17 or later is required");
  seed(pg);
  const results = {};

  // 45 and 44: a sales user and another company's owner are refused, and nothing changes.
  assert.throws(() => pg.sql(allocate(sales, billet.race, orderA)), /permission to allocate/i);
  assert.throws(() => pg.sql(allocate(foreignOwner, billet.race, orderA)), /Billet not found/i);
  assert.equal(pg.sql(`begin; ${actor(foreignOwner)} select count(*) from foundry_billets where company_id='${company}'; commit;`), "0", "another company sees none of these billets");
  assert.equal(state(pg, billet.race), "cast|-");
  results.unauthorized_refused = true;

  // 14 and 15: a billet that does not match the requirement is refused and stays free for another order.
  assert.throws(() => pg.sql(allocate(planner, billet.diameter, orderA)), /No open compatible requirement/i);
  assert.throws(() => pg.sql(allocate(planner, billet.alloy, orderA)), /No open compatible requirement/i);
  assert.equal(state(pg, billet.diameter), "cast|-"); assert.equal(state(pg, billet.alloy), "cast|-");
  results.wrong_diameter_and_alloy_refused = true;

  // 10: a billet from a heat whose chemistry failed is held: it cannot be allocated, and stays out of production.
  assert.throws(() => pg.sql(allocate(planner, billet.failed, orderA)), /Billet is held: a released heat/i);
  assert.equal(state(pg, billet.failed), "cast|-");
  results.failed_chemistry_held = true;

  // 13: one session holds the allocation of the billet to order A open; a second session allocating the same billet to
  // order B in its own backend is refused while the first is in flight, and after it commits the billet is A's alone.
  const first = pg.session();
  const firstResult = outcome(first);
  try {
    first.child.stdin.write(`begin; ${actor(planner)} select public.allocate_billet_to_order('${billet.race}','${orderA}');\n\\echo P19_FIRST_HOLDS\n`);
    await waitFor(() => first.output().includes("P19_FIRST_HOLDS") || first.child.exitCode !== null, "The first allocation did not reach its barrier");
    assert.ok(first.output().includes("P19_FIRST_HOLDS"), "the first allocation is in flight");
    assert.throws(() => pg.sql(allocate(planner, billet.race, orderB)), /could not obtain lock|allocated while this request was waiting|Only unallocated cast billets/i);
    first.child.stdin.end("commit;\n");
    assert.equal((await firstResult).ok, true);
  } finally {
    if (!first.child.stdin.writableEnded) first.child.stdin.end("rollback;\n");
    await firstResult;
  }
  assert.equal(state(pg, billet.race), `allocated|${orderA}`);
  assert.throws(() => pg.sql(allocate(planner, billet.race, orderB)), /Only unallocated cast billets/i, "a retry after the race is refused, not applied twice");
  // Two sessions started together: exactly one allocation lands.
  pg.sql(`begin; set local session_replication_role=replica; update foundry_billets set status='cast',order_id=null,allocation_requirement_id=null,allocated_at=null,allocated_by=null where id='${billet.race}'; commit;
    select public.refresh_order_billet_allocations('${orderA}');`);
  const racers = [orderA, orderB].map((order) => { const s = pg.session(); s.child.stdin.end(allocate(planner, billet.race, order)); return outcome(s); });
  const raced = await Promise.all(racers);
  assert.equal(raced.filter((r) => r.ok).length, 1, `exactly one of two simultaneous allocations wins: ${JSON.stringify(raced.map((r) => r.ok ? "ok" : r.error.split("\n")[0]))}`);
  const winner = raced[0].ok ? orderA : orderB, loser = winner === orderA ? orderB : orderA;
  assert.equal(state(pg, billet.race), `allocated|${winner}`);
  assert.equal(allocatedTo(pg, winner), physicallyAllocated(pg, winner), "requirement count equals billets physically allocated");
  assert.equal(allocatedTo(pg, loser), physicallyAllocated(pg, loser));
  results.concurrent_allocation_single_winner = true;

  // 43: a session that allocates and then loses its connection before commit leaves no allocation and no lock behind.
  const doomed = pg.session();
  const doomedResult = outcome(doomed);
  doomed.child.stdin.write(`begin; ${actor(planner)} select public.allocate_billet_to_order('${billet.killed}','${loser}');\n\\echo P19_DOOMED_HOLDS\nselect pg_backend_pid();\n`);
  await waitFor(() => /P19_DOOMED_HOLDS\s+\d+/.test(doomed.output()) || doomed.child.exitCode !== null, "The interrupted allocation did not reach its barrier");
  const pid = doomed.output().match(/P19_DOOMED_HOLDS\s+(\d+)/)?.[1];
  assert.ok(pid, "the interrupted session reported its backend");
  doomed.child.kill();
  await doomedResult;
  // The server notices the lost client and rolls back; ensure it, as a dropped TCP connection would.
  pg.sql(`select pg_terminate_backend(${pid}) from pg_stat_activity where pid=${pid};`);
  await waitFor(() => pg.sql(`select count(*) from pg_stat_activity where pid=${pid}`) === "0", "The interrupted backend did not end");
  assert.equal(state(pg, billet.killed), "cast|-", "nothing from the interrupted session was kept");
  assert.equal(pg.sql(`select count(*) from pg_locks l join pg_class c on c.oid=l.relation where c.relname='foundry_billets' and l.pid=${pid}`), "0");
  assert.match(pg.sql(allocate(planner, billet.killed, loser)), /^[0-9a-f-]{36}$/, "the retry after reconnecting succeeds");
  assert.equal(state(pg, billet.killed), `allocated|${loser}`);
  results.interrupted_posting_rolled_back_and_retried = true;

  // 42: the same allocation submitted twice, one after the other, allocates once and refuses the duplicate.
  pg.sql(`select public.rebuild_order_billet_requirements('${winner}');`);
  const before = physicallyAllocated(pg, winner);
  const once = pg.sql(allocate(planner, billet.duplicate, winner));
  assert.match(once, /^[0-9a-f-]{36}$/);
  assert.throws(() => pg.sql(allocate(planner, billet.duplicate, winner)), /Only unallocated cast billets/i);
  assert.equal(Number(physicallyAllocated(pg, winner)), Number(before) + 1);
  results.duplicate_submission_allocated_once = true;

  // 11: a retest of the released heat fails after its billets went to orders. The failure opens one heat recall with a
  // task, the heat's remaining free billet can no longer be allocated, and billets already allocated stay traceable.
  const recallsBefore = Number(pg.sql(`select count(*) from quality_recalls where company_id='${company}' and source_kind='heat' and source_id='${heat}'`));
  pg.sql(`begin; set local request.jwt.claim.sub='${quality}';
    insert into foundry_chemistry_tests(company_id,foundry_batch_id,sample_stage,composition,result,tested_by,tested_at,approved_by,approved_at,specification_id)
      values('${company}','${heat}','retest','{"Si":1.6}','fail','${quality}',now()+interval '1 second','${owner}',now()+interval '1 second','${spec}'); commit;`);
  assert.equal(Number(pg.sql(`select count(*) from quality_recalls where company_id='${company}' and source_kind='heat' and source_id='${heat}'`)), recallsBefore + 1, "one heat recall opened");
  assert.equal(pg.sql(`select private.fs_batch_chemistry_releasable('${heat}','${company}')`), "f");
  assert.throws(() => pg.sql(allocate(planner, billet.spare, loser)), /Billet is held: a released heat/i);
  assert.equal(state(pg, billet.spare), "cast|-");
  assert.equal(pg.sql(`select count(*) from foundry_billets where foundry_batch_id='${heat}' and status='allocated'`), "3", "allocated billets stay on their orders for the recall to trace");
  results.failed_chemistry_after_issue_recalled = true;

  // Invariant over every order: requirement counts equal the billets physically allocated to it; nobody over-allocated.
  assert.equal(pg.sql(`select count(*) from order_billet_requirements r where r.company_id='${company}'
    and r.billets_allocated <> (select count(*) from foundry_billets b where b.allocation_requirement_id=r.id and b.status in ('allocated','issued','consumed'))`), "0");
  assert.equal(pg.sql(`select count(*) from foundry_billets where company_id='${company}' and status='allocated' and (order_id is null or allocation_requirement_id is null)`), "0");
  // The cross-domain invariant sweep over the whole database after every native scenario.
  const broken = pg.sql(readFileSync(new URL("../sql/phase19-invariants.sql", import.meta.url), "utf8")).split(/\r?\n/).filter((line) => !line.endsWith("|0"));
  assert.deepEqual(broken, [], "every invariant holds after the native scenarios");
  results.invariants_hold = true;
  console.log(JSON.stringify({ phase: 19, postgres_version: version, ...results }));
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verifyPhase19Postgres();
