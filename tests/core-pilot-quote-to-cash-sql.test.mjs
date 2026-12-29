import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDispatchFixture, dIds as i, istDay } from "../scripts/lib/autopilot-batch4-fixture.mjs";
import { attachLoadPhoto, finishWeight, hash, recordArrival, stageDispatchWeight, truck } from "../scripts/lib/fs-dispatch-fixture.mjs";
import { buildInvoiceItems } from "../lib/pcda/invoice.ts";
import { buildInvoiceFingerprintPayload } from "../lib/workflow/financial-workflow-review.ts";

const invariantSql = readFileSync(new URL("../sql/phase19-invariants.sql", import.meta.url), "utf8");
let f;

test.before(async () => { f = await createDispatchFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const selectAs = async (actor, sql, params = []) => (await f.asUser(sql, params, actor))[0]?.value;
const selectService = async (sql, params) => (await f.asService(sql, params))[0]?.value;
const command = (actor, rpc, action, payload = {}) => f.call(rpc, action, payload, actor);

async function assertInvariants(checkpoint) {
  const { rows } = await f.db.query(invariantSql);
  assert.ok(rows.length >= 17, "the invariant sweep must run");
  assert.deepEqual(rows.filter(row => Number(row.violations) > 0), [], checkpoint);
}

async function customerConfirm(kind, id, issuer) {
  const token = hash("core-pilot-token-" + kind + id);
  const code = hash("core-pilot-code-" + id);
  const request = (op, digest = null, name = null) =>
    selectService("select public.fs_customer_confirmation($1,$2,$3,$4) value", [op, token, digest, name]);
  await selectService("select public.fs_begin_customer_confirmation($1,$2,$3,$4,$5) value", [i.company, issuer, kind, id, token]);
  const opened = await request("view");
  assert.equal(opened.state, "open");
  assert.ok(!/internal_cost|margin_percent|total_profit|supplier_rate/.test(JSON.stringify(opened.snapshot)));
  assert.equal((await request("send_code", code)).state, "code_ready");
  assert.equal((await request("confirm", hash("synthetic incorrect code"), "Synthetic customer")).state, "wrong_code");
  const accepted = await request("confirm", code, "Synthetic customer");
  assert.equal(accepted.state, "confirmed");
  assert.deepEqual(await request("confirm", code, "Replay must retain attribution"), accepted);
  return accepted.snapshot;
}

async function enquiryToPlan({ approvedPrice } = {}) {
  const enquiry = await command(i.sales, "ap_enquiry", "save", {
    raw_text: "OM-2045 6 m 20 pcs, mill finish", source: "paste", customer_id: i.customer2, customer_basis: "chosen", unknown_codes: [],
    lines: [{ seq: 1, text: "OM-2045 6 m 20 pcs", code: "OM-2045", code_key: "OM2045", profile_id: i.profile2,
      profile_code: "OM-2045", basis: "code", length_m: 6, length_text: "6 m", pieces: 20, kg: null, finish: "mill_finish",
      shade: null, alloy: "6063", confidence: "high", issues: [] }],
  });
  await assert.rejects(command(i.foreign, "ap_enquiry", "get", { id: enquiry.id }), /not found/i);
  const draft = await command(i.owner, "ap_enquiry", "draft", { id: enquiry.id });
  assert.equal(draft.items.length, 1);
  const item = draft.items[0];
  assert.deepEqual([item.profile_id, item.quantity_pieces, Number(item.section_weight_kg_per_m)], [i.profile2, 20, 0.95]);
  assert.equal(Number(item.billet_rate_per_kg), 245);
  await f.seed("update customers set email='pilot-buyer@example.invalid' where id=$1", [i.customer2]);
  await f.seed("update aluminium_profiles set drawing_approval_status='approved',drawing_revision='A',billet_diameter_required_inch=7 where id=$1", [i.profile2]);
  const header = { customer_id: i.customer2, quote_date: istDay(), valid_until: istDay(6), gst_percent: 18, payment_terms: "30 days" };
  const line = { profile_id: i.profile2, die_id: i.die, item_description: "Sliding track", length_per_piece_m: item.length_per_piece_m,
    quantity_pieces: item.quantity_pieces, section_weight_kg_per_m: item.section_weight_kg_per_m,
    billet_rate_per_kg: item.billet_rate_per_kg, conversion_charge_per_kg: item.conversion_charge_per_kg, margin_percent: 20,
    expected_recovery_percent: 90, finishing_type: "mill_finish", finishing_charge_type: "per_kg", finishing_charge: 0,
    drawing_approval_status: "Approved", minimum_billing_weight_kg: 150, hsn_code: "7604", gst_percent: 18,
    ...(approvedPrice === undefined ? {} : { sales_price_override: approvedPrice }) };
  const save = (quoteHeader, quoteLine = line, actor = i.owner) => selectAs(actor,
    "select public.save_sales_demand_quote(null,$1,$2,null,null,'Synthetic pilot enquiry',null,$3,null) value", [quoteHeader, [quoteLine], enquiry.id]);
  await assert.rejects(save({ ...header, customer_id: i.customer }), /verified enquiry customer/i);
  await assert.rejects(save(header, line, i.production), /not permitted|denied|not allowed/i);
  const quote = await save(header);
  assert.equal(await save(header), quote, "the same enquiry yields the same quotation");
  const early = await command(i.sales, "commercial_review_command", "quote.review", { quote_id: quote });
  assert.equal(early.can_convert, false);
  await assert.rejects(command(i.sales, "commercial_review_command", "quote.convert", {
    quote_id: quote, fingerprint: early.fingerprint, request_id: f.next(),
  }), /customer-approved/i);
  assert.equal((await f.one("select count(*)::int n from orders where quote_id=$1", [quote])).n, 0);

  const transition = (actor, from, to) => {
    const values = [i.company, quote, to, from];
    if (to === "sent") values.push(new Date().toISOString());
    const metadata = to === "sent" ? ", sent_at=$5" : "";
    return f.asUser("update public.quotes set status=$3" + metadata +
      " where company_id=$1 and id=$2 and status=$4 returning status", values, actor);
  };
  await command(i.owner, "fs_authority", "save_rule", {
    transaction_type: "quote", min_amount: 0, max_amount: null, approver_roles: ["owner", "admin"],
    second_approver_from: null, second_approver_roles: null, reason: "Independent synthetic pilot quote review",
  });
  assert.equal((await transition(i.owner, "draft", "internal_review"))[0]?.status, "internal_review");
  const decision = (actor, row) => command(actor, "approval_inbox_command", "inbox.decide", {
    source_type: "quote", source_id: quote, version: row.version, decision: "approve", note: "Independent synthetic margin review", request_id: f.next(),
  });
  const inbox = await command(i.admin, "approval_inbox_command", "inbox.list", { type: "quote" });
  const review = inbox.rows.find(row => row.source_id === quote);
  assert.ok(review, "the quote reaches a second approver");
  await assert.rejects(decision(i.owner, review), /own|another|independent|permission|not available/i);
  await decision(i.admin, review);
  assert.equal((await transition(i.sales, "approved_for_sending", "sent"))[0]?.status, "sent");
  const accepted = await customerConfirm("quote", quote, i.sales);
  assert.equal(accepted.revision, 1);
  const priced = await command(i.sales, "commercial_review_command", "quote.review", { quote_id: quote });
  assert.equal(priced.can_convert, true);
  assert.deepEqual(priced.items.map(row => [row.physical_kg, row.billing_kg]), [[114, 150]]);
  assert.equal(accepted.total, priced.grand_total);
  assert.equal(Object.hasOwn(priced, "cost"), false);
  await assert.rejects(command(i.foreign, "commercial_review_command", "quote.review", { quote_id: quote }), /unavailable/i);
  const payload = { quote_id: quote, fingerprint: priced.fingerprint, request_id: f.next() };
  await assert.rejects(command(i.sales, "commercial_review_command", "quote.convert", { ...payload, fingerprint: early.fingerprint }), /quotation changed/i);
  const converted = await command(i.sales, "commercial_review_command", "quote.convert", payload);
  const replayed = await command(i.sales, "commercial_review_command", "quote.convert", payload);
  assert.deepEqual([replayed.order_id, replayed.replayed], [converted.order_id, true]);
  assert.equal((await f.one("select count(*)::int n from orders where quote_id=$1", [quote])).n, 1);
  const order = await f.one("select id,customer_id,manufacturing_weight_kg,requested_weight_kg,order_value " +
    "from orders where id=$1", [converted.order_id]);
  assert.deepEqual([order.customer_id, Number(order.manufacturing_weight_kg), Number(order.requested_weight_kg)], [i.customer2, 114, 114]);
  assert.equal(Number(order.order_value), priced.grand_total);
  const snapshot = await f.one("select line_snapshots from order_quote_snapshots where order_id=$1", [order.id]);
  assert.equal(Number(snapshot.line_snapshots[0].billing_weight_kg), 150);
  const demand = await f.one("select sum(required_weight_kg)::text kg from order_billet_requirements where order_id=$1", [order.id]);
  assert.equal(Number(demand.kg), 114);
  assert.equal((await f.one("select count(*)::int n from quote_conversion_reviews where order_id=$1 and actor_id=$2", [order.id, i.sales])).n, 1);
  assert.equal((await f.one("select count(*)::int n from audit_logs where entity_id=$1 and action='customer_email_confirmed'", [quote])).n, 1);
  const orderItem = await f.one("select id from order_items where order_id=$1", [order.id]);
  await assertInvariants("accepted quotation and physical planning demand");
  return { quote, order: order.id, line: orderItem.id, acceptedTotal: priced.grand_total };
}

async function packAndDeliver(order, line, { pieces = 20, suffix = "01" } = {}) {
  // Seed the completed production and QA prerequisite. Dispatch commands run with triggers on,
  // and retain the order and line identities created by the accepted quotation.
  const measuredKg = Number((pieces * 5.7).toFixed(3));
  const job = await f.readyJob({ order, line, kg: measuredKg, pieces });
  await f.seed("update production_jobs set completed_at=now() where id=$1", [job]);
  const label = "PILOT-CASH-BUNDLE-" + suffix;
  await f.bundle({ order, job, tag: label, pieces, gross: measuredKg + 6, tare: 6, length: pieces * 6 });
  const gate = (action, payload) => command(i.dispatchUser, "ap_dispatch", action, payload);
  const load = await gate("start", { order_id: order, vehicle_number: truck, transporter_id: i.transporter, lr_number: "LR-PILOT-" + suffix });
  const scan = { session_id: load.id, tag: label };
  assert.equal((await gate("scan", scan)).state, "loaded");
  assert.equal((await gate("scan", scan)).state, "already_loaded");
  const before = await f.one("select count(*)::int n from dispatches where order_id=$1", [order]);
  await assert.rejects(f.writeDispatch(load.id, i.dispatchUser, { verified: true, change: { number_of_pieces: pieces + 1 } }), /bundle list changed/i);
  assert.equal((await f.one("select count(*)::int n from dispatches where order_id=$1", [order])).n, before.n);
  const dispatch = await f.writeDispatch(load.id, i.dispatchUser, { verified: true });
  const activate = () => selectAs(i.dispatchUser, "select public.transition_dispatch_delivery_atomic($1,'dispatched',null,null) value", [dispatch]);
  await assert.rejects(activate(), /scan every bundle/i);
  const weigh = await stageDispatchWeight(f, dispatch, [label]);
  await finishWeight(f, weigh, dispatch);
  await activate();
  assert.equal(await f.writeDispatch(load.id, i.dispatchUser, { verified: true }), dispatch);
  const visit = await recordArrival(f, dispatch);
  const document = await f.one("select dispatch_number from dispatches where id=$1", [dispatch]);
  const release = { dispatch_id: dispatch, vehicle_number: truck, eway_reason: "Synthetic challan for isolated pilot test", document_reference: document.dispatch_number };
  await assert.rejects(gate("gate_out", release), /attach a photo/i);
  await attachLoadPhoto(f, dispatch);
  assert.equal((await gate("gate_out", release)).state, "out");
  assert.equal((await gate("gate_out", release)).state, "already_out");
  assert.deepEqual(await f.one("select weighing_session_id,gate_visit_id from dispatch_gate_exits where dispatch_id=$1", [dispatch]),
    { weighing_session_id: weigh, gate_visit_id: visit.id });
  const delivery = await customerConfirm("delivery", dispatch, i.dispatchUser);
  assert.equal(delivery.kg, measuredKg);
  assert.equal((await f.one("select delivery_status from dispatches where id=$1", [dispatch])).delivery_status, "delivered");
  const packing = await f.one("select * from packing_list_items where dispatch_id=$1", [dispatch]);
  assert.deepEqual([packing.order_item_id, Number(packing.net_weight_kg), Number(packing.net_length_m), packing.number_of_pieces],
    [line, measuredKg, pieces * 6, pieces]);
  await assertInvariants("delivery with one verified measured bundle");
  return { dispatch, packing };
}

async function invoiceShipment({ order, acceptedTotal }, { dispatch, packing }, { expectedTotal = acceptedTotal, issue = true } = {}) {
  const [basis] = await f.asUser("select hsn_code,gst_percent,billed_kg,billed_rate,billed_total " +
    "from invoice_dispatch_tax_basis_authorized where packing_line_id=$1", [packing.id], i.accounts);
  const items = buildInvoiceItems([{ ...packing, ...basis }],
    "00000000-0000-0000-0000-000000000000", i.company);
  const fingerprint = createHash("md5").update(buildInvoiceFingerprintPayload(items, 18)).digest("hex");
  const payload = {
    customer_id: i.customer2, order_id: order, dispatch_id: dispatch, place_of_supply_state_code: "27",
    invoice_number: "", invoice_date: istDay(), due_date: istDay(30), status: "generated", source_fingerprint: fingerprint, notes: null,
  };
  const save = (actor, header, id = null) =>
    selectAs(actor, "select public.save_reviewed_invoice_atomic($1,$2,$3,true) value", [id, header, items]);
  await assert.rejects(save(i.accounts, { ...payload, source_fingerprint: "0".repeat(32) }), /changed after review/i);
  await assert.rejects(save(i.production, payload), /permission denied/i);
  const invoice = await save(i.accounts, payload);
  const issueInvoice = () => save(i.accounts, { ...payload, status: "sent" }, invoice);
  if (issue) await issueInvoice();
  await assert.rejects(save(i.accounts, payload), /already has an active invoice/i);
  const recorded = await f.one("select invoice_number,subtotal,tax_total,grand_total,status,issued_snapshot from invoices where id=$1", [invoice]);
  assert.equal(recorded.status, issue ? "sent" : "generated");
  assert.equal(Number(recorded.grand_total), expectedTotal, "the posted amount includes the accepted commercial allocation and GST");
  if (issue) assert.equal(recorded.issued_snapshot.items.length, 1);
  const line = await f.one("select source_line_id,quantity from invoice_items where invoice_id=$1", [invoice]);
  assert.deepEqual([line.source_line_id, Number(line.quantity)], [packing.id, Number(packing.net_weight_kg)]);
  await assertInvariants("one issued invoice for the exact shipped line");
  return { invoice, number: recorded.invoice_number, total: Number(recorded.grand_total), taxable: Number(recorded.subtotal), issueInvoice };
}

async function reconcileBank({ invoice, number, total }) {
  const reference = "SYN-PILOT-BANK-REF";
  const payload = {
    source_name: "synthetic-pilot-bank.csv", file_fingerprint: "cd".repeat(16),
    rows: [{ line_no: 1, txn_date: istDay(), narration: "NEFT CR SHARMA FABRICATORS " + number, reference, credit: total.toFixed(2) }],
  };
  const cash = (action, body) => command(i.accounts, "ap_cash", action, body);
  await assert.rejects(command(i.sales, "ap_cash", "bank_import", payload), error => error.code === "42501");
  assert.equal((await cash("bank_import", payload)).new_lines, 1);
  assert.equal((await cash("bank_import", payload)).already_imported, true);
  const bankLine = await f.one("select id from bank_statement_lines where reference=$1", [reference]);
  const proposal = await f.one("select id from proposals where proposal_type='bank.receipt_match' and target_key=$1 and status='open'", [bankLine.id]);
  assert.ok(proposal, "the incoming credit queues a reviewed receipt match");
  const settled = await command(i.accounts, "ap_proposals", "decide", { id: proposal.id, decision: "accept" });
  assert.equal(settled.state, "accepted");
  const linked = await f.one("select state,receipt_event_id from bank_statement_lines where id=$1", [bankLine.id]);
  assert.equal(linked.state, "receipted");
  assert.ok(linked.receipt_event_id);
  const paid = await f.one("select amount_paid,balance_due,customer_credit_due,status from invoices where id=$1", [invoice]);
  assert.deepEqual([Number(paid.amount_paid), Number(paid.balance_due), Number(paid.customer_credit_due), paid.status], [total, 0, 0, "paid"]);
  assert.equal((await f.one("select count(*)::int n from payments where invoice_id=$1", [invoice])).n, 1);
  await assertInvariants("a deduplicated bank credit creates one allocated receipt");
}

async function creditAndRefund({ invoice, total }, { dispatch, packing }) {
  const returned = f.next();
  const reverse = (actor, action, body = { id: returned }) => command(actor, "connected_return_command", action, body);
  const receipt = { id: returned, packing_list_item_id: packing.id, received_kg: 57, received_pieces: 10, received_metres: 60,
    reason: "Synthetic return of ten intact matching pieces" };
  await reverse(i.dispatchManager, "return.receive", receipt);
  assert.equal((await reverse(i.dispatchManager, "return.receive", receipt)).replayed, true);
  await assert.rejects(reverse(i.dispatchManager, "return.receive", { ...receipt, received_kg: 58 }), /different observations/i);
  await assert.rejects(reverse(i.accounts, "return.credit"), /inspected, dispositioned/i);
  const inspect = { id: returned, disposition: "return_to_stock", note: "Inspected dimensions and condition of ten pieces" };
  await assert.rejects(reverse(i.dispatchManager, "return.inspect", inspect), /another quality reviewer/i);
  await reverse(i.quality, "return.inspect", inspect);
  await reverse(i.inventory, "return.dispose");
  const stock = await f.one("select b.source_dispatch_id,b.qc_status,b.total_weight_kg from connected_return_receipts r " +
    "join material_dispositions m on m.id=r.disposition_id join profile_stock_batches b on b.id=m.profile_stock_batch_id where r.id=$1", [returned]);
  assert.deepEqual([stock.source_dispatch_id, stock.qc_status, Number(stock.total_weight_kg)], [dispatch, "on_hold", 57]);
  await reverse(i.accounts, "return.credit");
  assert.equal((await reverse(i.accounts, "return.credit")).replayed, true);
  const note = await f.one("select id,grand_total from credit_notes where invoice_id=$1 and dispatch_id=$2", [invoice, dispatch]);
  const credit = Number(note.grand_total);
  assert.ok(credit > 0 && credit < total);
  const due = await f.one("select amount_paid,credited_amount,customer_credit_due from invoices where id=$1", [invoice]);
  assert.deepEqual([Number(due.amount_paid), Number(due.credited_amount), Number(due.customer_credit_due)], [total, credit, credit]);
  const key = f.next();
  const refund = (actor, amount) => selectAs(actor, "select public.record_customer_refund_atomic($1,$2,$3) value", [
    invoice, { amount, refund_date: istDay(), payment_method: "bank_transfer", reference_number: "SYN-REFUND-UTR",
      notes: "Synthetic refund for independently inspected return", credit_note_id: note.id }, key,
  ]);
  await assert.rejects(refund(i.sales, credit), /permission denied/i);
  await assert.rejects(refund(i.accounts, credit + 1), /exceeds the customer credit due/i);
  assert.equal((await refund(i.accounts, credit)).idempotent_replay, false);
  assert.equal((await refund(i.accounts, credit)).idempotent_replay, true);
  const closed = await f.one("select grand_total,amount_paid,credited_amount,balance_due,customer_credit_due from invoices where id=$1", [invoice]);
  assert.deepEqual(Object.values(closed).map(Number), [total, Number((total - credit).toFixed(2)), credit, 0, 0]);
  assert.equal((await f.one("select count(*)::int n from credit_notes where invoice_id=$1", [invoice])).n, 1);
  assert.equal((await f.one("select count(*)::int n from payments where invoice_id=$1 and payment_type='REFUND' and amount > 0", [invoice])).n, 1);
  await assertInvariants("return inspection, credit and refund preserve shipment and invoice history");
}

test("core pilot scenario 1: real enquiry through independently approved quotation, accepted order and physical demand", async () => {
  await enquiryToPlan();
});

test("core pilot scenarios 1 and 7: the same accepted quote supplies one verified weighed delivery", async () => {
  const source = await enquiryToPlan();
  await packAndDeliver(source.order, source.line);
});

test("core pilot scenarios 1, 7 and 8: one accepted quote through delivery, invoicing, bank matching, partial return, credit and refund", async () => {
  const source = await enquiryToPlan();
  const shipped = await packAndDeliver(source.order, source.line);
  const invoice = await invoiceShipment(source, shipped);
  await reconcileBank(invoice);
  await creditAndRefund(invoice, shipped);
});

test("split shipments preserve an accepted discounted price and GST on the two posted invoices", async () => {
  const source = await enquiryToPlan({ approvedPrice: 58000.67 });
  const first = await packAndDeliver(source.order, source.line, { pieces: 7 });
  const invoiceA = await invoiceShipment(source, first, { expectedTotal: 23954.27 });
  const second = await packAndDeliver(source.order, source.line, { pieces: 13, suffix: "02" });
  const invoiceB = await invoiceShipment(source, second, { expectedTotal: 44486.52 });
  assert.equal(Math.round((invoiceA.taxable + invoiceB.taxable) * 100), 5800067);
  assert.equal(Math.round((invoiceA.total + invoiceB.total) * 100), Math.round(source.acceptedTotal * 100));
});

test("later allocations leave an earlier generated invoice review valid; cancellation and reissue preserve the accepted balance", async () => {
  const source = await enquiryToPlan({ approvedPrice: 58000.67 });
  const first = await packAndDeliver(source.order, source.line, { pieces: 7 });
  const a = await invoiceShipment(source, first, { expectedTotal: 23954.27, issue: false });
  const second = await packAndDeliver(source.order, source.line, { pieces: 13, suffix: "02" });
  const b = await invoiceShipment(source, second, { expectedTotal: 44486.52 });
  await a.issueInvoice();
  const bBefore = await f.one("select grand_total,issued_snapshot from invoices where id=$1", [b.invoice]);

  // Exercise the database's cancellation transition with the accounts actor and all normal guards active,
  // using the same administrative fixture boundary as the invoice-draft regression tests.
  await f.asOwnerFor("update invoices set status='cancelled' where id=$1", [a.invoice], i.accounts);
  assert.equal((await f.one("select status from invoices where id=$1", [a.invoice])).status, "cancelled");
  const replacement = await invoiceShipment(source, first, { expectedTotal: 23954.27 });
  assert.notEqual(replacement.invoice, a.invoice);
  assert.deepEqual(await f.one("select grand_total,issued_snapshot from invoices where id=$1", [b.invoice]), bBefore);
  const sum = await f.one("select sum(grand_total) total,count(*)::int active from invoices where company_id=$1 and order_id=$2 and status not in ('draft','cancelled')", [i.company, source.order]);
  assert.deepEqual([Number(sum.total), sum.active], [source.acceptedTotal, 2]);
  await assertInvariants("historical cancelled invoice and retained issued invoice");
});

test("restoring the original rate does not redistribute a previously billed amendment's commercial value", async () => {
  const source = await enquiryToPlan({ approvedPrice: 58000.67 });
  const first = await packAndDeliver(source.order, source.line, { pieces: 7 });
  const a = await invoiceShipment(source, first, { expectedTotal: 23954.27 });
  // Establish a historical alternate-rate posted line, as it would exist if the
  // order were repriced for the first shipment and later restored. This fixture
  // models the restored-rate reconciliation boundary, not amendment approval.
  await f.seed("update invoice_items set unit_rate=500,net_rate=500,line_total=19950 where invoice_id=$1", [a.invoice]);
  const second = await packAndDeliver(source.order, source.line, { pieces: 13, suffix: "02" });
  const [bill] = await f.asUser("select billed_kg,billed_rate,billed_total from invoice_dispatch_tax_basis_authorized where packing_line_id=$1",
    [second.packing.id], i.accounts);
  assert.deepEqual([Number(bill.billed_kg), Number(bill.billed_rate), Number(bill.billed_total)], [74.1, 508.78, 37700.60]);
  const historical = await f.one("select unit_rate,line_total from invoice_items where invoice_id=$1", [a.invoice]);
  assert.deepEqual([Number(historical.unit_rate), Number(historical.line_total)], [500, 19950]);
});
