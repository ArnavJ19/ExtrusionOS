import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { buildInvoiceItems } from "../lib/pcda/invoice.ts";
import { assertLocalAcceptanceTarget, localAcceptanceProject, localRows, localSql, sqlLiteral as literal } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 5, "Usage: run-local-reservation-invoice-acceptance.mjs status.private.json fixtures.private.json results.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
assert.equal(fixtures.project, localAcceptanceProject);
const report = { project: localAcceptanceProject, evidence: "real Auth/REST reservation, dispatch, cancellation, retained invoice and return settlement", checks: [] };
const run = { id: randomUUID(), status: "running" };
(fixtures.reservationAcceptanceRuns ??= []).push(run);
const save = () => {
  writeFileSync(process.argv[3], JSON.stringify(fixtures, null, 2) + "\n");
  writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
  writeFileSync(join(dirname(process.argv[4]), `reservation-invoice-${run.id}.json`), JSON.stringify(report, null, 2) + "\n");
};
const check = (result, label) => { if (result.error) throw new Error(`${label}: ${result.error.message}`); return result.data; };
async function verify(name, issues, callback) {
  try { await callback(); report.checks.push({ name, issues, status: "passed" }); }
  catch (error) { report.checks.push({ name, issues, status: "failed", message: error.message }); save(); throw error; }
  save();
}
const owner = createClient(connection.API_URL, connection.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const accounts = createClient(connection.API_URL, connection.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
for (const [who, key] of [[owner, "owner_a"], [accounts, "accounts_a"]]) {
  const user = fixtures.users[key];
  check(await who.auth.signInWithPassword({ email: user.email, password: user.password }), `Sign in ${key}`);
}
const company = fixtures.companies.A, customer = fixtures.masters.customerA, profile = fixtures.masters.profileA;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const stock = () => localRows(`select total_weight_kg,length_m,quantity_pieces,status from public.profile_stock_batches where id=${literal(run.stockId)}`)[0];
const invoice = () => localRows(`select subtotal,tax_total,grand_total,amount_paid,credited_amount,balance_due,customer_credit_due,status from public.invoices where id=${literal(run.invoiceId)}`)[0];
const receipt = (amount, method, key = randomUUID()) => ({ p_invoice_id: run.invoiceId,
  p_payment: { amount, payment_date: today, payment_method: method, idempotency_key: key, notes: "[ACCEPTANCE] Synthetic settlement" } });
try {
  await verify("create a real priced order and an explicitly synthetic opening stock lot", ["R08", "A00"], async () => {
    run.orderId = check(await owner.rpc("create_direct_order_atomic", { p_order: { customer_id: customer, order_date: today, priority: "normal", notes: `[ACCEPTANCE] Reservation workflow ${run.id}` },
      p_items: [{ profile_id: profile, quantity_pieces: 200, length_per_piece_m: 6, expected_section_weight_kg_per_m: 1,
        net_rate: 250, gst_percent: 18, hsn_code: "760421", finishing_type: "mill_finish" }], p_idempotency_key: randomUUID() }), "Create priced order");
    run.orderLineId = localRows(`select id from public.order_items where order_id=${literal(run.orderId)}`)[0].id;
    const batch = check(await owner.from("profile_stock_batches").insert({ company_id: company, profile_id: profile, finish: "mill_finish",
      length_m: 1200, quantity_pieces: 200, total_weight_kg: 1200, bundle_number: `ACC-${run.id}`, status: "available" }).select("id").single(), "Create synthetic opening stock");
    run.stockId = batch.id;
  });
  await verify("reserve exact kg, metres and whole pieces through authenticated RLS", ["R05", "A09"], async () => {
    run.reservationId = check(await owner.from("profile_stock_reservations").insert({ company_id: company, profile_stock_batch_id: run.stockId,
      profile_id: profile, order_id: run.orderId, reserved_weight_kg: 600, reserved_length_m: 600, reserved_pieces: 100,
      status: "active", created_by: fixtures.users.owner_a.id, notes: "[ACCEPTANCE] Exact opening-stock hold" }).select("id").single(), "Reserve stock").id;
    const row = localRows(`select initial_reserved_weight_kg,initial_reserved_length_m,initial_reserved_pieces from public.profile_stock_reservations where id=${literal(run.reservationId)}`)[0];
    assert.equal(Number(row.initial_reserved_weight_kg), 600);
    assert.equal(Number(row.initial_reserved_length_m), 600);
    assert.equal(row.initial_reserved_pieces, 100);
  });
  await verify("activate one measured partial dispatch and debit its exact reservation once", ["R01", "R04", "C02", "R08"], async () => {
    const bundle = `ACC-SHIP-${run.id}`;
    const vehicle = "MH00AC0001";
    const packedGross = 310;
    run.dispatchId = check(await owner.rpc("save_ready_dispatch_atomic", { p_dispatch_id: null,
      p_dispatch: { order_id: run.orderId, dispatch_date: today, number_of_bundles: 1, total_weight_kg: 300, total_tare_weight_kg: 10,
        transporter_name: "[ACCEPTANCE] Synthetic transport", vehicle_number: vehicle, remarks: `[ACCEPTANCE] ${run.id}` },
      p_items: [{ source_kind: "reservation", source_record_id: run.orderId, source_line_id: run.reservationId, reservation_id: run.reservationId,
        profile_stock_batch_id: run.stockId, profile_id: profile, order_item_id: run.orderLineId, finishing_type: "mill_finish",
        bundle_number: bundle, gross_weight_kg: packedGross, tare_weight_kg: 10, number_of_pieces: 50, net_length_m: 300,
        net_rate: 250, gst_percent: 18, hsn_code: "760421" }] }), "Approve measured dispatch manifest");
    assert.equal(Number(stock().total_weight_kg), 1200);
    check(await owner.rpc("scan_dispatch_bundle", { p_dispatch: run.dispatchId, p_code: bundle }), "Scan packed bundle");
    check(await owner.rpc("approve_metal_tolerance", { p_request: randomUUID(), p_stage: "dispatch", p_kg: 0, p_percent: 0,
      p_reference: "[ACCEPTANCE] Synthetic exact-match dispatch policy" }), "Record synthetic dispatch policy");
    localSql(`insert into public.weighing_sessions(company_id,session_number,vehicle_registration,movement_kind,dispatch_id,instrument_ref,
      calibration_valid_until,tolerance_kg,status,net_kg,opened_by,finalized_by,finalized_at)
      values(${literal(company)},${literal(`ACC-WEIGH-${run.id}`)},${literal(vehicle)},'dispatch',${literal(run.dispatchId)},
        '[ACCEPTANCE] Synthetic bridge',${literal(today)},0,'finalized',${packedGross},
        ${literal(fixtures.users.owner_a.id)},${literal(fixtures.users.owner_a.id)},clock_timestamp());`);
    check(await owner.rpc("transition_dispatch_delivery_atomic", { p_dispatch_id: run.dispatchId, p_status: "dispatched" }), "Release and post dispatch");
    assert.deepEqual(stock(), { total_weight_kg: 900, length_m: 900, quantity_pieces: 150, status: "reserved" });
    const posted = localRows(`select consumed_weight_kg,consumed_length_m,consumed_pieces from public.profile_stock_consumptions where dispatch_id=${literal(run.dispatchId)}`);
    assert.deepEqual(posted, [{ consumed_weight_kg: 300, consumed_length_m: 300, consumed_pieces: 50 }]);
  });
  await verify("real dispatch reader reports the remaining 300 kg hold before cancellation", ["R05", "R09"], async () => {
    const data = check(await owner.rpc("get_dispatch_reservation_ledger_page", { p_dispatch_id: run.dispatchId, p_page: 1 }), "Dispatch ledger");
    assert.equal(data.order_id, run.orderId);
    assert.equal(data.ledger.summary.open_weight_kg, 300);
    assert.equal(data.ledger.summary.consumed_weight_kg, 300);
    assert.equal(data.ledger.summary.released_weight_kg, 0);
  });
  await verify("record delivery with a real company-scoped proof file", ["A00", "R11"], async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("SYNTHETIC LOCAL ACCEPTANCE - PROOF OF DELIVERY");
    const attachment = { p_request: randomUUID(), p_entity_type: "dispatch", p_entity_id: run.dispatchId,
      p_document_type: "proof_of_delivery", p_file_name: "acceptance-proof.pdf", p_notes: "[ACCEPTANCE] Synthetic local proof" };
    const { path } = check(await owner.rpc("technical_document_attachment", { p_operation: "prepare", ...attachment }), "Prepare delivery proof");
    check(await owner.storage.from("documents").upload(path, await pdf.save(), { contentType: "application/pdf" }), "Upload synthetic delivery proof");
    check(await owner.rpc("technical_document_attachment", { p_operation: "register", ...attachment }), "Register delivery proof");
    const invalid = await owner.rpc("transition_dispatch_delivery_atomic", { p_dispatch_id: run.dispatchId, p_status: "delivered",
      p_proof_of_delivery_url: `${company}/dispatches/${run.dispatchId}/unregistered.pdf`, p_remarks: "[ACCEPTANCE] Invalid proof must reject" });
    assert.equal(invalid.error?.code, "23514");
    assert.match(invalid.error.message, /durable file/);
    check(await owner.rpc("transition_dispatch_delivery_atomic", { p_dispatch_id: run.dispatchId, p_status: "delivered",
      p_proof_of_delivery_url: path, p_remarks: "[ACCEPTANCE] Synthetic delivery confirmed" }), "Confirm delivery");
    assert.equal(localRows(`select delivery_status from public.dispatches where id=${literal(run.dispatchId)}`)[0].delivery_status, "delivered");
  });
  await verify("cancel only the unfulfilled remainder without manufacturing a stock return", ["R10", "R09"], async () => {
    const before = stock();
    check(await owner.from("orders").update({ current_stage: "cancelled" }).eq("id", run.orderId).select("id").single(), "Cancel unfulfilled remainder");
    assert.deepEqual(stock(), before);
    const data = check(await owner.rpc("get_dispatch_reservation_ledger_page", { p_dispatch_id: run.dispatchId, p_page: 1 }), "Released dispatch ledger");
    assert.equal(data.ledger.summary.open_weight_kg, 0);
    assert.equal(data.ledger.summary.consumed_weight_kg, 300);
    assert.equal(data.ledger.summary.released_weight_kg, 300);
  });
  await verify("internal posted-consumption replay after cancellation preserves every physical quantity", ["R04", "R10"], async () => {
    const before = stock();
    localSql(`select private.consume_dispatch_reservations(${literal(run.dispatchId)});`);
    assert.deepEqual(stock(), before);
    assert.equal(localRows(`select count(*)::int as count from public.profile_stock_consumptions where dispatch_id=${literal(run.dispatchId)}`)[0].count, 1);
  });
  await verify("invoice the retained delivered shipment after cancellation with immutable line pricing", ["R11", "R08", "A00"], async () => {
    check(await owner.from("companies").update({ gst_number: "27AAAAA0000A1Z5", gst_state_code: "27" }).eq("id", company), "Set synthetic supplier tax fixture");
    const packing = localRows(`select * from public.packing_list_items where dispatch_id=${literal(run.dispatchId)}`);
    const items = buildInvoiceItems(packing, randomUUID(), company);
    run.invoiceId = check(await owner.rpc("save_invoice_atomic", { p_invoice_id: null,
      p_invoice: { customer_id: customer, order_id: run.orderId, dispatch_id: run.dispatchId, invoice_date: today,
        place_of_supply_state_code: "27", status: "generated" }, p_items: items, p_replace_items: true }), "Invoice retained shipment");
    const row = invoice();
    assert.equal(Number(row.subtotal), 75000);
    assert.equal(Number(row.tax_total), 13500);
    assert.equal(Number(row.grand_total), 88500);
    assert.equal(Number(row.balance_due), 88500);
  });
  await verify("post a cash receipt and a separately identified non-cash adjustment", ["R02", "R06", "AR-03"], async () => {
    run.receiptArgs = receipt(20000, "cash");
    run.receiptId = check(await accounts.rpc("record_payment_atomic", run.receiptArgs), "Post receipt").payment_id;
    run.adjustmentId = check(await accounts.rpc("record_payment_atomic", receipt(10000, "credit_note")), "Post non-cash adjustment").payment_id;
    assert.equal(Number(invoice().amount_paid), 30000);
  });
  await verify("a recorded return leaves stock unchanged until a physical receipt exists", ["R10", "R06"], async () => {
    const before = stock();
    check(await owner.rpc("transition_dispatch_delivery_atomic", { p_dispatch_id: run.dispatchId, p_status: "returned",
      p_proof_of_delivery_url: null, p_remarks: "[ACCEPTANCE] Entire synthetic dispatch returned; physical receipt remains separate" }), "Record return status");
    assert.deepEqual(stock(), before);
    fixtures.returnedDispatchId = run.dispatchId;
  });
  const reason = "[ACCEPTANCE] Full synthetic shipment return for recorded fixture";
  run.creditKey = randomUUID();
  const issue = (key = run.creditKey, note = reason) => ({ p_dispatch_id: run.dispatchId, p_reason: note, p_idempotency_key: key });
  await verify("a full return credit cannot coexist with a standalone posted adjustment", ["R06"], async () => {
    const result = await owner.rpc("issue_dispatch_return_credit_note_atomic", issue());
    assert.ok(result.error);
    assert.match(result.error.message, /standalone|adjustment|reverse/i);
    assert.equal(localRows(`select count(*)::int as count from public.credit_notes where invoice_id=${literal(run.invoiceId)}`)[0].count, 0);
    assert.equal(Number(invoice().customer_credit_due), 0);
  });
  await verify("reverse the adjustment before posting the full return credit", ["R06", "R07"], async () => {
    check(await owner.rpc("reverse_payment_atomic", { p_payment_id: run.adjustmentId, p_reason: "[ACCEPTANCE] Replace standalone adjustment with the full return document", p_idempotency_key: randomUUID() }), "Reverse adjustment");
    run.creditId = check(await owner.rpc("issue_dispatch_return_credit_note_atomic", issue()), "Issue return credit");
    assert.equal(Number(invoice().credited_amount), 88500);
    assert.equal(Number(invoice().amount_paid), 20000);
    assert.equal(Number(invoice().customer_credit_due), 20000);
  });
  await verify("credit retries bind the exact dispatch and reason", ["R07"], async () => {
    const replay = check(await accounts.rpc("issue_dispatch_return_credit_note_atomic", issue()), "Exact credit retry");
    assert.deepEqual(replay, run.creditId);
    const conflicting = await owner.rpc("issue_dispatch_return_credit_note_atomic", issue(run.creditKey, "[ACCEPTANCE] Changed return reason must reject"));
    assert.ok(conflicting.error);
    assert.match(conflicting.error.message, /retry key|different|original/i);
    const otherDispatch = await owner.rpc("issue_dispatch_return_credit_note_atomic", { ...issue(), p_dispatch_id: randomUUID() });
    assert.ok(otherDispatch.error);
  });
  await verify("receipt replay remains reachable after the return settles the invoice", ["R02", "AR-03"], async () => {
    const replay = check(await accounts.rpc("record_payment_atomic", run.receiptArgs), "Receipt retry after settlement");
    assert.equal(replay.payment_id, run.receiptId);
    assert.equal(replay.idempotent_replay, true);
    assert.equal(Number(invoice().customer_credit_due), 20000);
  });
  await verify("reverse the original credit and issue its corrected replacement with a fresh key", ["R03", "R07"], async () => {
    check(await accounts.rpc("reverse_credit_note_atomic", { p_credit_note_id: run.creditId,
      p_reason: "[ACCEPTANCE] Correct the return document reason with retained history" }), "Reverse original credit");
    assert.equal(Number(invoice().credited_amount), 0);
    assert.equal(Number(invoice().balance_due), 68500);
    run.correctedCreditId = check(await owner.rpc("issue_dispatch_return_credit_note_atomic",
      issue(randomUUID(), "[ACCEPTANCE] Corrected full-shipment return reason")), "Issue corrected credit");
    assert.notEqual(run.correctedCreditId, run.creditId);
    const notes = localRows(`select id,status from public.credit_notes where invoice_id=${literal(run.invoiceId)}`);
    assert.equal(notes.filter((note) => note.status === "issued").length, 1);
    assert.equal(notes.find((note) => note.id === run.creditId).status, "reversed");
    assert.equal(Number(invoice().customer_credit_due), 20000);
  });
  const refundArgs = (amount, key = randomUUID()) => ({ p_invoice_id: run.invoiceId, p_idempotency_key: key,
    p_refund: { amount, refund_date: today, payment_method: "cash", credit_note_id: run.correctedCreditId,
      notes: "[ACCEPTANCE] Synthetic refund of the recorded cash receipt" } });
  await verify("customer refund rejects even one paise above cash-supported credit", ["AR-02"], async () => {
    const count = localRows(`select count(*)::int as count from public.payments where invoice_id=${literal(run.invoiceId)}`)[0].count;
    const result = await accounts.rpc("record_customer_refund_atomic", refundArgs(20000.01));
    assert.ok(result.error);
    assert.match(result.error.message, /exceeds.*credit due/);
    assert.equal(localRows(`select count(*)::int as count from public.payments where invoice_id=${literal(run.invoiceId)}`)[0].count, count);
  });
  await verify("partial customer refund and its exact retry debit cash only once", ["AR-02", "AR-03"], async () => {
    run.refundArgs = refundArgs(7500);
    run.refundId = check(await accounts.rpc("record_customer_refund_atomic", run.refundArgs), "Post partial customer refund").payment_id;
    const replay = check(await owner.rpc("record_customer_refund_atomic", run.refundArgs), "Retry customer refund");
    assert.equal(replay.payment_id, run.refundId);
    assert.equal(replay.idempotent_replay, true);
    assert.equal(Number(invoice().amount_paid), 12500);
    assert.equal(Number(invoice().customer_credit_due), 12500);
    assert.equal(Number(invoice().balance_due), 0);
  });
  await verify("final refund closes the customer credit without changing inventory", ["AR-02", "R10"], async () => {
    const before = stock();
    check(await owner.rpc("record_customer_refund_atomic", refundArgs(12500)), "Post remaining customer refund");
    assert.equal(Number(invoice().amount_paid), 0);
    assert.equal(Number(invoice().customer_credit_due), 0);
    assert.equal(Number(invoice().balance_due), 0);
    assert.deepEqual(stock(), before);
  });
  await verify("the receipt supporting posted refunds cannot be reversed away", ["AR-02"], async () => {
    const result = await owner.rpc("reverse_payment_atomic", { p_payment_id: run.receiptId,
      p_reason: "[ACCEPTANCE] Cash supporting retained refunds must remain protected", p_idempotency_key: randomUUID() });
    assert.ok(result.error);
    assert.match(result.error.message, /refund|cash/i);
    assert.equal(localRows(`select payment_status from public.payments where id=${literal(run.receiptId)}`)[0].payment_status, "PAID");
  });
  await verify("reverse and correct a refund while retaining its original audit trail", ["AR-02", "RPT-06"], async () => {
    check(await owner.rpc("reverse_payment_atomic", { p_payment_id: run.refundId,
      p_reason: "[ACCEPTANCE] Correct the synthetic refund document", p_idempotency_key: randomUUID() }), "Reverse partial refund");
    assert.equal(Number(invoice().customer_credit_due), 7500);
    check(await accounts.rpc("record_customer_refund_atomic", refundArgs(7500)), "Post corrected refund");
    assert.equal(localRows(`select payment_status from public.payments where id=${literal(run.refundId)}`)[0].payment_status, "CANCELLED");
    assert.equal(Number(invoice().customer_credit_due), 0);
  });
  await verify("cash, adjustment, credit and refund ledgers reconcile to the final invoice", ["R06", "RPT-02", "RPT-03", "RPT-06"], async () => {
    const amounts = localRows(`select
      coalesce(sum(amount) filter(where payment_status='PAID' and payment_type<>'REFUND' and payment_method<>'credit_note'),0) cash,
      coalesce(sum(amount) filter(where payment_status='PAID' and payment_type='REFUND'),0) refunded,
      coalesce(sum(amount) filter(where payment_status='PAID' and payment_method='credit_note'),0) adjustments
      from public.payments where invoice_id=${literal(run.invoiceId)}`)[0];
    assert.deepEqual(amounts, { cash: 20000, refunded: 20000, adjustments: 0 });
    assert.equal(Number(invoice().credited_amount), 88500);
    assert.equal(Number(invoice().amount_paid), 0);
    assert.equal(Number(invoice().balance_due), 0);
    assert.equal(Number(invoice().customer_credit_due), 0);
    assert.deepEqual(stock(), { total_weight_kg: 900, length_m: 900, quantity_pieces: 150, status: "reserved" });
  });
  run.status = "passed_through_refund";
  report.status = "passed";
} catch (error) {
  run.status = "failed";
  report.status = "failed";
  report.failure = error.message;
  process.exitCode = 1;
}
report.pending = ["Complete browser posting journey", "Physical returned-stock receipt and source-document reconciliation", "Hosted application acceptance"];
save();
console.log(JSON.stringify({ status: report.status, passed: report.checks.filter((entry) => entry.status === "passed").length,
  failed: report.checks.filter((entry) => entry.status === "failed"), full_acceptance: false }, null, 2));
