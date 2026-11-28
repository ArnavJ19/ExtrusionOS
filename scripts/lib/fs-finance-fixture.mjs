import { createHash } from "node:crypto";
import { addOperationsHelpers } from "./autopilot-batch5-operations-fixture.mjs";
import { createPhase4Fixture, ids, istDay } from "./fs-phase4-fixture.mjs";

export { ids, istDay };
export const sha256 = value => createHash("sha256").update(value).digest("hex");
export const upiReference = id => "EOS" + id.replaceAll("-", "");

export async function createFinanceFixture() {
  const f = addOperationsHelpers(await createPhase4Fixture());
  await f.db.exec("begin");
  const i = ids;
  await f.seed("update app_users set full_name='Accounts reviewer' where id=$1", [i.accounts]);
  const finance = (rpc, command, payload, actor = i.accounts) => f.call(rpc, command, payload, actor);
  const purchase = (command, payload, actor = i.owner) => finance("purchase_lifecycle_command", command, payload, actor);
  const bank = (command, payload, actor = i.accounts) => finance("fs_finance_bank", command, payload, actor);
  const tally = (command, payload, actor = i.accounts) => finance("ap_tally", command, payload, actor);

  async function merchant() {
    return bank("save_merchant", { upi_id: "finance-fixture@bank", payee_name: "ExtrusionOS Demo Works" }, i.owner);
  }
  async function promise({ invoice = i.inv2, amount = 9000, days = -2, disputed = 0 } = {}) {
    await f.seed(`insert into collection_promises(id,company_id,invoice_id,employee_id,original_due_date,due_date,amount,
      baseline_paid,baseline_cash,baseline_credited,disputed_amount)
      select $6,company_id,id,$2,due_date,$3,$4,amount_paid,0,credited_amount,$5 from invoices where id=$1`, [invoice, i.accounts, istDay(days), amount, disputed, f.next()]);
    return invoice;
  }
  async function statement({ date = istDay(-1), rows, key = "Finance statement", actor = i.accounts } = {}) {
    return finance("ap_cash", "bank_import", {
      source_name: "Demo operating bank.csv", file_fingerprint: sha256(key), account_label: "Operating account",
      rows: rows ?? [{ line_no: 2, txn_date: date, narration: `UPI ${upiReference(i.inv2)}`, reference: "930000000002", credit: "20000.00", debit: null }],
    }, actor);
  }
  async function comparison() {
    const id = f.next(), offer = f.next(), recommendation = f.next();
    const date = istDay(3);
    const payload = {
      unit: "kg", offered_quantity: 1000, unit_rate: 120, valid_until: istDay(10), delivery_date: date,
      specification_matches: true, exclusions: "", freight_mode: "included", gst_percent: 18, payment_terms: "30 days",
    };
    await f.seed(`insert into supplier_comparison_requests(id,company_id,title,specification,unit,quantity,required_by,created_by,request_payload)
      values($1,$2,'6063 clean extrusion scrap','Segregated 6063 scrap only','kg',1000,$3,$4,'{}')`, [id, i.company, date, i.owner]);
    await f.seed(`insert into supplier_comparison_offers(id,company_id,request_id,vendor_id,vendor_name_snapshot,source_reference,payload,created_by)
      values($1,$2,$3,$4,'Shree Nitriding Works','OFFER-102',$5,$6)`, [offer, i.company, id, i.vendor, payload, i.owner]);
    await f.seed(`insert into supplier_comparison_recommendations(id,company_id,request_id,offer_id,reason,comparison_snapshot,created_by)
      values($1,$2,$3,$4,'Grade, price and delivery reviewed','{}',$5)`, [recommendation, i.company, id, offer, i.owner]);
    return id;
  }
  async function scrapOrder() {
    const request = await comparison();
    const { order_id } = await finance("fs_finance_purchasing", "comparison_order", { request_id: request }, i.owner);
    const { order } = await purchase("order.load", { purchase_order_id: order_id });
    const line = order.lines[0].id;
    await finance("fs_finance_purchasing", "scrap_terms", {
      line_id: line, grade: "6063 clean scrap", metal_rate: 145, grade_discount: 25, rate_reference: "Fixture metal price sheet 102",
    }, i.owner);
    await purchase("order.issue", { purchase_order_id: order_id });
    const photo = f.next();
    await f.seed(`insert into technical_documents(id,company_id,document_type,linked_entity_type,linked_entity_id,file_name,file_url,mime_type,uploaded_by)
      values($1,$2,'inspection_photo','vendor',$3,'scrap-weighment.jpg','fixture/inspection/scrap-weighment.jpg','image/jpeg',$4)`, [photo, i.company, i.vendor, i.inventory]);
    return { request, order: order_id, line, photo };
  }
  function receiptInput(order, overrides = {}) {
    return {
      idempotency_key: f.next(), purchase_order_id: order.order, receipt_date: istDay(-1), reference: "GRN-SCRAP-0128",
      lines: [{ purchase_order_line_id: order.line, received_quantity: 500, accepted_quantity: 480, rejected_quantity: 20, held_quantity: 0 }],
      weighbridge: { ticket: "WB-00128", gross_kg: 9000, tare_kg: 8500, moisture_percent: 1, attachment_deduction_kg: 15, photo_id: order.photo },
      ...overrides,
    };
  }
  async function draftBill(order, { rate = 120, qty = 480 } = {}) {
    const source_hash = sha256(`supplier bill:${rate}:${qty}:${order.order}`);
    const document = await purchase("document.create", { source_hash, source_name: "source-bill.txt", proposal: {}, uncertain_fields: [] });
    const base = Math.round(qty * rate * 100) / 100, tax = Math.round(base * 18) / 100;
    const reviewed = {
      vendor_id: i.vendor, purchase_order_id: order.order, invoice_number: `METAL-${order.order.slice(-5)}`, invoice_date: istDay(-1), due_date: istDay(14),
      tax_amount: tax, freight_amount: 0, discount_amount: 0, total_amount: base + tax,
      lines: [{ purchase_order_line_id: order.line, quantity: qty, unit: "kg", rate, base_amount: base, tax_amount: tax }],
    };
    const revision = await purchase("document.review", { source_id: document.id, source_hash, expected_revision: 0, reviewed });
    const source = { source_hash, review_revision: revision.review_revision, review_hash: revision.review_hash };
    const bill = await purchase("bill.create", { source_id: document.id, ...source });
    return { bill, source };
  }
  async function postSupplierPayment(expense, amount = 15000, day = istDay(-1)) {
    await f.asUser("select public.transition_expense_approval($1,'approve','Checked supplier bill, original PO and approved receipt')", [expense], i.admin);
    const result = await f.asUser("select public.record_expense_payment_atomic($1,$2::jsonb,$3) data", [expense, {
      amount_paid: amount, payment_date: day, payment_method: "bank_transfer", reference_number: "930000000015", notes: "Supplier EFT fixture",
    }, f.next()], i.accounts);
    return result[0].data;
  }
  return { ...f, finance, purchase, bank, tally, merchant, promise, statement, comparison, scrapOrder, receiptInput, draftBill, postSupplierPayment };
}
