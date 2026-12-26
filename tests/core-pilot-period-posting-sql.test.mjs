import test from "node:test";
import assert from "node:assert/strict";
import { createAutopilotFixture } from "../scripts/lib/autopilot-batch1-fixture.mjs";

// The two-session ordering is proved on native PostgreSQL by scripts/verify-core-pilot-period-postgres.mjs.
let f;
test.before(async () => { f = await createAutopilotFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(() => f.start());
test.afterEach(() => f.rollback());

const refused = /Books are closed through .* without an approved reopen/;
async function rejected(sql, parameters) {
  await f.db.exec("savepoint refused");
  await assert.rejects(f.db.query(sql, parameters), refused);
  await f.db.exec("rollback to savepoint refused");
}
async function closedMonth() {
  await f.call("ap_accounts", "nominate_close_head", { actor_id: f.ids.accounts });
  const overview = await f.call("ap_period", "overview", {}, f.ids.accounts);
  const month = overview.months.find(row => row.state === "open_ended").month;
  await f.call("ap_period", "close_month", { month, reason: "Month reviewed and closed" }, f.ids.accounts);
  return month;
}
async function openWindow(month) {
  const { id } = await f.call("ap_period", "request_reopen", { month, reason: "Supplier evidence arrived late" }, f.ids.accounts);
  await f.call("ap_period", "approve_reopen", { id, note: "Approved after review" }, f.ids.owner);
  return id;
}
const insert = "insert into expense_ledger(company_id,expense_number,expense_category,invoice_date) values($1,$2,'other',$3)";

test("an approved reopen window ends at its actual time, even inside a request that started earlier", async () => {
  const month = await closedMonth(), id = await openWindow(month);
  await f.db.query(insert, [f.ids.company, "PERIOD-1", `${month}-20`]);
  assert.equal((await f.one("select count(*)::int n from period_exception_postings where reopen_id=$1", [id])).n, 1);
  await f.db.query("update period_reopen_requests set window_ends_at=clock_timestamp()+interval '50 milliseconds' where id=$1", [id]);
  await f.db.query("select pg_sleep(0.1)");
  assert.equal((await f.one("select window_ends_at>now() earlier_start,window_ends_at<clock_timestamp() ended from period_reopen_requests where id=$1", [id])).earlier_start, true);
  await rejected(insert, [f.ids.company, "PERIOD-2", `${month}-20`]);
  assert.equal((await f.one("select count(*)::int n from period_exception_postings where reopen_id=$1", [id])).n, 1);
});

test("a closed month still refuses new, moved, removed and deleted entries but not an unrelated change", async () => {
  const month = await closedMonth(), id = await openWindow(month);
  await f.db.query(insert, [f.ids.company, "PERIOD-3", `${month}-20`]);
  await f.call("ap_period", "reclose", { id }, f.ids.owner);
  await rejected(insert, [f.ids.company, "PERIOD-4", `${month}-20`]);
  await rejected("update expense_ledger set invoice_date=invoice_date+60 where expense_number=$1", ["PERIOD-3"]);
  await rejected("update expense_ledger set deleted_at=now() where expense_number=$1", ["PERIOD-3"]);
  await rejected("delete from expense_ledger where expense_number=$1", ["PERIOD-3"]);
  await f.db.query("update expense_ledger set updated_at=now() where expense_number=$1", ["PERIOD-3"]);
});
