// Access rules and workflow locks run against the real schema, one role at a time. Replaces tests that only looked for
// policy names and error messages in migration files.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCashFixture, cIds as i, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";
import { reportFieldMap, reportQueryFields, reportSourceDateFieldMap, reportSourceTableMap } from "../lib/reports/report-builder.ts";
import { rpcCalls } from "../scripts/lib/rpc-calls.mjs";

const SERVER_KEY = /createAdminClient|service_role|admin\.rpc\(|: SupabaseClient/;
let f;
const dealers = { a: nid(97001), b: nid(97002) }, dealerUser = nid(97003), portal = { a: nid(97004), b: nid(97005) };
test.before(async () => { f = await createCashFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });
const refused = (work, code, words) => assert.rejects(work, error => { if (code) assert.equal(error.code, code, error.message); if (words) assert.match(error.message, words); return true; });
const count = async (table, user) => Number((await f.asUser(`select count(*) n from ${table} where company_id=$1`, [i.company], user))[0].n);
/** Zero rows changed or a refusal are both safe; a changed row is not. */
const unchanged = async (sql, params, user) => { try { assert.equal((await f.asUser(`${sql} returning 1`, params, user)).length, 0, sql); } catch (error) { if (error.code === "ERR_ASSERTION") throw error; assert.ok(["42501", "23514", "P0001"].includes(error.code), error.message); } };
async function makeDealers() {
  const [role] = await f.seed("insert into roles(company_id,role_key,name,is_system,is_active) values($1,'dealer_admin','Dealer admin',true,true) on conflict do nothing returning id", [i.company]);
  const id = role?.id ?? (await f.one("select id from roles where company_id=$1 and role_key='dealer_admin'", [i.company])).id;
  await f.seed("insert into permissions(key,label,category) values('receive_dealer_inventory','Receive','dealer') on conflict do nothing").catch(() => null);
  await f.seed("insert into role_permissions(role_id,permission_key) values($1,'receive_dealer_inventory') on conflict do nothing", [id]);
  await f.seed("insert into dealers(id,company_id,dealer_code,dealer_name) values($1,$3,'DL-A','Sample dealer A'),($2,$3,'DL-B','Sample dealer B')", [dealers.a, dealers.b, i.company]);
  await f.seed("insert into auth.users(id,email) values($1,'dealer@rules.invalid')", [dealerUser]);
  await f.seed("insert into app_users(id,company_id,full_name,email,role,is_active,dealer_id) values($1,$2,'Dealer person','dealer@rules.invalid','dealer_admin',true,$3)", [dealerUser, i.company, dealers.a]);
}

const everyone = () => Object.entries({ owner: i.owner, sales: i.sales, accounts: i.accounts, inventory: i.inventory, factory: i.factory }).filter(([, id]) => id);
const tables = {
  login_events: { cols: "user_id,event_type", values: [i.owner, "login_success"], read: ["owner"], locked: true },
  sensitive_action_logs: { cols: "user_id,action_type", values: [i.owner, "delete_quote"], read: ["owner"], locked: true },
  automation_runs: { cols: "status", values: ["completed"], read: ["owner"], locked: true },
  entity_revisions: { cols: "entity_type,entity_id,revision_number,prior_state,actor_id", values: ["die", nid(1), 1, {}, i.owner], locked: true },
  integrations: { cols: "integration_type,provider_name", values: ["tally", "Sample"], read: ["owner"] },
  sync_logs: { cols: "sync_type", values: ["ledger"], read: ["owner"] },
  data_retention_settings: { cols: "soft_delete_retention_days", values: [30], read: ["owner"] },
  profitability_alerts: { cols: "alert_type,entity_type,entity_name,description", values: ["negative_margin", "order", "O-1", "Sample"], read: ["owner", "accounts"] },
  energy_sources: { cols: "source_name,energy_type", values: ["Main meter", "electricity"], read: ["owner"] },
  compliance_standards: { cols: "standard_code,standard_name", values: ["IS 733", "Sample"], read: ["owner"] },
  leads: { cols: "lead_name", values: ["Sample lead"], read: ["owner", "sales"] },
};
test("each sensitive table is read only by the roles that need it, and records of what happened cannot be edited", async () => {
  for (const [table, rule] of Object.entries(tables)) {
    await f.seed(`delete from ${table} where company_id=$1`, [i.company]);
    const [{ id }] = await f.seed(`insert into ${table}(company_id,${rule.cols}) values($1,${rule.values.map((_, n) => `$${n + 2}`)}) returning id`, [i.company, ...rule.values]);
    if (rule.read) for (const [role, user] of everyone()) assert.equal(await count(table, user), rule.read.includes(role) ? 1 : 0, `${table} read by ${role}`);
    assert.equal(await count(table, i.foreign), 0, `${table} read from another company`);
    if (rule.locked) { await unchanged(`update ${table} set company_id=company_id where id=$1`, [id], i.owner); await unchanged(`delete from ${table} where id=$1`, [id], i.owner); }
    else for (const [role, user] of everyone()) if (!rule.read.includes(role)) await unchanged(`update ${table} set company_id=company_id where id=$1`, [id], user);
    assert.equal((await f.one(`select count(*)::int n from ${table} where id=$1`, [id])).n, 1);
  }
});
test("nobody can write a sign-in or sensitive action in someone else's name", async () => {
  await refused(f.asUser("insert into login_events(company_id,user_id,event_type) values($1,$2,'login_success')", [i.company, i.owner], i.sales), "42501");
  await refused(f.asUser("insert into sensitive_action_logs(company_id,user_id,action_type) values($1,$2,'delete_quote')", [i.company, i.owner], i.sales), "42501");
  await refused(f.asUser("select public.record_current_login_event('login_success')", [], i.sales), "22023");
  for (const call of ["record_staff_login_failure('a','b','c')", "onboard_company_atomic('{}'::jsonb,'{}'::jsonb)"]) await refused(f.asUser(`select public.${call}`, [], i.owner), "42501");
});
test("a sign-out is kept in the person's own history", async () => {
  await f.asUser("select public.record_current_login_event('logout')", [], i.sales);
  assert.deepEqual((await f.raw("select user_id::text u, company_id::text c from login_events where event_type='logout'")).rows, [{ u: i.sales, c: i.company }]);
});
test("a person cannot change their own access", async () => {
  for (const [column, value] of [["role", "owner"], ["is_active", false], ["dealer_id", nid(5)], ["company_id", nid(6)], ["username", "someone-else"]]) await unchanged(`update app_users set ${column}=$1 where id=$2`, [value, i.sales], i.sales);
  assert.deepEqual(await f.one("select role,is_active,dealer_id,company_id::text company from app_users where id=$1", [i.sales]), { role: "sales", is_active: true, dealer_id: null, company: i.company });
});

test("a notice to everyone is read person by person, and a notice to one role or person stays with them", async () => {
  await f.seed("delete from notifications where company_id=$1", [i.company]);
  const notice = async (n, columns = {}) => { await f.seed("insert into notifications(id,company_id,title,recipient_role,recipient_user_id) values($1,$2,'Sample notice',$3,$4)", [nid(n), i.company, columns.role ?? null, columns.user ?? null]); return nid(n); };
  const unread = async user => Number((await f.asUser("select public.get_unread_notification_count() n", [], user))[0].n), read = (id, user) => f.asUser("select public.mark_notification_read($1)", [id], user);
  const all = await notice(97101); const before = [await unread(i.sales), await unread(i.accounts)]; assert.deepEqual(before, [1, 1]);
  await read(all, i.sales); await read(all, i.sales); assert.deepEqual([await unread(i.sales), await unread(i.accounts)], [0, 1], "one person reading it does not clear it for the rest");
  const role = await notice(97102, { role: "accounts" }), own = await notice(97103, { user: i.sales });
  assert.deepEqual([await unread(i.sales), await unread(i.accounts)], [1, 2]); await refused(read(role, i.sales)); await refused(read(own, i.accounts)); await refused(read(all, i.foreign));
  assert.equal(await count("notifications", i.foreign), 0);
});

test("profile routing is replaced as a whole by an owner, and never edited directly", async () => {
  const routing = (steps, user = i.owner, profile = i.profile2) => f.asUser("select public.replace_profile_routing_atomic($1,$2)", [profile, JSON.stringify(steps)], user);
  const stages = async () => (await f.raw("select stage_name from profile_routing_steps where profile_id=$1 order by step_order", [i.profile2])).rows.map(row => row.stage_name);
  await routing([{ stage_name: "Press", is_required: true }, { stage_name: "Ageing", is_required: true }]); await routing([{ stage_name: "Saw", is_required: true }]); assert.deepEqual(await stages(), ["Saw"]);
  await refused(routing([{ stage_name: "Press" }, { stage_name: " " }])); assert.deepEqual(await stages(), ["Saw"], "a bad list changes nothing");
  await refused(routing([{ stage_name: "Press" }], i.sales), "42501"); await refused(routing([{ stage_name: "Press" }], i.foreign));
  await unchanged("delete from profile_routing_steps where profile_id=$1", [i.profile2], i.owner);
});

test("small loads wait until they are combined to the furnace minimum, or a manager gives a reason", async () => {
  const load = async (n, kg, signature = "6063-T5-7") => { await f.seed("insert into orders(id,company_id,customer_id,order_number,order_date,current_stage,order_value) values($1,$2,$3,$4,current_date,'order_confirmed',1000)", [nid(n + 50), i.company, i.customer2, `O-${n}`]); await f.seed("insert into factory_load_consolidations(id,company_id,order_id,manufacturing_weight_kg,minimum_weight_kg,compatibility_signature,compatibility_label,status) values($1,$2,$3,$4,700,$5,'Sample','pending')", [nid(n), i.company, nid(n + 50), kg, signature]); return nid(n); };
  const a = await load(97201, 300), b = await load(97202, 450), c = await load(97203, 500, "6061-T6-7");
  const release = (ids, override = false, reason = null, user = i.factory) => f.asUser("select public.release_factory_loads_atomic($1,'GROUP-1',$2,$3) n", [ids, override, reason], user);
  await refused(release([a]), null, /at least 700/); await refused(release([a, c]), null, /incompatible/); await refused(release([a, b], false, null, i.sales), "42501"); await refused(release([a], true, "short"), null, /reason/);
  assert.equal((await release([a, b]))[0].n, 2); await refused(release([a, b]), null, /pending/); assert.equal((await release([c], true, "Customer is waiting on site"))[0].n, 1);
  assert.deepEqual((await f.raw("select status from factory_load_consolidations where id=any($1) order by manufacturing_weight_kg", [[a, b, c]])).rows.map(row => row.status), ["consolidated", "consolidated", "overridden"]);
});

test("a dealer order follows the agreed steps and keeps a history", async () => {
  await makeDealers();
  const items = JSON.stringify([{ item_type: "profile", item_description: "Track", quantity: 5, unit: "pieces" }]);
  const create = (dealer, lines = items, user = dealerUser) => f.asUser("select public.create_dealer_order_atomic($1,'normal',null,null,null,$2) r", [dealer, lines], user);
  await refused(create(dealers.b), "42501"); await refused(create(dealers.a, "[]"), "23514"); await refused(create(dealers.a, items, i.accounts), "42501");
  await create(dealers.a); const { id } = await f.one("select id from dealer_orders where dealer_id=$1", [dealers.a]);
  const step = (status, user = i.owner) => f.asUser("select public.transition_dealer_order_atomic($1,$2,null,false,null)", [id, status], user);
  await refused(step("accepted_by_factory", dealerUser), "42501"); await refused(step("dispatched"), "23514", /Illegal/); await step("accepted_by_factory"); await refused(step("in_production"), "23514"); await step("material_reserved");
  await unchanged("update dealer_orders set status='closed' where id=$1", [id], dealerUser);
  const history = (await f.raw("select new_status from dealer_order_status_history where dealer_order_id=$1", [id])).rows.map(row => row.new_status); for (const status of ["accepted_by_factory", "material_reserved"]) assert.equal(history.filter(item => item === status).length, 1);
});
test("a dealer receipt counts every line once", async () => {
  await makeDealers();
  const shipment = nid(97301), lines = [97302, 97303].map(n => ({ id: nid(n), item: nid(n + 10) }));
  await f.seed("insert into shipments(id,company_id,dealer_id,shipment_number,status) values($1,$2,$3,'SH-1','in_transit')", [shipment, i.company, dealers.a]);
  for (const line of lines) { await f.seed("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit) values($1,$2,$3,'Sample','hardware','pieces')", [line.item, i.company, `R-${line.item.slice(-3)}`]); await f.seed("insert into shipment_items(id,company_id,shipment_id,inventory_item_id,item_description,expected_quantity,unit) values($1,$2,$3,$4,'Sample',10,'pieces')", [line.id, i.company, shipment, line.item]); }
  const counted = lines.map(line => ({ shipment_item_id: line.id, expected_quantity: 10, reported_received_quantity: 10, inventory_item_id: line.item, unit: "pieces" }));
  const receive = (rows, user = dealerUser, dealer = dealers.a) => f.asUser("select public.submit_dealer_receipt_atomic($1,$2,null,null,$3,null,null,null) r", [shipment, dealer, JSON.stringify(rows)], user);
  const receipts = async () => (await f.one("select count(*)::int n from dealer_receipts where shipment_id=$1", [shipment])).n;
  await refused(receive(counted.slice(0, 1))); await refused(receive(counted, i.owner)); await refused(receive(counted, dealerUser, dealers.b)); assert.equal(await receipts(), 0);
  await receive(counted); assert.equal((await receive(counted))[0].r.idempotent, true, "sending it twice records it once"); assert.equal(await receipts(), 1);
  await refused(receive([{ ...counted[0], reported_received_quantity: 9 }, counted[1]]), null, /differs/);
});

test("a customer portal login sees only its own customer's quotation requests and cannot write them directly", async () => {
  await f.seed("insert into auth.users(id,email) values($1,'pa@rules.invalid'),($2,'pb@rules.invalid')", [portal.a, portal.b]);
  await f.seed("insert into portal_users(id,company_id,customer_id,email,full_name,is_active) values($1,$3,$4,'pa@rules.invalid','Portal A',true),($2,$3,$5,'pb@rules.invalid','Portal B',true)", [portal.a, portal.b, i.company, i.customer2, i.customer3]);
  await f.seed("insert into quote_requests(id,company_id,customer_id,portal_user_id,request_number,request_type) values($1,$2,$3,$4,'RQ-1','new_quote')", [nid(97401), i.company, i.customer2, portal.a]);
  for (const [user, rows] of [[portal.a, 1], [portal.b, 0], [i.sales, 1], [i.accounts, 0], [i.foreign, 0]]) assert.equal(await count("quote_requests", user), rows);
  await unchanged("update quote_requests set status='closed' where id=$1", [nid(97401)], portal.a); await unchanged("insert into quote_requests(company_id,customer_id,request_number,request_type) values($1,$2,'RQ-2','new_quote')", [i.company, i.customer3], portal.a);
});
test("a finished inspection cannot be rewritten or removed", async () => {
  const inspection = nid(97501), job = nid(97504);
  await f.seed("insert into production_jobs(id,company_id,order_id,profile_id,die_id,status,planned_date,planned_quantity_kg,job_number) values($1,$2,$3,$4,$5,'planned',current_date,500,'JOB-RULE')", [job, i.company, nid(97505), i.profile2, i.die]);
  await f.seed("insert into quality_inspections(id,company_id,production_job_id,profile_id,inspection_date,quantity_checked_kg,status) values($1,$2,$3,$4,current_date,100,'rejected')", [inspection, i.company, job, i.profile2]);
  await refusedInside("update quality_inspections set status='approved' where id=$1", [inspection], /immutable/); await refusedInside("delete from quality_inspections where id=$1", [inspection], /immutable/);
});
test("a vehicle that has left keeps its packing list, and returned goods cannot be invoiced", async () => {
  const [order, dispatch, bundle] = [nid(97601), nid(97602), nid(97603)];
  await f.seed("insert into orders(id,company_id,customer_id,order_number,order_date,current_stage,order_value) values($1,$2,$3,'O-RULE',current_date,'dispatched',1000)", [order, i.company, i.customer2]);
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status) values($1,$2,$3,'DC-RULE',current_date,'returned')", [dispatch, i.company, order]);
  await f.seed("insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,cut_length) values($1,$2,$3,$4,'B-RULE',10,50,0,60,6)", [bundle, i.company, dispatch, i.profile2]);
  await refusedInside("update packing_list_items set gross_weight_kg=10 where id=$1", [bundle], /immutable|unavailable/); await refusedInside("delete from packing_list_items where id=$1", [bundle], /immutable/);
  await refusedInside("insert into invoices(company_id,customer_id,order_id,dispatch_id,invoice_number,invoice_date,status) values($1,$2,$3,$4,'INV-RULE',current_date,'draft')", [i.company, i.customer2, order, dispatch], /returned|dispatch/i);
});
async function refusedInside(sql, params, words) {
  await f.db.exec("savepoint rule"); await refused(f.db.query(sql, params), null, words); await f.db.exec("rollback to savepoint rule");
}
test("a production job cannot skip steps or be moved by a direct edit", async () => {
  const job = nid(97701);
  await f.seed("insert into production_jobs(id,company_id,order_id,profile_id,die_id,status,planned_date,planned_quantity_kg,job_number) values($1,$2,$3,$4,$5,'planned',current_date,500,'JOB-STEP')", [job, i.company, nid(97702), i.profile2, i.die]);
  const move = (status, user = i.owner) => f.asUser("select public.transition_production_job_atomic($1,$2,null)", [job, status], user);
  await refused(move("in_progress")); await refused(move("completed")); await refused(move("in_progress", i.accounts)); await unchanged("update production_jobs set status='completed' where id=$1", [job], i.owner);
  assert.equal((await f.one("select status from production_jobs where id=$1", [job])).status, "planned");
});
test("every command offered to a signed-in person can reach the work behind it", async () => {
  // A public command that runs as the caller must not hand over to a private one the caller may not run.
  const { rows } = await f.raw(`select w.proname wrapper, n.nspname||'.'||q.proname target from pg_proc w join pg_proc q on w.prosrc ~ ('\\m(private|public)\\.'||q.proname||'\\s*\\(')
    join pg_namespace n on n.oid=q.pronamespace and w.prosrc ~ (n.nspname||'\\.'||q.proname||'\\s*\\(') where w.pronamespace='public'::regnamespace and w.prokind='f' and not w.prosecdef and w.prorettype<>'trigger'::regtype
    and has_function_privilege('authenticated',w.oid,'execute') and n.nspname in ('private','public') group by 1,2 having not bool_or(has_function_privilege('authenticated',q.oid,'execute'))`);
  assert.deepEqual(rows, []);
  const open = new Set((await f.raw("select distinct proname from pg_proc p where pronamespace='public'::regnamespace and (has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute'))")).rows.map(row => row.proname));
  // Everything else the app calls must come from a file that uses the server key. The GST worker is handed that client.
  const closed = rpcCalls().filter(call => call.name && !open.has(call.name) && call.file !== "lib/compliance/gst-submission.ts" && !SERVER_KEY.test(readFileSync(call.file, "utf8")));
  assert.deepEqual(closed.map(call => `${call.file}:${call.line} ${call.name}`), []);
});
test("every report column exists in the database", async () => {
  for (const source of Object.keys(reportFieldMap)) await f.db.query(`select ${[...reportQueryFields(source), reportSourceDateFieldMap[source]].join(",")} from public.${reportSourceTableMap[source]} limit 0`);
});
test("a quotation total always follows its lines", async () => {
  const quote = nid(97801), line = (n, kg, rate) => f.seed("insert into quote_items(id,company_id,quote_id,profile_id,item_description,quantity_pieces,length_per_piece_m,section_weight_kg_per_m,total_weight_kg,quantity_kg,line_total_before_gst,gst_percent) values($1,$2,$3,$4,'Track',10,6,0.95,$5,$5,$6,18)", [nid(n), i.company, quote, i.profile2, kg, kg * rate]);
  await f.seed("insert into quotes(id,company_id,quote_number,customer_id,quote_date,status,gst_percent) values($1,$2,'QT-SUM',$3,current_date,'draft',18)", [quote, i.company, i.customer2]);
  await line(97802, 100, 300); await line(97803, 50, 300);
  const total = async () => Number((await f.one("select subtotal from quotes where id=$1", [quote])).subtotal);
  await f.db.query("update quotes set subtotal=1, grand_total=1 where id=$1", [quote]); assert.equal(await total(), 45000, "a typed total is replaced by the sum of the lines");
  await f.db.query("delete from quote_items where id=$1", [nid(97803)]); assert.equal(await total(), 30000);
});
test("a production job is tied to a line of its own order and profile", async () => {
  const [a, b, lineA, lineB] = [97901, 97902, 97903, 97904].map(nid);
  for (const [id, number] of [[a, "O-LA"], [b, "O-LB"]]) await f.seed("insert into orders(id,company_id,customer_id,order_number,order_date,current_stage,order_value) values($1,$2,$3,$4,current_date,'order_confirmed',1000)", [id, i.company, i.customer2, number]);
  for (const [id, order] of [[lineA, a], [lineB, b]]) await f.seed("insert into order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg) values($1,$2,$3,$4,'Track',10,6,57)", [id, i.company, order, i.profile2]);
  const plan = (line, profile = i.profile2) => ["insert into production_jobs(company_id,order_id,source_line_id,profile_id,die_id,status,planned_date,planned_quantity_kg) values($1,$2,$3,$4,$5,'planned',current_date,50)", [i.company, a, line, profile, i.die]];
  await refusedInside(...plan(lineB), /order line/i); await refusedInside(...plan(null), /order line/i); await f.db.query(...plan(lineA));
});
