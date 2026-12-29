import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { localFsPostgres } from "./lib/fs-postgres-client.mjs";

// Month close against posting, on native PostgreSQL. Independent psql sessions (separate backends, real row locks) prove
// what a single-connection test cannot: nothing is recorded in a month after its close, or after an approved reopen
// window has been closed again or has expired. Synthetic, self-contained fixtures under their own ids.
const id = n => `f5550000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1), owner = id(10), accounts = id(11), accounts2 = id(12), production = id(13);
const customer = id(20), profile = id(21), die = id(22), order = id(23), cases = 5;
const dispatch = k => id(100 + k), packed = k => id(200 + k), line = k => id(300 + k), job = k => id(400 + k);
const text = value => `'${(typeof value === "object" ? JSON.stringify(value) : value).replaceAll("'", "''")}'`;
const as = user => `set local request.jwt.claim.sub='${user}'; set local request.jwt.claim.role='authenticated'; set local role authenticated;`;
const request = (user, sql) => `begin; set local statement_timeout='20s'; ${as(user)} ${sql}`;
const period = (command, payload) => `select public.ap_period('${command}',${text(payload)});`;

async function waitFor(condition, description, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw Error(description);
}

function seed(pg) {
  assert.equal(pg.sql(`select count(*) from companies where id='${company}'`), "0", "Use a fresh replay; these are isolated synthetic fixtures");
  const rows = Array.from({ length: cases }, (_, k) => k);
  pg.sql(`begin; set local session_replication_role=replica;
    insert into companies(id,name,gst_state_code) values('${company}','SYNTHETIC month close factory','07');
    ${[[owner, "owner"], [accounts, "accounts"], [accounts2, "accounts"], [production, "production"]].map(([user, role]) => `
      insert into auth.users(id,email) values('${user}','${user}@period.invalid');
      insert into app_users(id,company_id,full_name,email,role,is_active) values('${user}','${company}','Synthetic ${role}','${user}@period.invalid','${role}',true);`).join("")}
    set local session_replication_role=origin; set local request.jwt.claim.sub='${owner}';
    insert into customers(id,company_id,customer_name,customer_type) values('${customer}','${company}','SYNTHETIC period customer','fabricator');
    insert into aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,drawing_approval_status)
      values('${profile}','${company}','PERIOD-NATIVE','SYNTHETIC period profile',0.8,'6063','T6','approved');
    insert into orders(id,company_id,order_number,customer_id,order_date,expected_dispatch_date,priority)
      values('${order}','${company}','PERIOD-A','${customer}',current_date,current_date+5,'normal');
    set local session_replication_role=replica;
    insert into dies(id,company_id,die_number,profile_id,die_status) values('${die}','${company}','PERIOD-DIE','${profile}','active');
    ${rows.map(k => `
      insert into order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg,manufacturing_weight_kg,section_weight_kg_per_m,net_rate,gst_percent,hsn_code,technical_spec_snapshot)
        values('${line(k)}','${company}','${order}','${profile}','${die}','SYNTHETIC packed profile',10,1,10,10,0.8,100,18,'760421','{}');
      insert into production_jobs(id,company_id,order_id,profile_id,source_line_id,status,planned_date,planned_quantity_kg,extrusion_efficiency_percent,job_number)
        values('${job(k)}','${company}','${order}','${profile}','${line(k)}','planned',current_date,10,80,'PERIOD-J-${k}');
      insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles)
        values('${dispatch(k)}','${company}','${order}','PERIOD-D-${k}',current_date,'pending',10,1);`).join("")}
    set local session_replication_role=origin;
    ${rows.map(k => `
      insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,net_rate,gst_percent,source_line_id,order_item_id,source_kind,source_record_id,operator_verified_by,operator_verified_at)
        values('${packed(k)}','${company}','${dispatch(k)}','${profile}','PERIOD-B-${k}',10,10,0,10,100,18,'${job(k)}','${line(k)}','production','${order}','${production}',now());`).join("")}
    commit;
    ${request(owner, `select public.ap_accounts('nominate_close_head',${text({ actor_id: accounts })});`)} commit;`);
}

export async function verifyCorePilotPeriodPostgres(pg = localFsPostgres()) {
  seed(pg);
  const month = pg.sql("select to_char(date_trunc('month',private.ist_today())-interval '1 month','YYYY-MM')"), day = `${month}-20`;
  const invoice = k => `select public.save_invoice_atomic(null,${text({ order_id: order, dispatch_id: dispatch(k), invoice_date: day, status: "generated", place_of_supply_state_code: "07" })},
    ${text([{ source_record_id: dispatch(k), source_line_id: packed(k), line_kind: "goods", item_description: "SYNTHETIC packed profile", quantity: 10, unit_rate: 100, line_total: 1000, gst_percent: 18, hsn_code: "760421" }])},true);`;
  const close = period("close_month", { month, reason: "SYNTHETIC month reviewed and closed" });
  const posted = k => Number(pg.sql(`select count(*) from invoices where dispatch_id='${dispatch(k)}'`));
  const exceptions = () => Number(pg.sql(`select count(*) from period_exception_postings where company_id='${company}'`));
  const reopen = () => {
    const request_id = JSON.parse(pg.sql(`${request(accounts, period("request_reopen", { month, reason: "SYNTHETIC late evidence" }))} commit;`).split("\n").find(row => row.startsWith("{"))).id;
    pg.sql(`${request(owner, period("approve_reopen", { id: request_id, note: "SYNTHETIC approval" }))} commit;`);
    return request_id;
  };
  let sequence = 0;
  // The first request finishes its work but has not committed when the second arrives. The second must wait for it.
  async function race(firstUser, firstSql, secondUser, secondSql, beforeCommit = () => {}) {
    const run = ++sequence, first = pg.session(), second = pg.session();
    const outcome = second.completed.then(() => null, error => error);
    try {
      first.child.stdin.write(`set application_name='period-first-${run}';\n${request(firstUser, firstSql)}\n\\echo first ready\n`);
      await waitFor(() => first.output().includes("first ready"), "The first request did not finish its work");
      second.child.stdin.end(`set application_name='period-second-${run}';\n${request(secondUser, secondSql)} commit;\n`);
      await waitFor(() => pg.sql(`select count(*) from pg_stat_activity w join pg_stat_activity h on h.pid=any(pg_blocking_pids(w.pid))
        where w.application_name='period-second-${run}' and h.application_name='period-first-${run}' and w.pid<>h.pid`) === "1", "The second request did not wait for the first");
      await beforeCommit();
      first.child.stdin.end("commit;\n");
      await first.completed;
      return await outcome;
    } finally { first.child.kill(); second.child.kill(); }
  }
  const refused = error => assert.match(String(error?.message), /Books are closed through .* without an approved reopen/);

  // The ordinary command works while the month is open, so every refusal below is the period control.
  const control = pg.sql(`${request(accounts, invoice(0))} reset role; select 'total '||grand_total from invoices where dispatch_id='${dispatch(0)}'; rollback;`);
  assert.match(control, /total 1180\.00/);

  refused(await race(accounts, close, accounts2, invoice(0)));
  assert.equal(posted(0), 0, "nothing is recorded in the month that has just closed");

  let window = reopen();
  assert.equal(await race(accounts, invoice(1), owner, period("reclose", { id: window })), null, "closing again waits for the correction in progress");
  assert.deepEqual([posted(1), exceptions()], [1, 1], "the approved correction is recorded once with its exception record");

  window = reopen();
  refused(await race(owner, period("reclose", { id: window }), accounts, invoice(2)));
  assert.deepEqual([posted(2), exceptions()], [0, 1], "a correction cannot follow the window's closure");

  window = reopen();
  pg.sql(`update period_reopen_requests set window_ends_at=clock_timestamp()+interval '4 seconds' where id='${window}'`);
  refused(await race(owner, `reset role; select 1 from companies where id='${company}' for update;`, accounts, invoice(3),
    () => waitFor(() => pg.sql(`select clock_timestamp()>window_ends_at from period_reopen_requests where id='${window}'`) === "t", "The window did not expire")));
  assert.deepEqual([posted(3), exceptions()], [0, 1], "waiting does not extend an approved window");

  assert.equal(pg.sql(`select count(*) from pg_trigger t join pg_proc p on p.oid=t.tgfoid where p.oid='private.enforce_accounting_period_lock()'::regprocedure and t.tgenabled='O' and t.tgtype=31`), "8",
    "all eight dated finance tables use the serialized control");
  console.log("Core pilot period control: close, reclose and expiry races passed on separate PostgreSQL backends.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await verifyCorePilotPeriodPostgres();
