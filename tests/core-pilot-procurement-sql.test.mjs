import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createNov5Fixture, nids as ids } from "../scripts/lib/nov-batch5-fixture.mjs";
import { buildTallyExport, LedgerBook, voucherEntries } from "../lib/integrations/tally-xml.ts";
import { purchaseMatchSnapshotSchema } from "../lib/workflow/purchase-lifecycle.ts";
import { parseTallyTrialBalance } from "../lib/financials/trial-balance.ts";

const note = "Synthetic supplier delivery reconciled to weight and certificate";
const receivedKg = 80.003;
const arrivalKg = 84.003;
const weights = [34.002, 46.001];
const ticket = "WB-CORE-PO-02";

test("core pilot scenario 2: issued PO, weighed held receipt, certified release and stock ledger", { timeout: 180000 }, async t => {
  const f = await createNov5Fixture();
  t.after(() => f.close());
  await f.start();

  const one = async (sql, args = []) => (await f.asSystem(sql, args))[0];
  const purchase = async (command, payload, actor = ids.accounts) =>
    (await f.asUser("select public.purchase_lifecycle_command($1,$2) data", [command, payload], actor))[0].data;
  const { day, today } = await one("select (date_trunc('month',private.ist_today()::timestamp)::date-1)::text as day,private.ist_today()::text as today");
  const poInput = {
    idempotency_key: f.nextId(), vendor_id: ids.vendor, order_date: day,
    expected_freight_amount: 0, expected_discount_amount: 0,
    lines: [{ description: "6063 billet", specification: "6063 T6, 178 mm", unit: "kg", quantity: 100, rate: 210, gst_percent: 18 }],
  };
  const po = await purchase("order.create", poInput);
  assert.equal(po.status, "draft");
  assert.equal((await purchase("order.create", poInput)).id, po.id);
  assert.equal((await purchase("order.issue", { purchase_order_id: po.id })).status, "open");
  const { id: poLine } = await one("select id from purchase_order_lines where company_id=$1 and purchase_order_id=$2", [ids.company, po.id]);

  const receiptInput = {
    idempotency_key: f.nextId(), purchase_order_id: po.id, receipt_date: day, reference: "GRN-CORE-02",
    lines: [{ purchase_order_line_id: poLine, received_quantity: arrivalKg, accepted_quantity: 0, rejected_quantity: 0,
      held_quantity: arrivalKg, note: "Awaiting supplier chemistry certificate" }],
    weighbridge: { ticket, gross_kg: 1084.003, tare_kg: 1000 },
  };
  await assert.rejects(purchase("receipt.record", receiptInput, ids.accounts), { code: "42501" });
  await assert.rejects(purchase("receipt.record", { ...receiptInput, weighbridge: { ...receiptInput.weighbridge, gross_kg: 1080 } }, ids.inventory),
    /received kg must equal the weighbridge net/i);
  const receipt = await purchase("receipt.record", receiptInput, ids.inventory);
  assert.equal((await purchase("receipt.record", receiptInput, ids.inventory)).id, receipt.id);
  const line = await one("select id,accepted_quantity,held_quantity from purchase_receipt_lines where company_id=$1 and receipt_id=$2", [ids.company, receipt.id]);
  assert.deepEqual([Number(line.accepted_quantity), Number(line.held_quantity)], [0, arrivalKg]);
  const weigh = await one("select ticket,gross_kg-tare_kg as net,created_by from finance_purchase_inspections where company_id=$1 and receipt_id=$2", [ids.company, receipt.id]);
  assert.deepEqual([weigh.ticket, Number(weigh.net), weigh.created_by], [ticket, arrivalKg, ids.inventory]);

  const firstBill = await reviewedBill("CORE-02", receivedKg, 16800.63, 3024.11, 19824.74);
  const billMatch = async bill => purchaseMatchSnapshotSchema.parse((await purchase("bill.match", { bill_id: bill.bill_id })).match_snapshot);
  const expectUnmatched = async bill => {
    const snapshot = await billMatch(bill);
    assert.equal(snapshot.matched, false);
    assert.ok(snapshot.exceptions.some(message => /accepted receipt quantity is short/i.test(message)));
    await assert.rejects(purchase("bill.post", bill), /unmatched and cannot be posted/i);
    assert.deepEqual(await f.asSystem("select id from expense_ledger where company_id=$1 and source_record_id=$2", [ids.company, bill.bill_id]), []);
  };
  await expectUnmatched(firstBill);

  const acceptance = { action: "incoming.dispose", receipt_line_id: line.id, disposition: "accept", quantity: receivedKg,
    certificate_ref: "MTC-CORE-02", evidence: "Synthetic chemistry and manufacturer certificate reviewed", note };
  await assert.rejects(f.prepare(acceptance, ids.inventory), { code: "42501" });
  assert.equal((await f.apply(acceptance, ids.quality)).state, "confirmed");
  await expectUnmatched(firstBill);
  const { id: decision } = await one("select id from incoming_dispositions where company_id=$1 and receipt_line_id=$2 and disposition='accept'", [ids.company, line.id]);
  assert.equal((await f.apply({ action: "incoming.dispose", receipt_line_id: line.id, disposition: "reject", quantity: 3,
    evidence: "Three kg rejected from synthetic incoming inspection", note }, ids.quality)).state, "confirmed");
  assert.equal((await f.apply({ action: "incoming.return", receipt_line_id: line.id, quantity: 3,
    evidence: "Synthetic gate return with matched supplier receipt", note }, ids.inventory)).state, "confirmed");
  const release = { action: "incoming.release_physical", receipt_line_id: line.id, receipt_acceptance_id: decision,
    receipt_lot_label: "LOT-CORE-02", heat_number: "HEAT-CORE-02", alloy: "6063", temper: "T6", diameter_inch: 7,
    diameter_mm: 178, length_mm: 1000, billet_weights_kg: weights, weighbridge_reference: ticket, note };
  await assert.rejects(f.prepare(release, ids.foreign), /received purchase line is unavailable/i);
  const reviewed = await f.prepare(release, ids.inventory);
  assert.equal(reviewed.review.facts.Quantity, "80.003 kg");
  const released = await f.commit(reviewed, ids.inventory);
  assert.equal(released.state, "confirmed");
  assert.deepEqual(await f.commit(reviewed, ids.inventory), released);
  const lot = reviewed.request_id;
  const quantities = await f.asSystem(`select b.measured_weight_kg,e.quantity_kg,m.quantity
    from foundry_billets b join billet_stock_events e on (e.company_id,e.foundry_billet_id)=(b.company_id,b.id)
    join stock_movements m on (m.company_id,m.source_billet_event_id)=(e.company_id,e.id)
    where b.company_id=$1 and b.outsourced_batch_id=$2 and e.movement_type='receipt' order by b.billet_number`, [ids.company, lot]);
  assert.deepEqual(quantities.map(row => [Number(row.measured_weight_kg), Number(row.quantity_kg), Number(row.quantity)]),
    weights.map(weight => [weight, weight, weight]));
  const audit = await f.asSystem("select action,actor_id from assurance_events where company_id=$1 and entity_id=$2 order by recorded_at,action", [ids.company, line.id]);
  assert.ok(audit.some(row => row.action === "incoming.dispose" && row.actor_id === ids.quality));
  assert.ok(audit.some(row => row.action === "incoming.release_physical" && row.actor_id === ids.inventory));
  const detail = await f.command("detail", { view: "incoming", id: line.id }, ids.owner);
  assert.equal(detail.row.details.releases[0].physical_href, `/foundry/outsourced-billets/${lot}`);

  async function reviewedBill(number, quantity, base, tax, total) {
    const digest = createHash("sha256").update(`Synthetic supplier invoice ${number}`).digest("hex");
    const source = await purchase("document.create", { source_hash: digest, source_name: `${number}.txt`, proposal: {}, uncertain_fields: [] });
    const document = await purchase("document.review", { source_id: source.id, source_hash: digest, expected_revision: 0,
      reviewed: { vendor_id: ids.vendor, purchase_order_id: po.id, invoice_number: number, invoice_date: day,
        tax_amount: tax, freight_amount: 0, discount_amount: 0, total_amount: total,
        lines: [{ purchase_order_line_id: poLine, quantity, unit: "kg", rate: 210, base_amount: base, tax_amount: tax }] } });
    const revision = { source_hash: digest, review_revision: document.review_revision, review_hash: document.review_hash };
    const bill = await purchase("bill.create", { source_id: source.id, ...revision });
    return { bill_id: bill.id, ...revision };
  }

  let firstPostedSnapshot;
  await t.test("certified stock releases match once, excluding returned rejects and the balance still held", async () => {
    const match = await billMatch(firstBill);
    assert.equal(match.matched, true);
    const basis = match.lines[0].certified_receipt_basis[0];
    assert.deepEqual([basis.receipt_line_id, basis.gate_accepted_kg, basis.matched_kg, basis.releases[0].decision_id, basis.releases[0].lot_id],
      [line.id, 0, receivedKg, decision, lot]);
    const tooMuch = await reviewedBill("CORE-02-OVER", arrivalKg, 17640.63, 3175.31, 20815.94);
    await expectUnmatched(tooMuch);
    const posted = await purchase("bill.post", firstBill);
    assert.equal((await purchase("bill.post", firstBill)).expense_ledger_id, posted.expense_ledger_id);
    firstPostedSnapshot = (await purchase("bill.load", { bill_id: firstBill.bill_id })).bill.match_snapshot;
    assert.deepEqual(firstPostedSnapshot, match);
    await assert.rejects(purchase("bill.load", { bill_id: firstBill.bill_id }, ids.foreign), /unavailable for this company/i);
  });

  await t.test("scenario 9: accepted second receipt feeds approval, partial supplier payment and balanced Tally export", async scenario => {
    await purchase("receipt.record", { ...receiptInput, idempotency_key: f.nextId(), reference: "GRN-CORE-09",
      lines: [{ ...receiptInput.lines[0], received_quantity: 15, accepted_quantity: 15, held_quantity: 0, note: "Accepted at gate" }],
      weighbridge: { ticket: "WB-CORE-PO-09", gross_kg: 1015, tare_kg: 1000 } }, ids.inventory);
    const bill = await reviewedBill("CORE-09", 15, 3150, 567, 3717);
    assert.equal((await purchase("bill.match", { bill_id: bill.bill_id })).match_status, "matched");
    await f.asUser("select public.fs_authority('save_rule',$1)", [{ transaction_type: "expense", min_amount: 0, max_amount: null,
      approver_roles: ["owner"], second_approver_from: null, second_approver_roles: null, reason: "Synthetic independent supplier expense approval" }], ids.owner);
    const posted = await purchase("bill.post", bill);
    const expense = posted.expense_ledger_id;
    assert.equal((await purchase("bill.post", bill)).expense_ledger_id, expense);
    const approve = actor => f.asUser("select public.transition_expense_approval($1,'approve',$2)", [expense, note], actor);
    const paymentData = { amount_paid: 1000, payment_date: day, payment_method: "bank_transfer", reference_number: "UTR-CORE-09" };
    const paymentKey = f.nextId();
    const pay = async data => (await f.asUser("select public.record_expense_payment_atomic($1,$2,$3) result", [expense, data, paymentKey], ids.accounts))[0].result;
    await assert.rejects(pay(paymentData), /approv/i);
    await assert.rejects(approve(ids.production), { code: "42501" });
    await approve(ids.owner);
    const payment = await pay(paymentData);
    assert.equal((await pay(paymentData)).payment_id, payment.payment_id);
    const observed = await one("select total_amount,amount_paid,balance_amount,approved_by from expense_ledger where company_id=$1 and id=$2", [ids.company, expense]);
    assert.deepEqual([Number(observed.total_amount), Number(observed.amount_paid), Number(observed.balance_amount), observed.approved_by],
      [3717, 1000, 2717, ids.owner]);

    const tally = async (command, payload, actor = ids.accounts) =>
      (await f.asUser("select public.ap_tally($1,$2) result", [command, payload], actor))[0].result;
    const period = { from: day, to: day, kinds: ["purchase", "payment"] };
    await assert.rejects(tally("vouchers_data", period, ids.inventory), { code: "42501" });
    const { company, vouchers } = await tally("vouchers_data", period);
    const items = vouchers.filter(voucher => [bill.bill_id, payment.payment_id].includes(voucher.id));
    assert.deepEqual(items.map(item => [item.kind, Number(item.amount), item.party_id]).sort(),
      [["payment", 1000, ids.vendor], ["purchase", 3717, ids.vendor]]);
    const mappings = [["purchase", "Billet purchases"], ["bank", "Synthetic bank"], ["input_igst", "Input IGST"],
      ["input_cgst", "Input CGST"], ["input_sgst", "Input SGST"]].map(([kind, ledger_name]) => ({ kind, ledger_name, entity_id: null, gst_rate: null, supply: null }));
    const book = new LedgerBook(mappings);
    const voucherIssues = [];
    const supplierBalance = items.flatMap(item => voucherEntries(item, book, voucherIssues)).filter(entry => entry.ledger === "Billet Metals")
      .reduce((sum, entry) => sum + entry.amount, 0);
    assert.deepEqual(voucherIssues, []);
    assert.equal(supplierBalance, 2717);
    const exportData = buildTallyExport(company.name, items, mappings);
    assert.equal(exportData.exported.length, 2);
    assert.deepEqual(exportData.issues, []);
    assert.match(exportData.xml, /<NAME>CORE-09<\/NAME><BILLTYPE>Agst Ref<\/BILLTYPE>/);
    const exportRequest = { ...period, file_sha256: createHash("sha256").update(exportData.xml).digest("hex"),
      vouchers: items.map(({ kind, id, source_version }) => ({ kind, id, source_version })) };
    assert.equal((await tally("record_export", exportRequest)).vouchers, 2);
    await assert.rejects(tally("record_export", exportRequest), /already exported/i);
    assert.equal((await tally("vouchers_data", period)).vouchers.filter(item => items.some(exported => exported.id === item.id)).length, 0);
    assert.deepEqual((await purchase("bill.load", { bill_id: firstBill.bill_id })).bill.match_snapshot, firstPostedSnapshot);
    await expectUnmatched(await reviewedBill("CORE-09-REUSE", 0.001, 0.21, 0.04, 0.25));

    await scenario.test("supplier trial balance includes credits and refunds as of closing, with independent period hold", async () => {
      const finance = async (command, payload, actor = ids.accounts) =>
        (await f.asUser("select public.fs_finance_tally($1,$2) result", [command, payload], actor))[0].result;
      const closeCheck = () => one("select private.ap5_close_checklist($1,$2::date) as result", [ids.company, `${day.slice(0, 7)}-01`]);
      const row = result => result.rows.find(item => item.party_kind === "supplier" && item.party_id === ids.vendor);
      const importTrial = async (closing, csv, actor = ids.accounts) => finance("import_trial", {
        period_end: closing, file_sha256: createHash("sha256").update(csv).digest("hex"), balances: parseTallyTrialBalance(csv),
      }, actor);
      const vendorCsv = balance => `Ledger,Closing Balance\nBillet Metals,${Math.abs(balance).toFixed(2)} ${balance < 0 ? "Cr" : "Dr"}`;
      assert.throws(() => parseTallyTrialBalance("Ledger,Closing Balance\nBillet Metals,1 Cr\nbILLET mETALS,1 Cr"), /duplicate/i);
      await assert.rejects(importTrial(day, vendorCsv(-22541.74), ids.inventory), { code: "42501" });
      assert.equal(row(await importTrial(day, vendorCsv(-22541.74))).state, "Unmapped supplier");
      assert.ok((await closeCheck()).result.items.some(item => item.kind === "tally_supplier"));
      await tally("save_mapping", { kind: "vendor", entity_id: ids.vendor, ledger_name: "Billet Metals" });
      assert.equal(row(await importTrial(day, "Ledger,Closing Balance\nOther Ledger,0")).state, "Ledger missing from file");
      assert.equal(row(await importTrial(day, vendorCsv(-22541.75))).state, "Difference");
      assert.equal(row(await importTrial(day, vendorCsv(-22541.74))).state, "Matched");
      const duplicate = await tally("save_mapping", { kind: "customer", entity_id: ids.customer, ledger_name: "Billet Metals" });
      assert.equal(row(await importTrial(day, vendorCsv(-22541.74))).state, "Ledger mapped twice");
      await tally("remove_mapping", { id: duplicate.id });
      assert.equal(row(await importTrial(day, vendorCsv(-22541.74))).state, "Matched");

      const postCredit = async (creditData, key = f.nextId()) => (await f.asUser("select public.record_expense_supplier_credit_atomic($1,$2,$3) result",
        [expense, { ...creditData, credit_date: day, reason: "Synthetic supplier credit and refund" }, key], ids.accounts))[0].result;
      const creditData = { credit_type: "credit_note", amount: 3000, reference_number: "CORE-CREDIT-09" };
      const creditKey = f.nextId();
      const credit = await postCredit(creditData, creditKey);
      assert.equal((await postCredit(creditData, creditKey)).credit_id, credit.credit_id);
      const refund = await postCredit({ credit_type: "refund", amount: 200, payment_method: "bank_transfer", reference_number: "CORE-REFUND-09" });
      assert.equal(Number(refund.supplier_credit_due), 83);
      const before = row(await importTrial(day, vendorCsv(-19741.74)));
      assert.deepEqual([before.eos, before.tally, before.difference, before.state], [-19741.74, -19741.74, 0, "Matched"]);
      assert.equal((await closeCheck()).result.items.some(item => item.kind === "tally_supplier"), false);

      const reverseCredit = id => f.asUser("select public.reverse_expense_supplier_credit_atomic($1,$2,$3)", [id, "Synthetic dated reversal", f.nextId()], ids.owner);
      await reverseCredit(refund.credit_id);
      await reverseCredit(credit.credit_id);
      await f.asUser("select public.reverse_expense_payment_atomic($1,$2,$3)", [payment.payment_id, "Synthetic dated reversal", f.nextId()], ids.owner);
      const prior = row(await finance("reconciliation", { period_end: day }));
      assert.deepEqual([prior.eos, prior.tally, prior.difference, prior.state], [-19741.74, -19741.74, 0, "Matched"]);
      const latest = row(await importTrial(today, vendorCsv(-23541.74)));
      assert.deepEqual([latest.eos, latest.state], [-23541.74, "Matched"]);
      assert.equal(row(await finance("reconciliation", { period_end: today }, ids.foreign)), undefined);

      // Historical standalone expenses need an explicit opening reconciliation.
      // They are not silently assumed to be covered by these purchase vouchers.
      await f.seed(`insert into expense_ledger(id,company_id,expense_number,vendor_id,vendor_name_snapshot,expense_category,description,
        total_amount,balance_amount,payment_status,approval_status,approved_by,approved_at,created_by,invoice_date,currency)
        values($1,$2,'EXP-CORE-OTHER',$3,'Billet Metals','repairs','Synthetic external expense',25,25,'unpaid','approved',$4,now(),$5,$6,'INR')`,
      [f.nextId(), ids.company, ids.vendor, ids.owner, ids.accounts, day]);
      assert.equal(row(await importTrial(today, vendorCsv(-23541.74))).state, "Other supplier expenses need review");
      assert.ok((await closeCheck()).result.items.some(item => item.kind === "tally_supplier"));

      const month = day.slice(0, 7);
      const accounts = async (command, payload, actor = ids.accounts) =>
        (await f.asUser("select public.ap_accounts($1,$2) result", [command, payload], actor))[0].result;
      const accountingPeriod = async (command, payload, actor = ids.accounts) =>
        (await f.asUser("select public.ap_period($1,$2) result", [command, payload], actor))[0].result;
      const close = actor => accountingPeriod("close_month", { month, reason: "Synthetic reviewed month close" }, actor);
      const legacyLock = (date, actor) => f.asUser("select public.set_books_locked_through($1,$2)", [date, "Synthetic legacy Settings date change"], actor);
      const lockState = () => one("select private.books_locked_through($1)::text as locked,(select count(*)::int from accounting_period_locks where company_id=$1) as count", [ids.company]);
      await accounts("nominate_close_head", { actor_id: ids.accounts }, ids.owner);
      await assert.rejects(close(ids.owner), { code: "42501" });
      await assert.rejects(close(ids.accounts), /blockers/i);
      await assert.rejects(legacyLock(day, ids.accounts), /blockers/i);
      await assert.rejects(f.asUser("insert into accounting_period_locks(company_id,locked_through,reason,set_by,set_by_role) values($1,$2,$3,$4,'owner')",
        [ids.company, day, note, ids.owner], ids.owner), { code: "42501" });
      assert.deepEqual(await lockState(), { locked: null, count: 0 });

      const requestCloseException = (fingerprint, actor) => accounts("request_close_exception", { month, fingerprint, reason: "Synthetic review of the exact outstanding evidence" }, actor);
      const decideClose = (id, actor) => accounts("decide_close_exception", { id, decision: "approve", reason: "Synthetic independent approval of current checklist" }, actor);
      const asOpened = await accounts("close_checklist", { month });
      const exception = await requestCloseException(asOpened.fingerprint, ids.owner);
      await assert.rejects(decideClose(exception.id, ids.owner), /another person/i);
      await assert.rejects(decideClose(exception.id, ids.foreign), /no longer waiting/i);
      await decideClose(exception.id, ids.admin);
      await importTrial(day, vendorCsv(-19741.75));
      const changed = await accounts("close_checklist", { month });
      assert.notEqual(changed.fingerprint, asOpened.fingerprint);
      await assert.rejects(close(ids.accounts), /blockers/i);
      assert.deepEqual(await lockState(), { locked: null, count: 0 });

      const fresh = await requestCloseException(changed.fingerprint, ids.accounts);
      await decideClose(fresh.id, ids.owner);
      assert.equal((await close(ids.accounts)).locked_through, day);
      assert.equal((await one("select status from month_close_exceptions where id=$1", [fresh.id])).status, "used");
      assert.deepEqual(await lockState(), { locked: day, count: 1 });
      await assert.rejects(close(ids.accounts), /already closed/i);
      const { previousDate } = await one('select ($1::date-1)::text as "previousDate"', [day]);
      await assert.rejects(legacyLock(previousDate, ids.owner), /correction window.*cannot move back/i);

      const correction = { credit_type: "credit_note", amount: 1, reference_number: "CORE-APPROVED-CORRECTION" };
      await assert.rejects(postCredit(correction), /without an approved reopen/i);
      const reopen = await accountingPeriod("request_reopen", { month, reason: "Synthetic supplier correction in closed month" }, ids.accounts);
      await assert.rejects(accountingPeriod("approve_reopen", { id: reopen.id, note: "Synthetic read" }, ids.accounts), /another person/i);
      await accountingPeriod("approve_reopen", { id: reopen.id, note: "Synthetic independent approval" }, ids.owner);
      await assert.rejects(legacyLock(previousDate, ids.owner), /correction window.*cannot move back/i);
      const corrected = await postCredit(correction);
      assert.deepEqual(await one("select table_name,operation,entry_date::text as day,actor_id from period_exception_postings where reopen_id=$1 and record_id=$2",
        [reopen.id, corrected.credit_id]), { table_name: "expense_supplier_credits", operation: "INSERT", day, actor_id: ids.accounts });
      await accountingPeriod("reclose", { id: reopen.id }, ids.owner);
      await assert.rejects(postCredit({ ...correction, reference_number: "CORE-REFUSED-CORRECTION" }), /without an approved reopen/i);
      assert.deepEqual(await lockState(), { locked: day, count: 1 });
    });
  });
});
