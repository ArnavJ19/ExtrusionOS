// FS-40 / FS-138: every printed document type carries a code that verifies the issued record and nothing else.
import assert from "node:assert/strict";
import test from "node:test";
import { documentVerificationLink, parseDocumentVerification, verificationKinds } from "../lib/pdf/verification.ts";
import { VERIFICATION_SOURCES, verifiedDocument } from "../lib/pdf/verification-records.ts";
import { invoiceMessage } from "../lib/workflow/transaction-communication.ts";
import { buildRateCardPdf } from "../lib/pdf/rate-card-pdf.ts";

const company = "7e500000-0000-4000-8000-000000000001", id = "7e500000-0000-4000-8000-0000000000aa";
const origin = "https://erp.example.com", secret = "test-secret-with-enough-length-123456";
const issued = {
  quote: { quote_number: "QT-1", quote_date: "2026-12-01", revision_number: 3, status: "sent" },
  invoice: { invoice_number: "INV-1", invoice_date: "2026-12-01", status: "generated", issued_at: "2026-12-01T10:00:00Z" },
  challan: { dispatch_number: "DSP-1", dispatch_date: "2026-12-01", delivery_status: "dispatched" },
  "credit-note": { credit_note_number: "CN-1", credit_date: "2026-12-01", status: "issued", invoice_id: id },
  "scrap-invoice": { invoice_number: "SCR-1", invoice_date: "2026-12-01", cancelled_at: null },
  "payment-voucher": { id, payment_date: "2026-12-01", status: "posted", expense_ledger_id: id },
  statement: { period_start: "2026-11-01", period_end: "2026-11-30", status: "sent" },
  "rate-card": { card_number: "RC-1", rate_day: "2026-12-01" },
  "job-work-challan": { id, sent_date: "2026-12-01", status: "sent_to_vendor" },
  "system-quote": { configuration_number: "SYS-1", updated_at: "2026-12-01T10:00:00Z", status: "quoted" },
};
for (const kind of ["packing-list", "test-certificate", "gate-pass"]) issued[kind] = issued.challan;
const stale = {
  quote: { revision_number: 4 }, invoice: { status: "cancelled" }, challan: { delivery_status: "pending" }, "credit-note": { status: "reversed" }, "scrap-invoice": { cancelled_at: "2026-12-02" },
  "payment-voucher": { status: "reversed" }, statement: { status: "skipped" }, "job-work-challan": { sent_date: null }, "system-quote": { updated_at: "2026-12-02T10:00:00Z" },
};
for (const kind of ["packing-list", "test-certificate", "gate-pass"]) stale[kind] = stale.challan;
const versionOf = kind => kind === "quote" ? 3 : kind === "system-quote" ? Date.parse("2026-12-01T10:00:00Z") / 1000 : 1;

test("every document type has a source, a signed link and an answer that ends when the record changes", () => {
  assert.deepEqual(Object.keys(VERIFICATION_SOURCES).sort(), [...verificationKinds].sort());
  for (const kind of verificationKinds) {
    const version = versionOf(kind), link = documentVerificationLink([kind, company, id, version], origin, secret);
    assert.ok(link, kind);
    assert.deepEqual(parseDocumentVerification(link.split("/").at(-1), secret), [kind, company, id, version]);
    assert.equal(parseDocumentVerification(link.split("/").at(-1), `${secret}x`), null);
    const answer = verifiedDocument(kind, version, id, issued[kind]);
    assert.ok(answer?.number && answer.href.startsWith("/"), kind);
    assert.match(answer.date, /^2026-1[12]-\d{2}$/, kind);
    assert.deepEqual(Object.keys(answer).sort(), ["date", "href", "number", "version"], kind);
    assert.equal(verifiedDocument(kind, version, id, null), null, kind);
    if (stale[kind]) assert.equal(verifiedDocument(kind, version, id, { ...issued[kind], ...stale[kind] }), null, `stale ${kind}`);
    assert.equal(verifiedDocument(kind, version + 1, id, issued[kind]), null, `other version of ${kind}`);
  }
});

test("a source never reads an amount, a customer or a cost", () => {
  for (const [kind, source] of Object.entries(VERIFICATION_SOURCES)) assert.doesNotMatch(source.columns, /amount|total|rate(?!_day)|cost|margin|customer_name|price/, kind);
});

test("a customer message carries the check link only when there is one", () => {
  const invoice = { invoice_id: id, invoice_number: "INV-1", invoice_date: "2026-12-01", customer_name: "Shree", recipient_phone: null, supplier_name: "Omalco", grand_total: 1180,
    document_path: `/api/pdf/invoice/${id}`, status: "generated", delivery_state: "prepared_only", fingerprint: "a".repeat(32) };
  assert.doesNotMatch(invoiceMessage(invoice), /Check this invoice/);
  const link = documentVerificationLink(["invoice", company, id, 1], origin, secret);
  assert.ok(invoiceMessage(invoice, link).includes(`Check this invoice: ${link}\n`));
});

test("a rate card prints the code", async () => {
  const card = { card_number: "RC-1", customer_name: "Shree", rate_day: "2026-12-01", valid_until: "2026-12-08", gst_percent: 18, company: { name: "Omalco" },
    lines: [{ families: "Sliding", alloy: "6063", finish: "mill", finish_label: "Mill finish", rate_per_kg: 250 }] };
  const plain = await buildRateCardPdf(card), marked = await buildRateCardPdf({ ...card, verificationHref: documentVerificationLink(["rate-card", company, id, 1], origin, secret) });
  // The code is drawn as filled squares, so the page with one holds far more drawing than the page without.
  assert.ok(marked.length > plain.length + 1000, `${marked.length} against ${plain.length}`);
});
