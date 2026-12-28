// FS-40 / FS-138: which record each printed QR code stands for, and when that record still counts as issued.
// The public page shows only the issuer, the printed number, the date and a revision; never an amount or a name.
import type { verificationKinds } from "./verification.ts";

export type VerificationKind = (typeof verificationKinds)[number];
type Row = Record<string, unknown>;
type Source = {
  table: string; columns: string;
  number: (row: Row) => string; date: (row: Row) => string;
  /** Whether the paper still matches the record: issued, not reversed, and the same revision. */
  current: (row: Row, version: number) => boolean;
  /** Where staff open the record after signing in. */
  href: (row: Row, id: string) => string;
};

const text = (value: unknown) => String(value ?? "");
const day = (value: unknown) => text(value).slice(0, 10);
const oneOf = (value: unknown, allowed: string[]) => allowed.includes(text(value));
const first = (version: number) => version === 1;
const LEFT_FACTORY = ["dispatched", "in_transit", "delivered"];

const dispatchPaper: Source = {
  table: "dispatches", columns: "dispatch_number,dispatch_date,delivery_status",
  number: row => text(row.dispatch_number), date: row => day(row.dispatch_date),
  current: (row, version) => first(version) && oneOf(row.delivery_status, LEFT_FACTORY), href: (_row, id) => `/dispatches/${id}`,
};

export const VERIFICATION_SOURCES: Record<VerificationKind, Source> = {
  quote: { table: "quotes", columns: "quote_number,quote_date,revision_number,status,deleted_at", number: row => text(row.quote_number), date: row => day(row.quote_date),
    current: (row, version) => Number(row.revision_number ?? 1) === version && oneOf(row.status, ["sent", "customer_approved", "converted_to_order"]), href: (_row, id) => `/quotes/${id}` },
  invoice: { table: "invoices", columns: "invoice_number,invoice_date,status,issued_at,deleted_at", number: row => text(row.invoice_number), date: row => day(row.invoice_date),
    current: (row, version) => first(version) && Boolean(row.issued_at) && oneOf(row.status, ["generated", "sent", "partially_paid", "paid", "overdue"]), href: (_row, id) => `/invoices/${id}` },
  challan: dispatchPaper,
  "packing-list": dispatchPaper,
  "test-certificate": dispatchPaper,
  "gate-pass": dispatchPaper,
  "credit-note": { table: "credit_notes", columns: "credit_note_number,credit_date,status,invoice_id", number: row => text(row.credit_note_number), date: row => day(row.credit_date),
    current: (row, version) => first(version) && row.status === "issued" && typeof row.invoice_id === "string", href: row => `/invoices/${text(row.invoice_id)}#receivable-reconciliation` },
  "scrap-invoice": { table: "scrap_sales", columns: "invoice_number,invoice_date,cancelled_at", number: row => text(row.invoice_number), date: row => day(row.invoice_date),
    current: (row, version) => first(version) && Boolean(row.invoice_number) && !row.cancelled_at, href: () => "/foundry/scrap-sales" },
  "payment-voucher": { table: "expense_payments", columns: "id,payment_date,status,expense_ledger_id", number: row => paymentVoucherNumber(text(row.id)), date: row => day(row.payment_date),
    current: (row, version) => first(version) && row.status !== "reversed", href: row => `/expenses/${text(row.expense_ledger_id)}` },
  statement: { table: "customer_statements", columns: "period_start,period_end,status", number: row => `Statement ${day(row.period_start)} to ${day(row.period_end)}`, date: row => day(row.period_end),
    current: (row, version) => first(version) && row.status !== "skipped", href: () => "/payments/statements" },
  "rate-card": { table: "rate_cards", columns: "card_number,rate_day", number: row => text(row.card_number), date: row => day(row.rate_day), current: (_row, version) => first(version), href: (_row, id) => `/quotes/rate-cards/${id}` },
  "job-work-challan": { table: "finishing_jobs", columns: "id,sent_date,status", number: row => `Job-work ${text(row.id).slice(0, 8).toUpperCase()}`, date: row => day(row.sent_date),
    current: (row, version) => first(version) && Boolean(row.sent_date) && row.status !== "not_required", href: (_row, id) => `/production/finishing/${id}` },
  "system-quote": { table: "system_configurations", columns: "configuration_number,updated_at,status", number: row => text(row.configuration_number), date: row => day(row.updated_at),
    // The version is the second the configuration was last changed, so a later edit retires the printed copy.
    current: (row, version) => Math.floor(Date.parse(text(row.updated_at)) / 1000) === version && row.status !== "cancelled", href: (_row, id) => `/systems-configurator/projects/${id}` },
};

export const paymentVoucherNumber = (id: string) => `PV-${id.slice(0, 8).toUpperCase()}`;

export type VerifiedDocument = { number: string; date: string; version?: number; href: string };

/** The facts the public page may show, or null when the paper no longer matches an issued record. */
export function verifiedDocument(kind: VerificationKind, version: number, id: string, row: Row | null): VerifiedDocument | null {
  const source = VERIFICATION_SOURCES[kind];
  if (!row || row.deleted_at || !source.current(row, version)) return null;
  return { number: source.number(row), date: source.date(row), version: kind === "quote" ? version : undefined, href: source.href(row, id) };
}
