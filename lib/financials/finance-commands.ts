import { z } from "zod";

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const page = z.number().int().min(1).max(100000).optional();
const note = (min: number) => z.string().trim().min(min).max(500);

export const financeBankCommands = {
  bank_setup: z.object({}).strict(),
  bank_debits: z.object({ page }).strict(),
  save_merchant: z.object({
    upi_id: z.string().trim().regex(/^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,40}$/),
    payee_name: z.string().trim().min(2).max(80),
  }).strict(),
  record_balance: z.object({ statement_id: uuid, balance: z.number().min(-1000000000).max(1000000000) }).strict(),
  match_debit: z.object({ line_id: uuid, payment_id: uuid }).strict(),
};

export const financeCollectionCommands = {
  collection_queue: z.object({ page, search: z.string().trim().max(100).optional(), mode: z.enum(["all", "action", "msme"]).optional() }).strict(),
  collection_terms: z.object({
    invoice_id: uuid, interest_apr: z.number().min(0).max(100).optional(), msme_deadline: date.optional(), note: note(10),
  }).strict(),
};

export const financePurchaseCommands = {
  comparison_purchase: z.object({ request_id: uuid }).strict(),
  comparison_order: z.object({ request_id: uuid }).strict(),
  purchase_trace: z.object({ order_id: uuid }).strict(),
  vendor_ledger: z.object({ vendor_id: uuid, page }).strict(),
  scrap_terms: z.object({
    line_id: uuid, grade: z.string().trim().min(2).max(80), metal_rate: z.number().positive().max(1000000),
    grade_discount: z.number().min(0).max(1000000), rate_reference: z.string().trim().min(2).max(120),
  }).strict(),
  match_review: z.object({ bill_id: uuid }).strict(),
  approve_match: z.object({ bill_id: uuid, fingerprint: z.string().regex(/^[a-f0-9]{32}$/), reason: note(10) }).strict(),
  tax_review: z.object({ bill_id: uuid, tds_review: z.boolean(), tcs_review: z.boolean(), note: note(5) }).strict(),
};

export const financeTallyCommands = { reconciliation: z.object({ period_end: date, page }).strict() };

export const FINANCE_READS = ["bank_setup", "bank_debits", "collection_queue", "comparison_purchase", "purchase_trace", "vendor_ledger", "match_review", "reconciliation"];
export const FINANCE_ROLES = ["owner", "admin", "accounts"];
