import test from "node:test";
import assert from "node:assert/strict";
import { createAutopilotFixture, apIds as i, istDay, nid } from "../scripts/lib/autopilot-batch1-fixture.mjs";

let f;
test.before(async () => { f = await createAutopilotFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const n = value => Number(value);
async function asActor(sql, params, actor) {
  await f.db.exec("savepoint ap_actor");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    const rows = (await f.db.query(sql, params)).rows;
    await f.db.query("select set_config('request.jwt.claim.sub','',true)");
    await f.db.exec("release savepoint ap_actor");
    return rows;
  } catch (error) {
    await f.db.exec("rollback to savepoint ap_actor; release savepoint ap_actor");
    throw error;
  }
}
/** The calendar month before the current IST month, as YYYY-MM. */
function previousMonth() {
  const [y, m] = istDay(0).split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
const count = async (sql, params = []) => n((await f.one(sql, params)).c);
const VALID_GSTIN = "27AAPFU0939F1ZV"; // check digit verified independently
const OTHER_VALID = "07ABCDE1234F1Z2";

test("AP-038 GSTIN check digit, state fill and the explicit unregistered choice are enforced in the database", async () => {
  await f.asUser("insert into customers(company_id,customer_name,customer_type,gst_number) values($1,'Valid party','dealer',$2)", [i.company, VALID_GSTIN.toLowerCase()]);
  const row = await f.one("select gst_number,gst_registration,state from customers where customer_name='Valid party'");
  assert.deepEqual(row, { gst_number: VALID_GSTIN, gst_registration: "registered", state: "Maharashtra" });
  await assert.rejects(() => f.asUser("insert into customers(company_id,customer_name,customer_type,gst_number) values($1,'Bad digit','dealer','27AAPFU0939F1ZW')", [i.company]), /check-digit/);
  await assert.rejects(() => f.asUser("insert into customers(company_id,customer_name,customer_type,gst_number) values($1,'Bad state','dealer','40AAPFU0939F1ZV')", [i.company]), /check-digit/);
  await assert.rejects(() => f.asUser("insert into customers(company_id,customer_name,customer_type,gst_registration) values($1,'No number','dealer','registered')", [i.company]), /mark the party unregistered/);
  await assert.rejects(() => f.asUser("insert into vendors(company_id,vendor_name,vendor_type,gst_number,gst_registration) values($1,'Both','other',$2,'unregistered')", [i.company, VALID_GSTIN]), /unregistered cannot carry/);
  await f.asUser("insert into vendors(company_id,vendor_name,vendor_type,gst_registration,state) values($1,'Small supplier','other','unregistered','Gujarat')", [i.company]);
  assert.equal((await f.one("select gst_registration from vendors where vendor_name='Small supplier'")).gst_registration, "unregistered");
  // A record saved before AP-038 with a wrong GSTIN can still be edited for other fields.
  await f.db.exec("set session_replication_role = replica");
  await f.db.query("update customers set gst_number='27ABCDE1234F1Z5' where id=$1", [i.customer]);
  await f.db.exec("set session_replication_role = origin");
  // Staff change a customer through its command (FS-89), so the rule itself is checked on the table.
  await f.db.query("update customers set phone='9876543210' where id=$1", [i.customer]);
  await f.db.exec("savepoint wrong_gstin");
  await assert.rejects(() => f.db.query("update customers set gst_number='27ABCDE1234F1Z6' where id=$1", [i.customer]), /check-digit/);
  await f.db.exec("rollback to savepoint wrong_gstin");
  assert.equal((await f.one("select private.ap_gstin_valid($1) v", [OTHER_VALID])).v, true);
});

test("AP-001 scheduled jobs run once per window, manual runs are labelled, and three failed windows raise one alert", async () => {
  const first = await f.cron("nightly");
  assert.equal(first.runs.filter(run => run.job_key === "stock.reconcile").length, 2);
  const nightlyJobs = (await f.db.query("select job_key from private.ap_job_registry() where schedule='nightly'")).rows.map(row => row.job_key);
  assert.ok(nightlyJobs.includes("connections.health"));
  assert.deepEqual(first.runs.map(run => run.job_key).sort(), [...nightlyJobs, ...nightlyJobs].sort());
  assert.ok(first.runs.every(run => run.state === "succeeded"), JSON.stringify(first.runs));
  const snapshots = first.runs.filter(run => run.job_key === "connections.health");
  assert.equal(snapshots.length, 2);
  assert.ok(snapshots.every(run => Array.isArray(run.result.details.groups)));
  const again = await f.cron("nightly");
  assert.ok(again.runs.every(run => run.state === "already_ran"), "a retried cron call in the same window does nothing");
  assert.equal(await count("select count(*) c from system_job_runs where trigger_source='cron'"), first.runs.length);
  await assert.rejects(() => f.call("ap_jobs", "overview", {}, i.sales), /Not permitted/);
  await assert.rejects(() => f.asUser("select public.ap_jobs_cron('{\"schedule\":\"nightly\"}')"), /permission denied/);
  await assert.rejects(() => f.cron("weekly"), /Unknown schedule/);
  const manual = await f.call("ap_jobs", "run_now", { job_key: "proposals.refresh" }, i.admin);
  assert.equal(manual.state, "succeeded");
  assert.equal((await f.call("ap_jobs", "run_now", { job_key: "proposals.refresh" }, i.owner)).state, "already_ran", "two taps in the same minute produce one run");
  assert.equal((await f.one("select trigger_source,requested_by from system_job_runs where id=$1", [manual.run_id])).requested_by, i.admin);
  await assert.rejects(() => f.call("ap_jobs", "run_now", { job_key: "nope.job" }), /Unknown job/);
  // A job whose source table is unavailable fails, is recorded, and after three windows alerts the owner once.
  await f.db.exec("alter table public.factory_calendar_exceptions rename to factory_calendar_exceptions_off");
  for (const window of ["day:20261101", "day:20261102", "day:20261103", "day:20261104"]) {
    const run = (await f.db.query("select private.ap_job_once($1,'calendar.check',$2,'cron',null) data", [i.company, window])).rows[0].data;
    assert.equal(run.state, "failed");
    assert.match(run.error, /factory_calendar_exceptions/);
  }
  await f.db.exec("alter table public.factory_calendar_exceptions_off rename to factory_calendar_exceptions");
  assert.equal(await count("select count(*) c from notifications where entity_reference='job-failing:calendar.check'"), 1);
  const overview = await f.call("ap_jobs", "overview", {});
  const calendar = overview.jobs.find(job => job.job_key === "calendar.check");
  assert.equal(calendar.last.status, "failed");
  assert.equal(n(calendar.failed_streak), 4);
  const runs = await f.call("ap_jobs", "runs", { status: "failed" });
  assert.equal(runs.total_count, 4);
  assert.equal(runs.rows.length, 4);
});

test("AP-002 and AP-005 a series proposal is accepted once, numbers by financial year, and stays gap-free", async () => {
  const run = await f.call("ap_jobs", "run_now", { job_key: "series.propose" });
  assert.equal(run.result.proposals, 5);
  assert.equal((await f.call("ap_jobs", "run_now", { job_key: "series.propose" })).state, "already_ran");
  const list = await f.call("ap_proposals", "list", { status: "open", type: "series.adopt" }, i.accounts);
  assert.equal(list.total_count, 5);
  await assert.rejects(() => f.call("ap_proposals", "list", { status: "weird" }), /Invalid filter/);
  assert.equal((await f.call("ap_proposals", "list", { status: "open" }, i.sales)).total_count, 0, "sales sees no accounts proposals");
  const invoiceProposal = list.rows.find(row => row.target_key === "invoices");
  assert.equal(invoiceProposal.can_decide, true);
  assert.equal(invoiceProposal.stale_now, false);
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: invoiceProposal.id, decision: "accept" }, i.sales), /not available/);
  // Existing calendar-year numbering continues until the series is confirmed.
  await asActor("insert into invoices(company_id,customer_id,invoice_date,subtotal,tax_total,grand_total,status,place_of_supply_state_code) values($1,$2,'2026-11-05',100,18,118,'draft','07')", [i.company, i.customer], i.accounts);
  assert.match((await f.one("select invoice_number from invoices where invoice_date='2026-11-05'")).invoice_number, /^INV-2026-\d{4}$/);
  const accepted = await f.call("ap_proposals", "decide", { id: invoiceProposal.id, decision: "accept", note: "Matches the CA's format" }, i.accounts);
  assert.equal(accepted.state, "accepted");
  assert.equal((await f.call("ap_proposals", "decide", { id: invoiceProposal.id, decision: "accept" }, i.accounts)).repeated, true, "a double tap returns the first outcome");
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: invoiceProposal.id, decision: "accept" }, i.owner), /already accepted/);
  const insert = date => asActor("insert into invoices(company_id,customer_id,invoice_date,subtotal,tax_total,grand_total,status,place_of_supply_state_code) values($1,$2,$3,100,18,118,'draft','07') returning invoice_number", [i.company, i.customer, date], i.accounts);
  assert.equal((await insert("2027-03-31"))[0].invoice_number, "OMX/26-27/0001");
  assert.equal((await insert("2027-03-31"))[0].invoice_number, "OMX/26-27/0002");
  assert.equal((await insert("2027-04-01"))[0].invoice_number, "OMX/27-28/0001", "1 April starts a new financial-year counter");
  // A rolled-back posting returns its number: the series stays gap-free.
  await f.db.exec("savepoint gap");
  await insert("2027-03-31");
  await f.db.exec("rollback to savepoint gap");
  assert.equal((await insert("2027-03-31"))[0].invoice_number, "OMX/26-27/0003");
  assert.match((await f.one("select invoice_number from invoices where invoice_date='2026-11-05'")).invoice_number, /^INV-2026-/, "existing numbers are unchanged");
  await assert.rejects(() => asActor("delete from invoices where invoice_number='OMX/26-27/0003'", [], i.owner), /cancel it instead/);
  // Editing the format is recorded field by field; GST's 16-character limit is enforced on tax documents.
  const credit = list.rows.find(row => row.target_key === "credit_notes");
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: credit.id, decision: "edit", payload: { prefix_template: "OMALCO/CN/{FY4}/" } }, i.accounts), /at most 16/);
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: credit.id, decision: "edit", payload: { gap_free: false } }, i.accounts), /Only prefix_template, pad_width/);
  const edited = await f.call("ap_proposals", "decide", { id: credit.id, decision: "edit", payload: { pad_width: 5 } }, i.accounts);
  assert.equal(edited.state, "edited");
  assert.deepEqual(edited.edited_fields, ["pad_width"]);
  const series = await f.call("ap_series", "list", {}, i.viewer);
  assert.equal(series.series.find(row => row.doc_key === "credit_notes").pad_width, 5);
  assert.equal(series.can_confirm, false);
  await assert.rejects(() => f.call("ap_series", "confirm", { doc_key: "quotes", prefix_template: "Q/{FY}/", pad_width: 4 }, i.sales), /Not permitted/);
  // Batch decisions report each row; one failure does not undo the others.
  const rest = (await f.call("ap_proposals", "list", { status: "open", type: "series.adopt" }, i.accounts)).rows.map(row => row.id);
  const batch = await f.call("ap_proposals", "decide_batch", { ids: rest, decision: "accept", note: "Formats confirmed" }, i.accounts);
  assert.deepEqual(batch.results.map(r => r.state), ["accepted", "accepted", "accepted"]);
  assert.equal(await count("select count(*) c from document_series where status='active' and company_id=$1", [i.company]), 5);
});

test("AP-002 stale and expired proposals cannot be accepted, and a rejected proposal is not repeated", async () => {
  for (let day = 1; day <= 15; day++) {
    for (const [route, visits] of [["/dashboard", 9], ["/quotes", 7], ["/customers", 5], ["/orders", 4], ["/crm", 2]]) {
      await f.db.query("insert into navigation_visit_counts(company_id,role,route,visit_date,visits) values($1,'sales',$2,$3,$4)", [i.company, route, istDay(-day), visits]);
    }
  }
  const run = await f.call("ap_jobs", "run_now", { job_key: "navigation.propose" });
  assert.equal(run.result.proposals, 1);
  const proposal = (await f.call("ap_proposals", "list", { type: "navigation.role_layout" })).rows[0];
  assert.deepEqual(proposal.payload.items, ["/dashboard", "/quotes", "/customers", "/orders", "/crm"]);
  assert.equal(proposal.evidence.days_observed, 15);
  assert.equal(n(proposal.confidence), 1);
  // Someone changes the sales navigation by hand: the proposal is now stale.
  await f.call("ap_navigation", "save", { role: "sales", items: ["/dashboard", "/quotes"] }, i.admin);
  assert.equal((await f.call("ap_proposals", "list", { type: "navigation.role_layout" })).rows[0].stale_now, true);
  const stale = await f.call("ap_proposals", "decide", { id: proposal.id, decision: "accept" }, i.owner);
  assert.equal(stale.state, "stale");
  assert.equal((await f.one("select status from proposals where id=$1", [proposal.id])).status, "stale");
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: proposal.id, decision: "accept" }, i.owner), /already stale/);
  // The next run proposes against the new version; rejecting it stops the same advice coming back.
  await f.db.query("update system_job_runs set window_key='manual:20260101T0000'");
  await f.call("ap_jobs", "run_now", { job_key: "navigation.propose" });
  const fresh = (await f.call("ap_proposals", "list", { type: "navigation.role_layout", status: "open" })).rows[0];
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: fresh.id, decision: "reject" }, i.owner), /Note is required/);
  assert.equal((await f.call("ap_proposals", "decide", { id: fresh.id, decision: "reject", note: "Sales also needs WhatsApp" }, i.owner)).state, "rejected");
  await f.db.query("update system_job_runs set window_key='manual:20260102T0000' where window_key like 'manual:2026%' and window_key<>'manual:20260101T0000'");
  assert.equal((await f.call("ap_jobs", "run_now", { job_key: "navigation.propose" })).result.proposals, 0);
  // Expiry.
  await f.db.query("update proposals set status='open',decided_by=null,decided_at=null,decision_note=null,expires_at=now()-interval '1 minute' where id=$1", [fresh.id]);
  assert.equal((await f.call("ap_proposals", "decide", { id: fresh.id, decision: "accept" }, i.owner)).state, "expired");
  await f.db.query("update proposals set status='open',expires_at=now()+interval '1 day' where id=$1", [fresh.id]);
  const refresh = await f.call("ap_jobs", "run_now", { job_key: "proposals.refresh" });
  assert.equal(refresh.state, "succeeded");
  assert.equal(refresh.result.details.stale, 0, "a current proposal is left open");
});

test("AP-042 visits are counted per role without identities, and role navigation is limited to nine approved items", async () => {
  assert.equal((await f.call("ap_navigation", "visit", { route: "/orders" }, i.sales)).counted, true);
  await f.call("ap_navigation", "visit", { route: "/orders" }, i.sales);
  assert.equal((await f.call("ap_navigation", "visit", { route: "/orders?id=secret" }, i.sales)).counted, false);
  assert.equal((await f.call("ap_navigation", "visit", { route: "/orders/../../etc" }, i.sales)).counted, false);
  const row = await f.one("select role,route,visits from navigation_visit_counts where company_id=$1", [i.company]);
  assert.deepEqual(row, { role: "sales", route: "/orders", visits: 2 });
  assert.deepEqual(Object.keys(await f.one("select * from navigation_visit_counts limit 1")).sort(), ["company_id", "role", "route", "visit_date", "visits"]);
  await assert.rejects(() => f.call("ap_navigation", "save", { role: "sales", items: ["/a", "/b", "/c", "/d", "/e", "/f", "/g", "/h", "/i", "/j"] }, i.admin), /one to nine/);
  await assert.rejects(() => f.call("ap_navigation", "save", { role: "sales", items: ["/orders", "/orders"] }, i.admin), /once/);
  await assert.rejects(() => f.call("ap_navigation", "save", { role: "sales", items: ["/orders"] }, i.salesManager), /Not permitted/);
  await assert.rejects(() => f.call("ap_navigation", "save", { role: "dealer_admin", items: ["/orders"] }, i.admin), /Unknown role/);
  await f.call("ap_navigation", "save", { role: "sales", items: ["/quotes", "/customers"] }, i.admin);
  assert.deepEqual((await f.call("ap_navigation", "layout", {}, i.sales)).items, ["/quotes", "/customers"]);
  assert.equal((await f.call("ap_navigation", "layout", {}, i.accounts)).items, null);
  const usage = await f.call("ap_navigation", "usage", {}, i.owner);
  assert.equal(usage.roles.find(r => r.role === "sales").top[0].visits, 2);
  await assert.rejects(() => f.call("ap_navigation", "usage", {}, i.sales), /Not permitted/);
  assert.equal(n((await f.asUser("select count(*) c from navigation_visit_counts", [], i.sales))[0].c), 0, "employees cannot read visit counts directly");
});

test("AP-004 the factory calendar moves promises across a shutdown and keeps calendar-day results unchanged by default", async () => {
  const sunday = "2026-11-08", diwaliFrom = "2026-11-10", diwaliTo = "2026-11-14";
  const read = await f.call("ap_calendar", "read", { from: "2026-11-01", to: "2026-11-30" }, i.sales);
  assert.deepEqual(read.settings.weekly_off, [0]);
  assert.equal(read.can_edit, false);
  const before = await f.call("ap_calendar", "add_working_days", { start: "2026-11-09", days: 5 }, i.sales);
  assert.equal(before.date, "2026-11-14", "Mon + 5 working days = Sat with only Sunday off");
  assert.equal(before.calendar_date, "2026-11-14");
  await assert.rejects(() => f.call("ap_calendar", "add_exception", { date_from: diwaliFrom, date_to: diwaliTo, kind: "shutdown", label: "Diwali shutdown" }, i.sales), /Not permitted/);
  await f.call("ap_calendar", "add_exception", { date_from: diwaliFrom, date_to: diwaliTo, kind: "shutdown", label: "Diwali shutdown" }, i.factory);
  await assert.rejects(() => f.call("ap_calendar", "add_exception", { date_from: diwaliFrom, date_to: diwaliTo, kind: "shutdown", label: "Diwali shutdown" }, i.factory), /already exists/);
  await assert.rejects(() => f.call("ap_calendar", "add_exception", { date_from: "2026-11-12", date_to: "2026-11-12", kind: "working_day", label: "Overtime" }, i.factory), /cannot overlap/);
  await assert.rejects(() => f.call("ap_calendar", "add_exception", { date_from: "2026-11-12", date_to: "2027-03-12", kind: "holiday", label: "Too long" }, i.factory), /63 days/);
  const after = await f.call("ap_calendar", "add_working_days", { start: "2026-11-09", days: 5 }, i.sales);
  assert.equal(after.date, "2026-11-20", "the promise moves by the five shutdown days (Tue-Sat) plus the Sunday");
  assert.equal(after.calendar_date, "2026-11-14", "the calendar-day answer is unchanged");
  await f.call("ap_calendar", "add_exception", { date_from: "2026-11-15", date_to: "2026-11-15", kind: "working_day", label: "Sunday catch-up" }, i.productionManager);
  assert.equal((await f.call("ap_calendar", "add_working_days", { start: "2026-11-09", days: 5 }, i.sales)).date, "2026-11-19");
  assert.equal((await f.one("select private.factory_working_days_between($1,$2,'2026-11-21') d", [i.company, sunday])).d, 8, "13 days minus the five shutdown days; the overridden Sunday counts");
  await assert.rejects(() => f.call("ap_calendar", "save_settings", { weekly_off: [7], shifts: [{ code: "A", start: "06:00", end: "14:00" }] }, i.factory), /0 \(Sunday\)/);
  await assert.rejects(() => f.call("ap_calendar", "save_settings", { weekly_off: [0], shifts: [{ code: "A", start: "06:00", end: "06:00" }] }, i.factory), /shifts/);
  await f.call("ap_calendar", "save_settings", { weekly_off: [0, 6], shifts: [{ code: "A", start: "08:00", end: "20:00" }, { code: "B", start: "20:00", end: "08:00" }], promise_basis: "working" }, i.factory);
  assert.equal((await f.call("ap_calendar", "read", {}, i.sales)).settings.promise_basis, "working");
  assert.equal((await f.call("ap_calendar", "read", { from: "2026-11-01", to: "2026-11-30" }, i.foreign)).exceptions.length, 0, "another company sees none of these entries");
  const id = (await f.call("ap_calendar", "read", { from: "2026-11-01", to: "2026-11-30" }, i.sales)).exceptions[0].id;
  await f.call("ap_calendar", "remove_exception", { id }, i.factory);
  await assert.rejects(() => f.call("ap_calendar", "remove_exception", { id }, i.factory), /no longer/);
  const job = await f.call("ap_jobs", "run_now", { job_key: "calendar.check" });
  assert.equal(job.result.alerts, 3, "owner, factory manager and production manager are told the calendar is empty");
});

test("AP-059 a month closes by proposal, a closed month needs an approved reopen, and back-dated entries are flagged", async () => {
  const lastMonth = previousMonth();
  await f.db.query("insert into period_policies(company_id,close_proposal_day,backdate_flag_days) values($1,1,3)", [i.company]);
  await asActor("insert into invoices(company_id,customer_id,invoice_date,subtotal,tax_total,grand_total,status,place_of_supply_state_code) values($1,$2,$3,1000,180,1180,'generated','07')", [i.company, i.customer, `${lastMonth}-15`], i.accounts);
  assert.equal(await count("select count(*) c from backdated_entry_flags where table_name='invoices'"), 1, "an invoice dated weeks ago is flagged");
  const run = await f.call("ap_jobs", "run_now", { job_key: "periods.propose_close" }, i.admin);
  assert.equal(run.result.proposals, 1);
  const proposal = (await f.call("ap_proposals", "list", { type: "period.close_month" }, i.accounts)).rows[0];
  assert.equal(proposal.payload.month, lastMonth);
  assert.equal(n(proposal.evidence.invoices), 1);
  await f.call("ap_accounts", "nominate_close_head", { actor_id: i.accounts }, i.owner);
  const checklist = await f.call("ap_accounts", "close_checklist", { month: lastMonth }, i.accounts);
  if (checklist.blocking_count) {
    const exception = await f.call("ap_accounts", "request_close_exception", { month: lastMonth, fingerprint: checklist.fingerprint, reason: "Test invoice export reviewed for later completion" }, i.accounts);
    await f.call("ap_accounts", "decide_close_exception", { id: exception.id, decision: "approve", reason: "Independent review of the outstanding export" }, i.owner);
  }
  await assert.rejects(() => f.call("ap_proposals", "decide", { id: proposal.id, decision: "edit", payload: { month: "2020-01" } }, i.accounts), /Only nothing/);
  assert.equal((await f.call("ap_proposals", "decide", { id: proposal.id, decision: "accept" }, i.accounts)).state, "accepted");
  const overview = await f.call("ap_period", "overview", {}, i.accounts);
  const lockMonthEnd = overview.locked_through;
  assert.equal(lockMonthEnd.slice(0, 7), lastMonth);
  const insertOld = () => asActor("insert into invoices(company_id,customer_id,invoice_date,subtotal,tax_total,grand_total,status,place_of_supply_state_code) values($1,$2,$3,10,1.8,11.8,'draft','07')", [i.company, i.customer, `${lastMonth}-20`], i.accounts);
  await assert.rejects(insertOld, /without an approved reopen/);
  await assert.rejects(() => f.call("ap_period", "close_month", { month: lastMonth, reason: "Closing again for the test" }, i.accounts), /already closed/);
  await assert.rejects(() => f.call("ap_period", "close_month", { month: istDay(0).slice(0, 7), reason: "Current month cannot close" }, i.accounts), /after it ends/);
  await assert.rejects(() => f.call("ap_period", "close_month", { month: lastMonth, reason: "short" }, i.sales), /Not permitted/);
  // Reopen: another person approves; postings during the window are recorded; re-closing stops them again.
  const request = await f.call("ap_period", "request_reopen", { month: lastMonth, reason: "Customer invoice missed in the month" }, i.accounts);
  await assert.rejects(() => f.call("ap_period", "request_reopen", { month: lastMonth, reason: "Second request for the same month" }, i.sales), /already requested/);
  await assert.rejects(() => f.call("ap_period", "approve_reopen", { id: request.id, note: "Approved" }, i.accounts), /Another person/);
  await assert.rejects(() => f.call("ap_period", "approve_reopen", { id: request.id, note: "Approved" }, i.sales), /Not permitted/);
  await assert.rejects(insertOld, /without an approved reopen/, "a request alone does not open the month");
  await f.call("ap_period", "approve_reopen", { id: request.id, note: "Approved for one invoice" }, i.owner);
  await insertOld();
  assert.equal(await count("select count(*) c from period_exception_postings where reopen_id=$1", [request.id]), 1);
  await f.call("ap_period", "reclose", { id: request.id }, i.accounts2);
  await assert.rejects(insertOld, /without an approved reopen/);
  // A window that has passed no longer allows postings.
  const second = await f.call("ap_period", "request_reopen", { month: lastMonth, reason: "Second correction for the month" }, i.sales);
  await f.call("ap_period", "approve_reopen", { id: second.id, note: "Approved again" }, i.accounts);
  await f.db.query("update period_reopen_requests set window_ends_at=now()-interval '1 minute' where id=$1", [second.id]);
  await assert.rejects(insertOld, /without an approved reopen/);
  // Flags are reviewed by someone other than the person who made the entry.
  const flags = await f.call("ap_period", "flags", {}, i.accounts2);
  assert.equal(flags.total_count, 2, "the original late invoice and the one posted in the reopen window");
  assert.ok(flags.rows.every(row => row.table_name === "invoices" && row.days_back > 3));
  await assert.rejects(() => f.call("ap_period", "review_flag", { id: flags.rows[0].id, note: "Checked" }, i.accounts), /your own entry/);
  for (const flag of flags.rows) await f.call("ap_period", "review_flag", { id: flag.id, note: "Checked with the bill" }, i.accounts2);
  await assert.rejects(() => f.call("ap_period", "review_flag", { id: flags.rows[0].id, note: "Checked twice" }, i.owner), /already reviewed/);
  assert.equal((await f.call("ap_period", "flags", {}, i.owner)).total_count, 0);
  assert.equal((await f.call("ap_period", "flags", { state: "all" }, i.owner)).total_count, 2);
  await assert.rejects(() => f.call("ap_period", "flags", {}, i.sales), /Not permitted/);
});

test("AP-006 masters import in one transaction with duplicates rejected, a remembered mapping and undo before use", async () => {
  const stage = (master, rows, rejected = [], actor = i.admin) => f.call("ap_import", "stage", { master, file_name: `${master}.xlsx`, file_sha256: "a".repeat(64),
    header_signature: "b".repeat(32), mapping: { "Customer Name": "customer_name" }, rows, rejected }, actor);
  await assert.rejects(() => stage("customers", [], [], i.accounts), /Not permitted/);
  const staged = await stage("customers", [
    { row: 2, values: { customer_name: "Patel Aluminium", city: "Surat", customer_type: "dealer", gst_number: VALID_GSTIN, gst_registration: "registered" }, source: {} },
    { row: 3, values: { customer_name: "Sharma Fabricators", city: "Pune", customer_type: "fabricator", gst_registration: "unregistered" }, source: { "Customer Name": "Sharma Fabricators" } },
    { row: 4, values: { customer_name: "patel aluminium", city: "surat", customer_type: "dealer", gst_registration: "unregistered" }, source: {} },
    { row: 5, values: { customer_name: "Mehta Windows", city: "Nashik", customer_type: "fabricator", gst_registration: "unregistered" }, source: {} }
  ], [{ row: 6, errors: ["GSTIN fails the check digit"], values: { "Customer Name": "Bad" } }]);
  assert.equal(staged.valid_rows, 2);
  assert.deepEqual(staged.rejected.map(r => [r.row, r.errors[0]]), [[3, "A customer with this name and city already exists"], [4, "Repeats an earlier row in this sheet"], [6, "GSTIN fails the check digit"]]);
  assert.deepEqual((await f.call("ap_import", "mapping", { master: "customers", header_signature: "b".repeat(32) })).mapping, { "Customer Name": "customer_name" });
  assert.equal(await count("select count(*) c from customers where customer_name in ('Patel Aluminium','Mehta Windows')"), 0, "a preview writes no masters");
  const done = await f.call("ap_import", "commit", { batch_id: staged.batch_id });
  assert.equal(done.imported_rows, 2);
  assert.equal((await f.call("ap_import", "commit", { batch_id: staged.batch_id })).repeated, true);
  assert.equal((await f.one("select state,gst_registration from customers where customer_name='Patel Aluminium'")).state, "Maharashtra");
  // Profiles then dies that point at them; machines keep the factory code in notes.
  const profiles = await stage("profiles", [{ row: 2, values: { profile_code: "om-4521", profile_name: "Casement frame", section_weight_kg_per_m: 1.12, application_category: "casement_window" } }]);
  await f.call("ap_import", "commit", { batch_id: profiles.batch_id });
  const dies = await stage("dies", [{ row: 2, values: { die_number: "D-4521-A", profile_code: "OM-4521", ownership_type: "company_owned" } },
    { row: 3, values: { die_number: "D-9999-A", profile_code: "OM-9999" } }]);
  assert.match(dies.rejected[0].errors[0], /not in the profile master/);
  await f.call("ap_import", "commit", { batch_id: dies.batch_id });
  assert.equal((await f.one("select p.profile_code from dies d join aluminium_profiles p on p.id=d.profile_id where d.die_number='D-4521-A'")).profile_code, "OM-4521");
  const machines = await stage("machines", [{ row: 2, values: { machine_name: "Press 1 (1460 T)", machine_type: "extrusion_press", press_capacity_ton: 1460, factory_code: "P1" } }]);
  await f.call("ap_import", "commit", { batch_id: machines.batch_id });
  const press = await f.one("select machine_code,notes from machines where machine_name='Press 1 (1460 T)'");
  assert.match(press.machine_code, /^MACH-/);
  assert.equal(press.notes, "Factory code P1");
  const transporters = await stage("transporters", [{ row: 2, values: { vendor_name: "Gati Ltd", gst_registration: "unregistered" } }, { row: 3, values: { vendor_name: "VRL Logistics" } }]);
  assert.equal(transporters.valid_rows, 1);
  await f.call("ap_import", "commit", { batch_id: transporters.batch_id });
  assert.equal((await f.one("select vendor_type from vendors where vendor_name='Gati Ltd'")).vendor_type, "transporter");
  // Undo: allowed while unused, refused once a transaction references a row.
  await assert.rejects(() => f.call("ap_import", "reverse", { batch_id: profiles.batch_id, reason: "Wrong sheet uploaded" }), /already used in dies/);
  const customer = (await f.one("select id from customers where customer_name='Mehta Windows'")).id;
  await f.db.query("insert into orders(company_id,order_number,customer_id,order_date,priority) values($1,'SO-AP-1',$2,current_date,'normal')", [i.company, customer]);
  await assert.rejects(() => f.call("ap_import", "reverse", { batch_id: staged.batch_id, reason: "Wrong sheet uploaded" }), /already used in orders/);
  assert.equal((await f.call("ap_import", "reverse", { batch_id: transporters.batch_id, reason: "Wrong transporter list" })).removed, 1);
  assert.equal(await count("select count(*) c from vendors where vendor_name='Gati Ltd'"), 0);
  await assert.rejects(() => f.call("ap_import", "reverse", { batch_id: transporters.batch_id, reason: "Wrong transporter list" }), /Only an imported batch/);
  // A preview whose source changed before commit imports nothing.
  const late = await stage("customers", [{ row: 2, values: { customer_name: "Late Party", city: "Rajkot", customer_type: "dealer", gst_registration: "unregistered" } }]);
  await f.db.query("insert into customers(company_id,customer_name,customer_type,city) values($1,'Late Party','dealer','Rajkot')", [i.company]);
  await assert.rejects(() => f.call("ap_import", "commit", { batch_id: late.batch_id }), /changed since the preview/);
  const list = await f.call("ap_import", "list", { page: 1 });
  assert.equal(list.total_count, 6);
  assert.equal(list.rows.length, 6);
  assert.equal((await f.call("ap_import", "list", {}, i.foreign)).total_count, 0);
});

test("AP-006 500 customers and 1,000 profiles import well inside two minutes", async () => {
  const started = Date.now();
  const customers = Array.from({ length: 500 }, (_, k) => ({ row: k + 2, values: { customer_name: `Bulk customer ${k}`, city: "Pune", customer_type: "fabricator", gst_registration: "unregistered" } }));
  const profiles = Array.from({ length: 1000 }, (_, k) => ({ row: k + 2, values: { profile_code: `BULK-${k}`, profile_name: `Bulk profile ${k}`, section_weight_kg_per_m: 0.5 + (k % 10) / 10 } }));
  for (const [master, rows] of [["customers", customers], ["profiles", profiles]]) {
    const staged = await f.call("ap_import", "stage", { master, file_name: `${master}.xlsx`, file_sha256: "c".repeat(64), header_signature: "d".repeat(32), mapping: {}, rows, rejected: [] });
    assert.equal(staged.valid_rows, rows.length);
    assert.equal((await f.call("ap_import", "commit", { batch_id: staged.batch_id })).imported_rows, rows.length);
  }
  const seconds = (Date.now() - started) / 1000;
  assert.ok(seconds < 120, `took ${seconds}s`);
  console.log(`AP-006 bulk import: ${seconds.toFixed(1)} s`);
});

test("AP-007 opening balances post only when they equal the signed sheet, then lock the earlier period", async () => {
  const cutover = istDay(0);
  await assert.rejects(() => f.call("ap_cutover", "start", { cutover_date: cutover }, i.sales), /Not permitted/);
  const plan = await f.call("ap_cutover", "start", { cutover_date: cutover }, i.accounts);
  assert.equal(plan.sections.length, 7);
  await assert.rejects(() => f.call("ap_cutover", "start", { cutover_date: cutover }, i.accounts), /already exists/);
  const stock = [{ row: 2, values: { profile_code: "OM-2045", finish: "mill_finish", piece_length_m: 6, pieces: 40, weight_kg: 228, location: "Rack 4", bundle_number: "OB-001" } },
    { row: 3, values: { profile_code: "om-2045", finish: "anodizing", piece_length_m: 5.8, pieces: 20, weight_kg: 110.2, location: "Rack 5" } }];
  await assert.rejects(() => f.call("ap_cutover", "load", { section: "profile_stock", file_name: "stock.xlsx", file_sha256: "e".repeat(64), rows: stock, control: { count: 2, quantity: 338.2 } }, i.accounts), /Not permitted/);
  const bad = await f.call("ap_cutover", "load", { section: "profile_stock", file_name: "stock.xlsx", file_sha256: "e".repeat(64), rows: [...stock, { row: 4, values: { profile_code: "NOPE", piece_length_m: 6, pieces: 1, weight_kg: 1 } }], control: { count: 3, quantity: 339.2 } }, i.inventory);
  assert.equal(bad.state, "rejected");
  assert.match(bad.errors[0].errors[0], /not in the profile master/);
  await f.call("ap_cutover", "load", { section: "profile_stock", file_name: "stock.xlsx", file_sha256: "e".repeat(64), rows: stock, control: { count: 2, quantity: 338.3 } }, i.inventory);
  await assert.rejects(() => f.call("ap_cutover", "sign_off_section", { section: "profile_stock" }, i.admin), /do not match the signed sheet/);
  await f.call("ap_cutover", "load", { section: "profile_stock", file_name: "stock.xlsx", file_sha256: "e".repeat(64), rows: stock, control: { count: 2, quantity: 338.2 } }, i.inventory);
  await assert.rejects(() => f.call("ap_cutover", "sign_off_section", { section: "profile_stock" }, i.inventory), /Another person/);
  const signed = await f.call("ap_cutover", "sign_off_section", { section: "profile_stock" }, i.admin);
  assert.deepEqual(signed.ledger_totals, { count: 2, quantity: 338.2, amount: 0 });
  assert.deepEqual((await f.one("select count(*)::int c,sum(total_weight_kg)::float kg from profile_stock_batches where origin_type='opening_balance' and company_id=$1", [i.company])), { c: 2, kg: 338.2 });
  // Receivables keep the original reference and never take a GST series number.
  await f.call("ap_series", "confirm", { doc_key: "invoices", prefix_template: "OMX/{FY}/", pad_width: 4 }, i.accounts);
  const receivables = [{ row: 2, values: { customer: "Sharma Fabricators", invoice_ref: "OM/25-26/1180", invoice_date: istDay(-70), due_date: istDay(-10), outstanding_amount: 118000 } },
    { row: 3, values: { customer: "Fixture customer", invoice_ref: "OM/26-27/0212", invoice_date: istDay(-20), outstanding_amount: 59000.5 } }];
  await f.call("ap_cutover", "load", { section: "receivables", file_name: "debtors.xlsx", file_sha256: "f".repeat(64), rows: receivables, control: { count: 2, amount: 177000.5 } }, i.accounts);
  await f.call("ap_cutover", "sign_off_section", { section: "receivables" }, i.accounts2);
  const opening = (await f.db.query("select invoice_number,opening_reference,grand_total from invoices where opening_cutover_id is not null order by opening_reference")).rows;
  assert.deepEqual(opening.map(r => r.opening_reference), ["OM/25-26/1180", "OM/26-27/0212"]);
  assert.ok(opening.every(r => /^OB-\d{4}-\d{4}$/.test(r.invoice_number)), JSON.stringify(opening));
  assert.equal(await count("select count(*) c from backdated_entry_flags where table_name='invoices'"), 0, "opening receivables are not back-dating exceptions");
  assert.equal((await asActor("insert into invoices(company_id,customer_id,invoice_date,subtotal,tax_total,grand_total,status,place_of_supply_state_code) values($1,$2,$3,1,0,1,'draft','07') returning invoice_number", [i.company, i.customer, cutover], i.accounts))[0].invoice_number.startsWith("OMX/"), true);
  // Billets, consumables, payables, open orders and die custody.
  const openingLot = nid(99150), openingPiece = nid(99151);
  await f.db.exec("set local session_replication_role=replica");
  await f.db.query(`insert into outsourced_billet_batches(id,company_id,batch_number,alloy,temper,billet_count,
    billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg) values($1,$2,'FS7-OPEN-LOT','6063','T6',1,7,178,1000,65.670)`, [openingLot, i.company]);
  await f.db.exec("set local session_replication_role=origin");
  await asActor(`insert into foundry_billets(id,company_id,source_type,outsourced_batch_id,billet_code,billet_number,
    billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,measured_weight_kg,status)
    values($1,$2,'outsourced',$3,'FS7-OPEN-BILLET',1,7,178,1000,'6063','T6',65.670,65.670,'cast')`, [openingPiece, i.company, openingLot], i.owner);
  const billetSheet = { section: "billet_stock", file_name: "billets.xlsx", file_sha256: "1".repeat(64),
    rows: [{ row: 2, values: { billet_code: "FS7-OPEN-BILLET", weight_kg: 65.670 } }], control: { count: 1, quantity: 65.670 } };
  const oldSheet = await f.call("ap_cutover", "load", { ...billetSheet, rows: [{ row: 2, values: { batch_number: "HB-7781", weight_kg: 65.670 } }] }, i.inventory);
  assert.equal(oldSheet.state, "rejected");
  assert.match(oldSheet.errors[0].errors[0], /physical billet code/);
  await assert.rejects(f.call("ap_cutover", "load", { ...billetSheet, control: { count: 1 } }, i.inventory), /signed billet weight/);
  await assert.rejects(f.call("ap_cutover", "load", {
    ...billetSheet, rows: [...billetSheet.rows, { ...billetSheet.rows[0], row: 3 }], control: { count: 2, quantity: 131.340 }
  }, i.inventory), /only once on the signed sheet/);
  await f.call("ap_cutover", "load", billetSheet, i.inventory);
  await assert.rejects(f.call("ap_cutover", "sign_off_section", { section: "billet_stock" }, i.inventory), /Another person/);
  await asActor("update foundry_billets set measured_weight_kg=65.671 where id=$1", [openingPiece], i.owner);
  await assert.rejects(f.call("ap_cutover", "sign_off_section", { section: "billet_stock" }, i.owner), /measured weight differs/);
  assert.equal((await f.one("select status from cutover_sections where section='billet_stock'")).status, "loaded");
  assert.equal(await count("select count(*) c from cutover_opening_lines where counted_billet_id is not null"), 0);
  await asActor("update foundry_billets set measured_weight_kg=65.670 where id=$1", [openingPiece], i.owner);
  const signedBillets = await f.call("ap_cutover", "sign_off_section", { section: "billet_stock" }, i.owner);
  assert.deepEqual(signedBillets.ledger_totals, { count: 1, quantity: 65.670, amount: 0 });
  assert.equal((await f.one("select counted_billet_id from cutover_opening_lines where posted_table='foundry_billets'")).counted_billet_id, openingPiece);
  const openingStock = async () => (await f.asUser("select public.get_physical_billet_stock_reconciliation(1,'FS7-OPEN-BILLET') result", [], i.inventory))[0].result.rows[0];
  assert.equal((await openingStock()).opening_count_date, cutover);
  assert.equal((await openingStock()).opening_count_kg, 65.670);
  assert.equal((await openingStock()).state, "opening_count_verified");
  await f.call("ap_cutover", "load", { section: "consumable_stock", file_name: "stores.xlsx", file_sha256: "2".repeat(64), rows: [{ row: 2, values: { item_code: "PK-STRETCH", item_name: "Stretch film", category: "packing_material", unit: "kg", quantity: 120, rate: 180 } }], control: { count: 1, quantity: 120, amount: 21600 } }, i.inventory);
  await f.call("ap_cutover", "sign_off_section", { section: "consumable_stock" }, i.admin);
  assert.equal(await count("select count(*) c from inventory_movements where reference_type='opening_stock'"), 1);
  await f.call("ap_cutover", "load", { section: "payables", file_name: "creditors.xlsx", file_sha256: "3".repeat(64), rows: [{ row: 2, values: { vendor: "Shree Nitriding Works", bill_ref: "SNW-889", bill_date: istDay(-15), outstanding_amount: 23600 } }], control: { count: 1, amount: 23600 } }, i.accounts);
  await f.call("ap_cutover", "sign_off_section", { section: "payables" }, i.owner);
  assert.equal((await f.one("select source_module,balance_amount::float b from expense_ledger where invoice_number='SNW-889'")).b, 23600);
  await f.call("ap_cutover", "load", { section: "open_orders", file_name: "orders.xlsx", file_sha256: "4".repeat(64), rows: [
    { row: 2, values: { customer: "Sharma Fabricators", order_ref: "PO-55", profile_code: "OM-2045", balance_kg: 750, balance_pieces: 130 } },
    { row: 3, values: { customer: "Sharma Fabricators", order_ref: "PO-55", profile_code: "AL-NOV3", balance_kg: 250 } }], control: { count: 2, quantity: 1000 } }, i.admin);
  await f.call("ap_cutover", "sign_off_section", { section: "open_orders" }, i.owner);
  const order = await f.one("select count(*)::int c, max(requested_weight_kg)::float kg from orders where opening_cutover_id is not null");
  assert.deepEqual(order, { c: 1, kg: 1000 });
  // Reversal cancels the unused opening order and retains its lines and source evidence.
  await f.call("ap_cutover", "reverse_section", { section: "open_orders", reason: "Balance sheet had the wrong PO" }, i.owner);
  assert.equal(await count("select count(*) c from orders where opening_cutover_id is not null and current_stage='cancelled'"), 1);
  assert.equal(await count("select count(*) c from order_items where order_id in(select id from orders where opening_cutover_id is not null)"), 2);
  assert.equal(await count("select count(*) c from cutover_reversal_records where section='open_orders' and jsonb_array_length(opening_evidence->'lines')=2"), 1);
  await assert.rejects(() => asActor("delete from cutover_reversal_records",[],i.owner), /append-only/);
  await assert.rejects(() => asActor("update cutover_reversal_records set reason='rewritten history'",[],i.owner), /append-only/);
  await f.call("ap_cutover", "load", { section: "open_orders", file_name: "orders.xlsx", file_sha256: "4".repeat(64), rows: [
    { row: 2, values: { customer: "Sharma Fabricators", order_ref: "PO-56", profile_code: "OM-2045", balance_kg: 1000 } }], control: { count: 1, quantity: 1000 } }, i.admin);
  await f.call("ap_cutover", "sign_off_section", { section: "open_orders" }, i.owner);
  assert.equal(await count("select count(*) c from orders where opening_cutover_id is not null and current_stage<>'cancelled'"),1);
  await f.call("ap_cutover","reverse_section",{section:"receivables",reason:"Synthetic original debtor sheet was corrected"},i.accounts);
  assert.equal(await count("select count(*) c from invoices where opening_cutover_id is not null and status='cancelled'"),2);
  await f.call("ap_cutover", "load", { section: "receivables", file_name: "debtors-corrected.xlsx", file_sha256: "f".repeat(64), rows: receivables, control: { count: 2, amount: 177000.5 } }, i.accounts);
  await f.call("ap_cutover", "sign_off_section", { section: "receivables" }, i.accounts2);
  await f.call("ap_cutover", "load", { section: "die_custody", file_name: "dies.xlsx", file_sha256: "5".repeat(64), rows: [{ row: 2, values: { die_number: "D-2045-A", custodian: "Shree Nitriding Works", custody_status: "nitriding", since_date: istDay(-3) } }], control: { count: 1 } }, i.factory);
  await f.call("ap_cutover", "sign_off_section", { section: "die_custody" }, i.productionManager);
  assert.deepEqual(await f.one("select die_status, rack_location like 'With Shree Nitriding Works%' w from dies where id=$1", [i.die]), { die_status: "nitriding", w: true });
  // A signed section can be reversed with a reason while nothing has used it.
  await f.call("ap_cutover", "reverse_section", { section: "billet_stock", reason: "The physical count sheet was replaced" }, i.inventory);
  assert.equal(await count("select count(*) c from foundry_billets where id=$1", [openingPiece]), 1);
  assert.equal(await count("select count(*) c from billet_stock_events where foundry_billet_id=$1", [openingPiece]), 3, "the opening sign-off and reversal post no movements");
  assert.equal((await f.one("select sum(quantity_kg)::text kg from billet_stock_events where foundry_billet_id=$1", [openingPiece])).kg, "65.670");
  assert.equal((await f.one("select opening_evidence->'lines'->0->>'counted_billet_id' id from cutover_reversal_records where section='billet_stock'")).id, openingPiece);
  assert.equal((await openingStock()).opening_count_date, null);
  assert.equal((await openingStock()).state, "observed_opening_pending_acceptance");
  const historicalLot = nid(99152);
  const { id: billetSection } = await f.one("select id from cutover_sections where section='billet_stock'");
  await f.db.query(`insert into private.billet_batches(id,company_id,batch_number,alloy,temper,received_date,total_weight_kg,available_weight_kg)
    values($1,$2,'FS7-HISTORICAL','6063','T6',$3,20.002,20.002)`, [historicalLot, i.company, cutover]);
  await f.db.query(`insert into cutover_opening_lines(company_id,section_id,row_number,payload,posted_table,posted_id)
    values($1,$2,2,'{"batch_number":"FS7-HISTORICAL","weight_kg":20.002}','billet_batches',$3)`, [i.company, billetSection, historicalLot]);
  await f.db.query("update cutover_sections set status='signed_off' where id=$1", [billetSection]);
  await f.db.exec("savepoint historical_lot_in_use");
  await f.db.query(`insert into lab_requests(id,company_id,request_number,sample_ref,material_kind,billet_batch_id,lab_vendor_id,tests,promised_date,created_by)
    values(gen_random_uuid(),$1,'LAB-OPENING-HISTORICAL','OPENING-HISTORICAL','billet_batch',$2,$3,'[{"code":"hardness","method":"Synthetic method"}]',current_date,$4)`,
    [i.company, historicalLot, i.vendor, i.owner]);
  await assert.rejects(() => f.call("ap_cutover", "reverse_section", { section: "billet_stock", reason: "This lot has an existing sample" }, i.inventory), /Opening entries are already used in lab requests/);
  await f.db.exec("rollback to savepoint historical_lot_in_use; release savepoint historical_lot_in_use");
  await f.call("ap_cutover", "reverse_section", { section: "billet_stock", reason: "The historical opening was superseded" }, i.inventory);
  assert.deepEqual(await f.one("select status,total_weight_kg::text total,available_weight_kg::text available from billet_batches where id=$1", [historicalLot]),
    { status: "cancelled", total: "20.002", available: "0.000" });
  assert.equal(await count("select count(*) c from cutover_reversal_records where section='billet_stock' and opening_evidence->'lines'->0->>'posted_id'=$1", [historicalLot]), 1);
  await assert.rejects(() => f.call("ap_cutover", "sign_off_plan", {}, i.owner), /Confirm that they are empty/);
  const final = await f.call("ap_cutover", "sign_off_plan", { empty_sections_confirmed: true }, i.owner);
  assert.equal(final.status, "signed_off");
  assert.equal(final.locked_through, istDay(-1));
  await assert.rejects(() => asActor("insert into payments(company_id,invoice_id,payment_date,amount,payment_method,payment_status) values($1,$2,$3,10,'cash','CONFIRMED')", [i.company, i.invoice, istDay(-2)], i.accounts), /Books are closed/);
  await assert.rejects(() => f.call("ap_cutover", "reverse_section", { section: "receivables", reason: "Too late to change this" }, i.accounts), /signed off/);
  await assert.rejects(() => f.call("ap_cutover", "get", {}, i.sales), /Not permitted/);
  assert.equal((await f.call("ap_cutover", "get", {}, i.foreign)).plan, null);
});

test("AP-041 related work for a record reuses each hub's read model and respects hub permissions", async () => {
  const forOwner = await f.call("ap_home_work", "record", { kind: "order", id: i.order }, i.owner);
  const views = forOwner.items.map(item => `${item.hub}.${item.view}`).sort();
  assert.ok(views.includes("coordination.orders"), JSON.stringify(views));
  assert.ok(forOwner.items.every(item => item.href.startsWith("/tasks/") && item.label));
  const forSales = await f.call("ap_home_work", "record", { kind: "order", id: i.order }, i.sales);
  for (const item of forSales.items) assert.equal((await f.one("select private.ap_hub_read_allowed($1,'sales',$2) v", [item.hub, item.view])).v, true);
  await assert.rejects(() => f.call("ap_home_work", "record", { kind: "order", id: i.foreignOrder }, i.owner), /not available/);
  await assert.rejects(() => f.call("ap_home_work", "record", { kind: "planet", id: i.order }, i.owner), /Unknown record kind/);
  await assert.rejects(() => f.call("ap_home_work", "record", { kind: "order", id: i.order }, i.dealer), /Not permitted/);
  const attention = await f.call("ap_home_work", "attention", { limit: 5 }, i.owner);
  assert.ok(attention.items.length <= 6);
  assert.ok(n(attention.total_count) >= attention.items.length);
  // Every home source names a real table and column.
  const sources = (await f.db.query("select * from private.ap_home_sources()")).rows;
  for (const s of sources) assert.equal(n((await f.one("select count(*) c from information_schema.columns where table_schema='public' and table_name=$1 and column_name=$2", [s.table_name, s.link_column])).c), 1, `${s.table_name}.${s.link_column}`);
});

test("every new table has RLS and company scoping, and only the intended functions are callable by clients", async () => {
  const tables = ["system_job_runs", "proposals", "factory_calendar_settings", "factory_calendar_exceptions", "document_series", "document_series_counters", "period_policies",
    "period_reopen_requests", "period_exception_postings", "backdated_entry_flags", "navigation_visit_counts", "role_navigation", "master_import_mappings", "master_import_batches",
    "master_import_rows", "cutover_plans", "cutover_sections", "cutover_opening_lines"];
  for (const table of tables) {
    const row = await f.one("select c.relrowsecurity rls, exists(select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='company_id') scoped,"
      + " has_table_privilege('authenticated', 'public.'||$1, 'INSERT') ins, has_table_privilege('authenticated', 'public.'||$1, 'UPDATE') upd, has_table_privilege('anon', 'public.'||$1, 'SELECT') anon"
      + " from pg_class c where c.oid=('public.'||$1)::regclass", [table]);
    assert.deepEqual(row, { rls: true, scoped: true, ins: false, upd: false, anon: false }, table);
    assert.ok(n((await f.one("select count(*) c from pg_indexes where schemaname='public' and tablename=$1 and indexdef like '%company_id%'", [table])).c) >= 1, `${table} has a company index`);
  }
  const callable = (await f.db.query(`select p.proname from pg_proc p where p.pronamespace in ('public'::regnamespace,'private'::regnamespace) and (p.proname like 'ap\\_%' or p.proname in ('factory_is_working_day', 'factory_add_working_days', 'factory_working_days_between'))
    and has_function_privilege('authenticated', p.oid, 'EXECUTE') order by 1`)).rows.map(r => r.proname);
  // Batch 2 (press floor capture) adds ap_dies, ap_pm, ap_press, ap_sampling and ap_scrap; tests/autopilot-batch2-sql.test.mjs covers them.
  // Batch 3 (order-to-cash) adds ap_billing, ap_cash, ap_credit, ap_dupes, ap_jobdrafts and ap_quotes; tests/autopilot-batch3-sql.test.mjs covers them.
  // Batch 5 adds ap_finishing, ap_quote_sales and ap_usual; tests/autopilot-batch5-sql.test.mjs covers them.
  // Batch 6 adds ap_billet_length, ap_einvoice, ap_health, ap_ncr, ap_offline, ap_press_plan, ap_reorder, ap_reprice, ap_tds and ap_weight; tests/autopilot-batch6*-sql.test.mjs cover them.
  // Batch 7 adds ap_delay, ap_price, ap_quality and ap_statement; tests/autopilot-batch7-sql.test.mjs covers them.
  // Batch 8 adds ap_capacity, ap_customer_health, ap_die_window, ap_mtc, ap_spc and ap_views; tests/autopilot-batch8-sql.test.mjs covers them.
  // Batch 9 adds ap_cash_forecast, ap_enquiry, ap_geometry, ap_language, ap_rate_card, ap_register, ap_scale, ap_scrap_sale and ap_weight_note; tests/autopilot-batch9-sql.test.mjs covers them.
  // Batch 10 adds ap_coating, ap_crew, ap_cut_combine, ap_energy, ap_equivalents, ap_stock_runs, ap_systems_order and ap_undo; tests/autopilot-batch10-sql.test.mjs covers them.
  // Batch 4 (dispatch and compliance) adds ap_dispatch, ap_eway, ap_freight, ap_order_status (also anonymous), ap_share and ap_tally; tests/autopilot-batch4-sql.test.mjs covers them.
  // Shop floor and safety (FS-33/34/35/59/60/87) adds ap_floor; tests/fs-shop-floor-sql.test.mjs covers it.
  assert.deepEqual(callable, ["ap_accounts", "ap_billet_length", "ap_billing", "ap_calendar", "ap_capacity", "ap_cash", "ap_cash_forecast", "ap_coating", "ap_credit", "ap_crew", "ap_customer_health", "ap_cut_combine", "ap_cutover", "ap_delay", "ap_die_window", "ap_dies", "ap_digest", "ap_dispatch", "ap_dupes", "ap_einvoice", "ap_energy", "ap_enquiry", "ap_equivalents", "ap_eway", "ap_finishing", "ap_floor", "ap_freight", "ap_geometry", "ap_health", "ap_home_work", "ap_import", "ap_jobdrafts", "ap_jobs", "ap_language", "ap_mtc", "ap_navigation", "ap_ncr", "ap_offline", "ap_order_status", "ap_period", "ap_planning", "ap_pm", "ap_press", "ap_press_plan", "ap_price", "ap_proposals", "ap_quality", "ap_quote_sales", "ap_quotes", "ap_rate_card", "ap_register", "ap_reorder", "ap_reprice", "ap_sampling", "ap_scale", "ap_scrap", "ap_scrap_receipt", "ap_scrap_sale", "ap_series", "ap_share", "ap_spc", "ap_statement", "ap_stock", "ap_stock_runs", "ap_systems_order", "ap_tally", "ap_tds", "ap_undo", "ap_usual", "ap_views", "ap_weight", "ap_weight_note"]);
  const definers = (await f.db.query(`select p.proname, p.proconfig from pg_proc p where p.pronamespace in ('public'::regnamespace,'private'::regnamespace) and p.proname like 'ap\\_%' and p.prosecdef`)).rows;
  for (const fn of definers) assert.ok(fn.proconfig?.some(c => c.startsWith("search_path=")), `${fn.proname} pins its search path`);
  // Rows of another company are invisible through direct reads.
  await f.call("ap_navigation", "save", { role: "sales", items: ["/orders"] }, i.admin);
  assert.equal(n((await f.asUser("select count(*) c from role_navigation", [], i.foreign))[0].c), 0);
});

test("the TypeScript mirrors match the database registries for jobs, home-record sources and navigation roles", async () => {
  const { JOBS } = await import("../lib/jobs/registry.ts");
  const { HOME_SOURCES, HOME_KIND_KEYS } = await import("../lib/navigation/home-work.ts");
  const { NAV_ROLES } = await import("../lib/navigation/role-navigation.ts");
  const jobs = (await f.db.query("select job_key, schedule, label from private.ap_job_registry() order by job_key")).rows;
  assert.deepEqual(jobs, [...JOBS].sort((a, b) => a.job_key.localeCompare(b.job_key)).map(({ job_key, schedule, label }) => ({ job_key, schedule, label })));
  const sources = (await f.db.query("select home_kind, hub, view_name, table_name, link_column from private.ap_home_sources()")).rows.map(row => Object.values(row));
  assert.deepEqual(sources, HOME_SOURCES.map(source => [...source]));
  for (const kind of HOME_KIND_KEYS) assert.ok((await f.one("select private.ap_home_table($1) t", [kind])).t, kind);
  assert.deepEqual((await f.one("select private.ap_nav_roles() r")).r, [...NAV_ROLES]);
});

test("the single-company guard still refuses a second company when it is active", async () => {
  await f.db.exec("alter table public.companies enable trigger trg_enforce_single_company");
  await assert.rejects(() => f.db.query("insert into companies(name) values('Third company')"), /dedicated to Omalco/);
});

test("AP-001 pg_cron runs the schedules through the private runner; Vercel keeps no sub-daily cron", async () => {
  const { readFileSync } = await import("node:fs");
  const { JOBS, JOB_SCHEDULES } = await import("../lib/jobs/registry.ts");
  const nightlyJobs = JOBS.filter(job => job.schedule === "nightly").map(job => job.job_key);
  // pg_cron calls private.ap_jobs_run as the database owner, without a JWT.
  const run = (await f.db.query("select private.ap_jobs_run('nightly') data")).rows[0].data;
  assert.deepEqual(run.runs.map(job => job.job_key).sort(), [...nightlyJobs, ...nightlyJobs].sort());
  assert.ok(run.runs.every(r => r.state === "succeeded"), JSON.stringify(run.runs));
  const { rows } = await f.db.query("select company_id, job_key from public.system_job_runs where trigger_source='cron'");
  const expectedRuns = [i.company, i.foreignCompany].flatMap(company => nightlyJobs.map(key => `${company}/${key}`));
  assert.deepEqual(rows.map(row => `${row.company_id}/${row.job_key}`).sort(), expectedRuns.sort());
  const viaRoute = await f.cron("nightly");
  assert.equal(viaRoute.runs.length, expectedRuns.length);
  assert.ok(viaRoute.runs.every(r => r.state === "already_ran"), "the manual route in the same window does nothing after pg_cron ran");
  await f.db.exec("savepoint weekly");
  await assert.rejects(() => f.db.query("select private.ap_jobs_run('weekly')"), /Unknown schedule/);
  await f.db.exec("rollback to savepoint weekly");
  await assert.rejects(() => f.asService("select private.ap_jobs_run('nightly')"), /permission denied/);
  await assert.rejects(() => f.asUser("select private.ap_jobs_run('nightly')", [], i.owner), /permission denied/);
  const sql = readFileSync(new URL("../supabase/migrations/20261111120000_autopilot_pg_cron.sql", import.meta.url), "utf8");
  for (const [schedule, { cron }] of Object.entries(JOB_SCHEDULES)) {
    assert.ok(sql.includes(`cron.schedule('autopilot-${schedule}', '${cron}', $cmd$select private.ap_jobs_run('${schedule}')$cmd$)`), `${schedule} is scheduled at ${cron}`);
  }
  const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.ok((vercel.crons ?? []).every(c => !/^\S+ (\*|\*\/\d+|\d+,\d+)/.test(c.schedule)), "no Vercel cron runs more than once a day (Hobby plan)");
});
