import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { createFinanceFixture, ids as i, istDay, sha256, upiReference } from "../scripts/lib/fs-finance-fixture.mjs";
import { buildTallyExport } from "../lib/integrations/tally-xml.ts";
import { invoiceUpiUri } from "../lib/financials/upi.ts";
import { invoicePaymentLink, validateInvoicePaymentToken } from "../lib/financials/payment-link.ts";
import { parseTallyTrialBalance } from "../lib/financials/trial-balance.ts";
import { parseBankFeed, synchronizeBankFeed } from "../lib/financials/bank-feed.ts";

const require = createRequire(import.meta.url);

test("the deployed cron runs the bank feed after authentication", async () => {
  const Module = require("node:module");
  const cron = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons;
  const schedule = cron.find(entry => entry.path === "/api/cron/morning").path.split("/").at(-1);
  const secret = "cron-finance-fixture-secret";
  let feedRuns = 0;
  let webhookRuns = 0;
  let failFeed = false;
  const dependencies = {
    "next/server": { NextResponse: Response },
    "@/lib/communications/email": { sendEmail: async () => ({}) },
    "@/lib/intelligence/brief-delivery": { deliverOwnerBriefs: async () => ({ sent: 0 }) },
    "@/lib/customer-service/webhooks": { deliverCustomerWebhooks: async () => {
      webhookRuns++;
      return { errors: 0 };
    } },
    "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async () => ({ data: { runs: [] } }) }) },
    "@/lib/financials/bank-feed": { synchronizeBankFeed: async () => {
      feedRuns++;
      if (failFeed) throw new Error("Fixture bank unavailable");
      return { state: "imported", newLines: 2 };
    } },
    "@/lib/jobs/cron-auth": require("../lib/jobs/cron-auth.ts"),
    "@/lib/jobs/registry": require("../lib/jobs/registry.ts"),
    "@/lib/observability/log": { logEvent: () => {} },
  };
  const path = fileURLToPath(new URL("../app/api/cron/[schedule]/route.ts", import.meta.url));
  const route = new Module(path);
  route.require = name => dependencies[name] ?? require(name);
  route._compile(transformSync(readFileSync(path, "utf8"), { loader: "ts", format: "cjs" }).code, path);
  const { GET } = route.exports;

  const previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = secret;
  const run = (slot, headers = {}) => GET(new Request("http://localhost/api/cron/" + slot, { headers }),
    { params: Promise.resolve({ schedule: slot }) });
  const authorized = { authorization: `Bearer ${secret}` };
  try {
    assert.equal((await run(schedule)).status, 401);
    assert.equal((await run("nightly", authorized)).status, 200);
    assert.deepEqual([feedRuns, webhookRuns], [0, 0]);
    const response = await run(schedule, authorized);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).bankFeed, { state: "imported", newLines: 2 });
    failFeed = true;
    assert.equal((await run("hourly", authorized)).status, 207);
    assert.deepEqual([feedRuns, webhookRuns], [2, 2]);
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  }
});

test("UPI links, bank feed validation and Tally CSV keep their references and paise", async () => {
  const ref = upiReference(i.inv2);
  const uri = invoiceUpiUri({ upi_id: "finance-fixture@bank", payee_name: "Metal & Co", reference: ref, invoice_number: "INV/50", balance: 15.03 });
  const params = new URL(uri).searchParams;
  assert.equal(params.get("am"), "15.03");
  assert.equal(params.get("tr"), ref);
  assert.equal(params.get("pn"), "Metal & Co");
  const secret = "a".repeat(32);
  const link = invoicePaymentLink(i.inv2, "https://finances.example", secret);
  assert.equal(validateInvoicePaymentToken(new URL(link).pathname.split("/").at(-1), secret), i.inv2);
  assert.equal(validateInvoicePaymentToken(new URL(link.replace(i.inv2, i.inv1)).pathname.split("/").at(-1), secret), null);

  assert.deepEqual(parseTallyTrialBalance('Ledger,Closing Debit,Closing Credit\n"Demo, Ltd","1,02,300.50",0\nAdvance,,150\nGrand Total,,\n'), {
    "demo, ltd": 102300.5, advance: -150,
  });
  assert.deepEqual(parseTallyTrialBalance("Particulars,Closing Balance\nAdvance,10.20 Cr\nBuyer,100 Dr"), { advance: -10.2, buyer: 100 });
  assert.throws(() => parseTallyTrialBalance("Ledger,Closing Balance\nBuyer,100\nbuyer,100"), /duplicate/);
  assert.throws(() => parseTallyTrialBalance("Ledger,Opening Balance\nBuyer,100"), /Closing/);

  const csv = `Date,Narration,Reference,Credit,Debit\n${istDay(-1)},UPI ${ref},930000000002,20000,\n`;
  assert.equal(parseBankFeed(csv)[0].credit, "20000.00");
  assert.throws(() => parseBankFeed(csv.replace(istDay(-1), "not-a-date")), /valid transactions/);
  const calls = [];
  const result = await synchronizeBankFeed({ rpc: async (name, data) => { calls.push({ name, data }); return { data: { new_lines: 1 }, error: null }; } }, {
    FINANCE_BANK_FEED_URL: "https://bank.example/statement",
    FINANCE_BANK_FEED_TOKEN: "fixture-token",
    FINANCE_BANK_FEED_COMPANY_ID: i.company,
    FINANCE_BANK_FEED_ACTOR_ID: i.accounts,
    FINANCE_BANK_FEED_ACCOUNT: "Fixture account",
  }, async (url, options) => {
    assert.equal(url.origin, "https://bank.example");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer fixture-token");
    return new Response(csv, { headers: { "content-type": "text/csv", "x-closing-balance": "120000.10" } });
  });
  assert.equal(result.state, "imported");
  assert.equal(calls[0].data.p_payload.closing_balance, 120000.1);
  assert.equal(calls[0].data.p_payload.file_fingerprint, sha256(csv));
});

test("collection promise and referenced bank credit flow into the 13-week forecast", async () => {
  const f = await createFinanceFixture();
  try {
    await f.merchant();
    await f.promise();
    await f.promise({ invoice: i.inv1, amount: 8000, days: 2, disputed: 2000 });
    const read = () => f.finance("fs_finance_collections", "collection_queue", { mode: "all" });
    const queue = await read();
    const broken = queue.rows.find(row => row.id === i.inv2);
    assert.equal(broken.state, "Broken promise");
    assert.equal(broken.reference, upiReference(i.inv2));
    assert.equal(queue.rows.find(row => row.id === i.inv1).state, "Disputed");
    const order = await f.order({ kg: 100, customer: i.customer2 });
    await f.seed("insert into customer_credit_limits(company_id, customer_id, credit_limit, credit_days, reason, set_by) values($1,$2,1000000,30,'Active credit limit fixture',$3)",
      [i.company, i.customer2, i.owner]);
    const dispatch = f.next();
    await f.seed("insert into dispatches(id, company_id, order_id, dispatch_number, dispatch_date, delivery_status) values($1,$2,$3,'UNPRICED-FS21',current_date,'pending')",
      [dispatch, i.company, order.order]);
    await assert.rejects(f.raw("update dispatches set delivery_status='dispatched' where id=$1", [dispatch]), /packed weight and price/);
    await assert.rejects(f.finance("fs_finance_collections", "collection_queue", {}, i.sales));
    await f.finance("fs_finance_collections", "collection_terms", {
      invoice_id: i.inv2, interest_apr: 12, msme_deadline: istDay(-1), note: "Fixture invoice terms confirmed",
    }, i.owner);
    assert.equal((await f.finance("fs_finance_collections", "collection_queue", { mode: "msme" })).total_count, 1);

    const stmt = await f.statement();
    assert.equal(stmt.exact, 1);
    assert.equal((await f.statement()).already_imported, true);
    const proposals = await f.finance("ap_proposals", "list", { type: "bank.receipt_match" });
    const proposal = proposals.rows.find(row => row.payload?.allocations?.[0].invoice_id === i.inv2);
    assert.ok(proposal);
    assert.equal(Number(proposal.confidence), 0.99);
    await f.bank("record_balance", { statement_id: stmt.statement_id, balance: 120000 });
    await f.finance("ap_cash_forecast", "save_minimum", { minimum_balance: 160000 });
    const forecast = await f.finance("ap_cash_forecast", "forecast", { weeks: 13 });
    assert.equal(forecast.weeks.length, 13);
    assert.match(forecast.basis, /disputed amounts excluded.*matched bills awaiting payment approval/);
    assert.equal(forecast.bank_account_label, "Operating account");
    assert.equal(Number(forecast.opening_balance), 120000);
    assert.equal(forecast.balance_as_of, istDay(-1));
    assert.ok(forecast.first_week_below_minimum);
    const items = forecast.weeks.flatMap(week => week.items);
    assert.equal(items.filter(x => x.ref_id === i.inv1).reduce((s, x) => s + Number(x.amount), 0), 8000);
    assert.equal(items.filter(x => x.ref_id === i.inv2).reduce((s, x) => s + Number(x.amount), 0), 20000);
    const accepted = await f.finance("ap_proposals", "decide", { id: proposal.id, decision: "accept" });
    assert.equal(accepted.state, "accepted");
    assert.equal(Number((await f.one("select balance_due from invoices where id=$1", [i.inv2])).balance_due), 0);
    assert.deepEqual(await f.asUser("select * from public.fs_invoice_payment_details($1)", [i.inv2], i.accounts), []);
    const afterReceipt = await f.finance("ap_cash_forecast", "forecast", { weeks: 13 });
    assert.equal(afterReceipt.weeks.flatMap(week => week.items).some(x => x.ref_id === i.inv2), false);
  } finally { await f.close(); }
});

test("requisition, weighbridge and monetary approval preserve an exact supplier bill through payment and export", async () => {
  const f = await createFinanceFixture();
  try {
    const po = await f.scrapOrder();
    assert.equal((await f.finance("fs_finance_purchasing", "comparison_order", { request_id: po.request }, i.owner)).order_id, po.order);
    const receipt = f.receiptInput(po);
    const { weighbridge, ...unweighed } = receipt;
    await assert.rejects(f.purchase("receipt.record", unweighed, i.inventory), /weighbridge/);
    await assert.rejects(f.purchase("receipt.record", { ...receipt, lines: [{ ...receipt.lines[0], accepted_quantity: 485, rejected_quantity: 15 }] }, i.inventory), /moisture/);
    const grn = await f.purchase("receipt.record", receipt, i.inventory);
    assert.equal((await f.purchase("receipt.record", receipt, i.inventory)).id, grn.id);
    await assert.rejects(f.purchase("receipt.record", { ...receipt, weighbridge: { ...weighbridge, ticket: "WB-OTHER" } }, i.inventory), /different weighbridge/);
    const { bill, source } = await f.draftBill(po, { rate: 121 });
    assert.equal(bill.match_status, "unmatched");
    const review = await f.finance("fs_finance_purchasing", "match_review", { bill_id: bill.id }, i.admin);
    assert.equal(review.can_approve, true);
    await assert.rejects(f.finance("fs_finance_purchasing", "approve_match", {
      bill_id: bill.id, fingerprint: review.fingerprint, reason: "Supplier freight rechecked independently",
    }, i.owner), /separate approver/);
    await f.finance("fs_finance_purchasing", "approve_match", {
      bill_id: bill.id, fingerprint: review.fingerprint, reason: "Independent review confirmed revised supplier rate",
    }, i.admin);
    assert.equal((await f.purchase("bill.match", { bill_id: bill.id }, i.accounts)).match_status, "matched");
    const posted = await f.purchase("bill.post", { bill_id: bill.id, ...source }, i.accounts);
    await f.finance("fs_finance_purchasing", "tax_review", { bill_id: bill.id, tds_review: true, tcs_review: false, note: "Review classification with purchase invoice." });
    async function forecastBill() {
      const forecast = await f.finance("ap_cash_forecast", "forecast", { weeks: 13 });
      return forecast.weeks.flatMap(week => week.items).find(item => item.ref_id === posted.expense_ledger_id);
    }
    const pending = await forecastBill();
    assert.match(pending.basis, /awaiting payment approval/);
    await f.postSupplierPayment(posted.expense_ledger_id);
    assert.equal(Math.round((await forecastBill()).amount * 100), Math.round(pending.amount * 100) - 1500000);
    const trace = await f.finance("fs_finance_purchasing", "purchase_trace", { order_id: po.order });
    assert.equal(trace.receipts[0].ticket, "WB-00128");
    assert.equal(trace.bills[0].tds_review, true);
    assert.equal(Number(trace.bills[0].amount_paid), 15000);
    const storesTrace = await f.finance("fs_finance_purchasing", "purchase_trace", { order_id: po.order }, i.inventory);
    assert.equal(storesTrace.receipts[0].ticket, "WB-00128");
    for (const field of ["expense_ledger_id", "amount_paid", "credited_amount", "balance_amount", "note", "tds_review", "tcs_review"]) {
      assert.equal(storesTrace.bills[0][field], null, field);
    }
    const vendorLedger = await f.finance("fs_finance_purchasing", "vendor_ledger", { vendor_id: i.vendor });
    assert.equal(vendorLedger.rows[0].id, posted.expense_ledger_id);
    assert.equal(Number(vendorLedger.rows[0].amount_paid), 15000);

    await f.tally("save_mapping", { kind: "bank", ledger_name: "Operating Bank" });
    const period = { from: istDay(-1), to: istDay(-1), kinds: ["payment"] };
    const sourceData = await f.tally("vouchers_data", period);
    assert.equal(sourceData.vouchers.length, 1);
    const file = buildTallyExport(sourceData.company.name, sourceData.vouchers, sourceData.mappings);
    assert.match(file.xml, /VCHTYPE="Payment"/);
    assert.match(file.xml, /<AMOUNT>-15000.00<\/AMOUNT>/);
    assert.match(file.xml, /<AMOUNT>15000.00<\/AMOUNT>/);
    const voucher = file.exported[0];
    const record = { ...period, file_sha256: sha256(file.xml), vouchers: [{ kind: voucher.kind, id: voucher.id, source_version: voucher.source_version }] };
    await assert.rejects(f.tally("record_export", { ...record, vouchers: [{ ...record.vouchers[0], source_version: "changed" }] }), /voucher changed/);
    await f.tally("record_export", record);
    await assert.rejects(f.tally("record_export", record), /already exported/);
    assert.equal((await f.tally("vouchers_data", period)).vouchers.length, 0);

    const stmt = await f.statement({ key: "Outgoing supplier EFT", rows: [{
      line_no: 2, txn_date: istDay(-1), narration: "NEFT supplier settlement", reference: "930000000015", debit: "15000.00", credit: null,
    }] });
    assert.equal(stmt.new_lines, 1);
    const debit = (await f.bank("bank_debits", {})).rows[0];
    assert.equal(debit.candidates[0].id, voucher.id);
    await f.bank("match_debit", { line_id: debit.id, payment_id: debit.candidates[0].id });
    assert.equal((await f.bank("bank_debits", {})).total_count, 0);
  } finally { await f.close(); }
});

test("Tally differences, new bank debits and an IRN requirement block the accounting lock", async () => {
  const f = await createFinanceFixture();
  try {
    const period = { month: "2026-10" }, day = "2026-10-31";
    const readClose = () => f.finance("ap_accounts", "close_checklist", period, i.owner);
    const invoice = await f.one("select id from invoices where id=$1", [i.inv1]);
    assert.ok(invoice);
    const { dispatch, invoice: dispatchInvoice } = await f.invoice({ kg: 100, status: "draft" });
    await f.seed("update dispatches set dispatch_date='2026-10-31', actual_dispatched_at='2026-10-31 10:00:00+05:30' where id=$1", [dispatch]);
    async function unbilled() {
      return (await readClose()).items.find(item => item.kind === "unbilled")?.versions.some(version => version[0] === dispatch) ?? false;
    }
    await f.seed("update invoices set issued_at=null, invoice_date=$2 where id=$1", [dispatchInvoice, day]);
    assert.equal(await unbilled(), true, "a draft does not bill the dispatch");
    await f.seed("update invoices set status='generated', invoice_date='2026-11-01' where id=$1", [dispatchInvoice]);
    assert.equal(await unbilled(), true, "a later invoice does not bill this period's dispatch");
    await f.seed("update invoices set invoice_date=$2, deleted_at=now() where id=$1", [dispatchInvoice, day]);
    assert.equal(await unbilled(), true, "a deleted invoice does not bill the dispatch");
    await f.seed("update invoices set deleted_at=null where id=$1", [dispatchInvoice]);
    assert.equal(await unbilled(), false, "an issued invoice within the period clears the dispatch");

    const advance = f.next();
    await f.seed(`insert into customer_on_account_credits(id, company_id, customer_id, source, payment_method, reference, received_on, amount, created_by)
      values($1,$2,$3,'receipt','bank_transfer','OCT-ADVANCE',$4,100,$5)`, [advance, i.company, i.customer2, day, i.accounts]);
    await f.tally("save_mapping", { kind: "bank", ledger_name: "Operating Bank" });
    const advancePeriod = { from: day, to: day, kinds: ["on_account"] };
    const vouchers = await f.tally("vouchers_data", advancePeriod);
    const xml = buildTallyExport(vouchers.company.name, vouchers.vouchers, vouchers.mappings);
    assert.deepEqual(xml.exported.map(voucher => voucher.id), [advance]);
    await f.tally("record_export", { ...advancePeriod, file_sha256: sha256(xml.xml), vouchers: xml.exported.map(({ id, kind, source_version }) => ({ id, kind, source_version })) });
    await f.finance("ap_cash", "apply_on_account", { credit_id: advance, key: f.next(), allocations: [{ invoice_id: i.inv2, amount: 100 }] });
    assert.equal((await f.one("select status from customer_on_account_credits where id=$1", [advance])).status, "applied");
    async function hasChangedAdvance() {
      return (await readClose()).items.find(item => item.kind === "tally_changed")?.versions.some(version => version[1] === advance) ?? false;
    }
    assert.equal(await hasChangedAdvance(), false, "the same cash voucher remains valid after allocation");
    await f.seed("update customer_on_account_credits set amount=110, applied_amount=110 where id=$1", [advance]);
    assert.equal(await hasChangedAdvance(), true, "a change to the actual cash voucher still blocks close");

    await f.seed("update invoices set invoice_date=$2, issued_at=now(), customer_snapshot=jsonb_build_object('gst_number', '27ABCDE1234F1Z0') where id=$1", [i.inv1, "2026-10-16"]);
    await f.seed("insert into einvoice_settings(company_id, applicable, applicable_from, confirmed_by, reason) values($1,true,'2026-10-01',$2,'Confirmed for fixture')", [i.company, i.owner]);
    await f.statement({ date: day, key: "Close outgoing statement", rows: [{
      line_no: 4, txn_date: day, narration: "Unclassified debit", reference: "887000000002", debit: "150.00", credit: null,
    }] });
    await f.tally("save_mapping", { kind: "customer", entity_id: i.customer2, ledger_name: "Sharma Fabricators" });
    await f.finance("fs_finance_tally", "import_trial", { period_end: day, file_sha256: sha256("mismatch"), balances: { "sharma fabricators": 1 } });
    const check = await readClose();
    for (const kind of ["einvoice", "bank_debit", "tally", "tally_trial"]) {
      assert.ok(check.items.find(x => x.kind === kind)?.count, kind);
    }
    assert.equal((await f.finance("fs_finance_tally", "reconciliation", { period_end: day })).rows[0].state, "Difference");
    await assert.rejects(f.finance("ap_period", "close_month", { ...period, reason: "Trying to close after reviewing items" }, i.owner), /blockers/);
    const exc = await f.finance("ap_accounts", "request_close_exception", { ...period, fingerprint: check.fingerprint, reason: "Document the remaining reconciliation items" }, i.accounts);
    await f.finance("ap_accounts", "decide_close_exception", { id: exc.id, decision: "approve", reason: "Independent review of open controls" }, i.admin);
    await f.finance("fs_finance_tally", "import_trial", { period_end: day, file_sha256: sha256("revised"), balances: { "sharma fabricators": 2 } });
    assert.notEqual((await readClose()).fingerprint, check.fingerprint);
    await assert.rejects(f.finance("ap_period", "close_month", { ...period, reason: "Earlier exception must be refused" }, i.owner), /blockers/);
    const fresh = await f.finance("ap_accounts", "request_close_exception", { ...period,
      fingerprint: (await readClose()).fingerprint, reason: "Document the changed trial balance differences" }, i.accounts);
    await f.finance("ap_accounts", "decide_close_exception", { id: fresh.id, decision: "approve", reason: "Independent review of revised records" }, i.admin);
    const locked = await f.finance("ap_period", "close_month", { ...period, reason: "Close after approved review of current blockers" }, i.owner);
    assert.equal(locked.locked_through, day);
    const closedCheck = await readClose();
    assert.equal(closedCheck.locked_through, day);
    assert.equal(closedCheck.blocking_count, 0);
    await assert.rejects(f.finance("ap_accounts", "request_close_exception", { ...period,
      fingerprint: closedCheck.fingerprint, reason: "A locked month cannot receive a new exception" }, i.accounts), /No blockers need an exception/);
  } finally { await f.close(); }
});
