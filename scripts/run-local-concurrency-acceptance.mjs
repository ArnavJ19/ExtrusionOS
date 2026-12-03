import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { assertLocalAcceptanceTarget, dockerExecutable, localAcceptanceContainer, localAcceptanceProject,
  localRows, sqlLiteral as literal } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 5, "Usage: run-local-concurrency-acceptance.mjs status.private.json fixtures.private.json results.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
assert.equal(fixtures.project, localAcceptanceProject);
const report = { project: localAcceptanceProject, evidence: "real JWTs and independently blocked PostgreSQL HTTP sessions", checks: [] };
const clients = new Map();
const check = (result, label) => { if (result.error) throw new Error(`${label}: ${result.error.message}`); return result.data; };
async function client(key) {
  if (!clients.has(key)) {
    const user = fixtures.users[key];
    const value = createClient(connection.API_URL, connection.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    check(await value.auth.signInWithPassword({ email: user.email, password: user.password }), `Sign in ${key}`);
    clients.set(key, value);
  }
  return clients.get(key);
}
async function verify(name, issues, run) {
  const entry = { name, issues, status: "running" };
  try { await run(entry); entry.status = "passed"; }
  catch (error) { entry.status = "failed"; entry.message = error.message; }
  report.checks.push(entry);
  writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
}
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function holdRow(sql) {
  const child = spawn(dockerExecutable, ["exec", "-i", localAcceptanceContainer,
    "psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "", failure = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("Local lock barrier timed out.")); }, 15_000);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.stderr.on("data", (data) => { failure += data; });
    child.stdout.on("data", (data) => {
      output += data;
      if (output.includes("ACCEPTANCE_BARRIER")) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (code) => { if (!output.includes("ACCEPTANCE_BARRIER")) { clearTimeout(timer); reject(new Error(failure || `Barrier exited ${code}.`)); } });
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.stdin.write(`begin;\n${sql};\n\\echo ACCEPTANCE_BARRIER\n`);
  await ready;
  return async () => { child.stdin.end("rollback;\n\\q\n"); await exited; };
}
async function race(entry, barrierSql, functionName, calls) {
  const release = await holdRow(barrierSql);
  const pending = calls.map((run) => Promise.resolve().then(run));
  let blocked = [];
  try {
    for (let index = 0; index < 80; index++) {
      await pause(100);
      blocked = localRows(`select pid,wait_event_type,wait_event,pg_blocking_pids(pid) as blockers from pg_stat_activity
        where pid<>pg_backend_pid() and state='active' and wait_event_type='Lock'
        and query ilike ${literal(`%${functionName}%`)}`);
      if (blocked.length >= calls.length) break;
    }
    assert.equal(new Set(blocked.map((row) => row.pid)).size, calls.length,
      "Every concurrent HTTP request must be observed in a separate blocked PostgreSQL backend.");
    entry.independent_backends = blocked;
  } finally {
    await release();
  }
  return Promise.all(pending);
}
const owner = await client("owner_a"), accounts = await client("accounts_a");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const expectedExpenses = new Set();
async function expense(total = 100) {
  const data = check(await owner.rpc("save_manual_expense_atomic", { p_expense_id: null,
    p_payload: { expense_category: "utilities", description: `[ACCEPTANCE] Independent-session fixture ${randomUUID()}`,
      base_amount: total, tax_amount: 0, freight_amount: 0, discount_amount: 0, total_amount: total, currency: "INR", submit: true },
    p_idempotency_key: randomUUID() }), "Create expense");
  if (data.approval_status !== "approved") check(await owner.rpc("transition_expense_approval", {
    p_expense_id: data.expense_id, p_action: "approve", p_note: "Synthetic acceptance fixture approval" }), "Approve expense");
  expectedExpenses.add(data.expense_id);
  return data.expense_id;
}
const pay = (who, expenseId, amount, key = randomUUID()) => who.rpc("record_expense_payment_atomic", {
  p_expense_id: expenseId, p_payment: { amount_paid: amount, payment_date: today, payment_method: "cash" }, p_idempotency_key: key,
});
let expenseId;
await verify("independent supplier payments cannot overpay the same expense", ["EXP-04", "EXP-05", "A00"], async (entry) => {
  expenseId = await expense();
  const results = await race(entry, `select id from public.expense_ledger where id=${literal(expenseId)} for update`,
    "record_expense_payment_atomic", [() => pay(owner, expenseId, 70), () => pay(accounts, expenseId, 70)]);
  assert.equal(results.filter((result) => !result.error).length, 1);
  assert.match(results.find((result) => result.error).error.message, /exceeds the outstanding expense balance/);
  const row = localRows(`select amount_paid,balance_amount from public.expense_ledger where id=${literal(expenseId)}`)[0];
  assert.equal(Number(row.amount_paid), 70);
  assert.equal(Number(row.balance_amount), 30);
});
await verify("simultaneous supplier-payment retries post one remaining settlement", ["EXP-08", "A00"], async (entry) => {
  assert.ok(expenseId);
  const key = randomUUID();
  const results = await race(entry, `select id from public.expense_ledger where id=${literal(expenseId)} for update`,
    "record_expense_payment_atomic", [() => pay(owner, expenseId, 30, key), () => pay(accounts, expenseId, 30, key)]);
  results.forEach((result) => check(result, "Concurrent payment retry"));
  assert.equal(results[0].data.payment_id, results[1].data.payment_id);
  assert.equal(results.filter((result) => result.data.idempotent_replay).length, 1);
  const row = localRows(`select amount_paid,balance_amount from public.expense_ledger where id=${literal(expenseId)}`)[0];
  assert.equal(Number(row.amount_paid), 100);
  assert.equal(Number(row.balance_amount), 0);
  assert.equal(localRows(`select count(*)::int as count from public.expense_payments where expense_ledger_id=${literal(expenseId)} and status='posted'`)[0].count, 2);
});
await verify("concurrent supplier-payment key reuse rejects a different amount", ["EXP-08", "A00"], async (entry) => {
  const target = await expense(), key = randomUUID();
  const results = await race(entry, `select id from public.expense_ledger where id=${literal(target)} for update`,
    "record_expense_payment_atomic", [() => pay(owner, target, 25, key), () => pay(accounts, target, 35, key)]);
  assert.equal(results.filter((result) => !result.error).length, 1);
  assert.match(results.find((result) => result.error).error.message, /different supplier payment/);
  const amount = Number(localRows(`select amount_paid from public.expense_ledger where id=${literal(target)}`)[0].amount_paid);
  assert.ok([25, 35].includes(amount));
});

const directArgs = (key = randomUUID(), notes = "[ACCEPTANCE] Concurrent direct order") => ({
  p_order: { customer_id: fixtures.masters.customerA, order_date: today, priority: "normal", notes },
  p_items: [{ profile_id: fixtures.masters.profileA, quantity_pieces: 200, length_per_piece_m: 6,
    expected_section_weight_kg_per_m: 1, net_rate: 250, gst_percent: 18, hsn_code: "760421", finishing_type: "mill_finish" }],
  p_idempotency_key: key,
});
const customerBarrier = `select id from public.customers where id=${literal(fixtures.masters.customerA)} for update`;
await verify("simultaneous direct orders retain unique numbers and complete priced lines", ["R08", "BL-03", "A00"], async (entry) => {
  const operators = await Promise.all(["owner_a", "admin_a", "sales_manager_a", "sales_a"].map(client));
  const results = await race(entry, customerBarrier, "create_direct_order_atomic", operators.map((who) => () => who.rpc("create_direct_order_atomic", directArgs())));
  const ids = results.map((result) => check(result, "Concurrent direct order"));
  assert.equal(new Set(ids).size, 4);
  const rows = localRows(`select id,order_number,manufacturing_weight_kg from public.orders where id in (${ids.map(literal).join(",")})`);
  assert.equal(new Set(rows.map((row) => row.order_number)).size, 4);
  assert.ok(rows.every((row) => Number(row.manufacturing_weight_kg) === 1200));
  assert.equal(localRows(`select count(*)::int as count from public.order_items where order_id in (${ids.map(literal).join(",")})`)[0].count, 4);
});
await verify("concurrent direct-order retries return the same committed order", ["R08", "A00"], async (entry) => {
  const args = directArgs(), admin = await client("admin_a");
  const results = await race(entry, customerBarrier, "create_direct_order_atomic", [() => owner.rpc("create_direct_order_atomic", args), () => admin.rpc("create_direct_order_atomic", args)]);
  results.forEach((result) => check(result, "Concurrent order retry"));
  assert.equal(results[0].data, results[1].data);
});
await verify("a concurrently reused direct-order key cannot acknowledge changed details", ["R08", "A00"], async (entry) => {
  const key = randomUUID(), admin = await client("admin_a");
  const results = await race(entry, customerBarrier, "create_direct_order_atomic", [
    () => owner.rpc("create_direct_order_atomic", directArgs(key, "[ACCEPTANCE] First concurrent request")),
    () => admin.rpc("create_direct_order_atomic", directArgs(key, "[ACCEPTANCE] Conflicting concurrent request")),
  ]);
  assert.equal(results.filter((result) => !result.error).length, 1);
  assert.match(results.find((result) => result.error).error.message, /different.*order|different.*details|retry key/i);
});
for (const [key, user] of Object.entries(fixtures.users)) {
  await verify(`${key}: financial expense detail stays finance-only and company-scoped`, ["SEC-02", "A00"], async () => {
    const who = await client(key);
    const rows = check(await who.from("expense_ledger_authorized").select("id,company_id,total_amount"), "Authorized expense read");
    assert.ok(rows.every((row) => row.company_id === user.companyId));
    if (!user.active || !["owner", "admin", "accounts"].includes(user.role)) assert.equal(rows.length, 0);
    if (["owner_a", "admin_a", "accounts_a"].includes(key)) {
      const actualIds = new Set(rows.map((row) => row.id));
      assert.equal(expectedExpenses.size, 2);
      assert.ok([...expectedExpenses].every((id) => actualIds.has(id)));
    }
  });
}
report.status = report.checks.some((entry) => entry.status === "failed") ? "failed" : "passed";
writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ status: report.status, passed: report.checks.filter((entry) => entry.status === "passed").length,
  failed: report.checks.filter((entry) => entry.status === "failed"), full_acceptance: false }, null, 2));
if (report.status !== "passed") process.exitCode = 1;
