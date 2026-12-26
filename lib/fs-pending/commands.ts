// Command schemas for the December 2026 gateways: stock changeover (FS-08/109), borrowed customer metal (FS-58) and GST
// submission and returns (FS-24). Input is checked here and again by the database, which takes the company, the person
// and the role from the session. Results are checked too, so a malformed answer is an error, never a zero (FS-41).
import { z } from "zod";

const uuid = z.string().guid();
const page = z.number().int().min(1).max(100000).optional();
const day = z.string().date();
const text = (min: number, max: number, label: string) => z.string().trim().min(min, `${label}: at least ${min} characters`).max(max, `${label}: at most ${max} characters`);
const kg = z.number().finite().positive("Enter a weight above zero").max(1_000_000);
const none = z.object({}).strict();
const saved = z.object({ id: uuid }).passthrough();
const count = z.number().int().min(0);
const amount = z.number().finite();

export const STOCK_KINDS = {
  inventory_item: "Central stores items", packaging: "Packaging material", maintenance_spare: "Maintenance spares", finished_stock: "Finished bundles", foundry_billet: "Physical billets",
  foundry_scrap: "Foundry scrap", foundry_source: "Purchased aluminium", short_length: "Offcuts and short lengths", legacy_billet: "Old billet lots",
} as const;
export type StockKind = keyof typeof STOCK_KINDS;
const kind = z.enum(Object.keys(STOCK_KINDS) as [StockKind, ...StockKind[]]);
export const LOT_OUTCOMES = {
  used_before_go_live: "Used before go-live", scrapped_before_go_live: "Scrapped before go-live", never_received: "Never received", entered_twice: "Entered twice",
} as const;
export type LotOutcome = keyof typeof LOT_OUTCOMES;
const outcome = z.enum(Object.keys(LOT_OUTCOMES) as [LotOutcome, ...LotOutcome[]]);

const stockKind = z.object({ kind, records: count, differences: count, unsigned: count, waiting: count,
  closed: z.object({ at: z.string(), by: z.string().nullable(), reason: z.string() }).nullable() });
export type StockKindState = z.infer<typeof stockKind>;
const lotRow = z.object({ id: uuid, lot: z.string(), alloy: z.string().nullable(), temper: z.string().nullable(), outcome, duplicate_of: z.string().nullable(), kg: amount, evidence: z.string(),
  status: z.enum(["proposed", "confirmed", "refused"]), proposed_by: z.string().nullable(), proposed_at: z.string(), mine: z.boolean(), decided_by: z.string().nullable(), decided_at: z.string().nullable(), note: z.string().nullable() });

const borrowStatus = z.enum(["requested", "approved", "refused", "cancelled", "replaced"]);
const borrowRow = z.object({ id: uuid, number: z.string(), customer: z.string(), job: z.string().nullable(), receipt: z.string(), kg: amount, replaced_kg: amount, outstanding_kg: amount, replace_by: day,
  overdue: z.boolean(), status: borrowStatus });
export type BorrowRow = z.infer<typeof borrowRow>;
const borrowRecord = borrowRow.extend({ customer_id: uuid, alloy: z.string(), job_id: uuid, order: z.string().nullable(), reason: z.string(), consent: z.string(), requested_by: z.string().nullable(), requested_at: z.string(),
  decided_by: z.string().nullable(), decided_at: z.string().nullable(), note: z.string().nullable(), can_decide: z.boolean(), can_cancel: z.boolean(), can_replace: z.boolean(),
  movements: z.array(z.object({ id: uuid, kind: z.enum(["borrow", "borrow_replace"]), kg: amount, reference: z.string().nullable(), by: z.string().nullable(), at: z.string() })) });
export type BorrowRecord = z.infer<typeof borrowRecord>;

export const GST_FIGURES = {
  b2b_count: "Registered buyers: invoices", b2b_taxable: "Registered buyers: taxable value", b2c_taxable: "Other buyers: taxable value", cgst: "CGST", sgst: "SGST and UTGST", igst: "IGST",
  credit_count: "Credit notes: number", credit_taxable: "Credit notes: taxable value", credit_tax: "Credit notes: tax",
} as const;
export type GstFigure = keyof typeof GST_FIGURES;
const figures = z.object(Object.fromEntries(Object.keys(GST_FIGURES).map(key => [key, amount])) as Record<GstFigure, typeof amount>).strict();
const submissionStatus = z.enum(["queued", "sending", "accepted", "tested", "needs_attention", "withdrawn"]);
export type SubmissionStatus = z.infer<typeof submissionStatus>;
const submissionRow = z.object({ id: uuid, kind: z.enum(["einvoice", "eway_bill"]), record_id: uuid, number: z.string().nullable(), status: submissionStatus, attempts: count, requested_by: z.string().nullable(),
  requested_at: z.string(), next_attempt_at: z.string().nullable(), message: z.string().nullable(), finished_at: z.string().nullable() });
const review = z.object({ id: uuid, version: count, status: z.enum(["prepared", "agreed", "returned", "replaced"]), acknowledgement: z.string(), filed_on: day, register: figures, filed: figures, explanation: z.string().nullable(),
  prepared_by: z.string().nullable(), mine: z.boolean(), prepared_at: z.string(), decided_by: z.string().nullable(), decided_at: z.string().nullable(), note: z.string().nullable(), register_changed: z.boolean() });
export type GstReview = z.infer<typeof review>;

type Command = { input: z.ZodType; output: z.ZodType; read?: true };
const define = <T extends Record<string, Record<string, Command>>>(value: T) => value;
export const PENDING_COMMANDS = define({
  stock_authority_command: {
    overview: { read: true, input: none, output: z.object({ can_close: z.boolean(), kinds: z.array(stockKind) }) },
    lots: { read: true, input: z.object({ page, status: z.enum(["proposed", "confirmed", "refused"]).optional() }).strict(),
      output: z.object({ rows: z.array(lotRow), total: count, page: count, waiting: count, can_decide: z.boolean() }) },
    close_kind: { input: z.object({ kind, reason: text(10, 500, "Reason") }).strict(), output: saved },
    reopen_kind: { input: z.object({ kind, reason: text(10, 500, "Reason") }).strict(), output: saved },
    propose_lot: { input: z.object({ request_id: uuid, lot_id: uuid, outcome, duplicate_of_id: uuid.optional(), evidence: text(10, 500, "Evidence") }).strict()
      .refine(v => (v.outcome === "entered_twice") === Boolean(v.duplicate_of_id), "Choose the lot it repeats"), output: saved },
    decide_lot: { input: z.object({ id: uuid, decision: z.enum(["confirmed", "refused"]), note: text(3, 300, "Note").optional() }).strict()
      .refine(v => v.decision === "confirmed" || Boolean(v.note), "Say why it is refused"), output: saved },
  },
  customer_metal_borrow_command: {
    list: { read: true, input: z.object({ page, status: borrowStatus.or(z.literal("overdue")).optional(), search: z.string().trim().max(60).optional(), customer_id: uuid.optional() }).strict(),
      output: z.object({ rows: z.array(borrowRow), total: count, page: count, summary: z.object({ requested: count, outstanding_kg: amount, overdue: count }) }) },
    receipts: { read: true, input: none, output: z.array(z.object({ receipt_id: uuid, customer_id: uuid, customer: z.string(), receipt: z.string(), alloy: z.string(), usable_kg: amount })) },
    get: { read: true, input: z.object({ id: uuid }).strict(), output: borrowRecord },
    request: { input: z.object({ request_id: uuid, receipt_id: uuid, borrowing_job_id: uuid, quantity_kg: kg, reason: text(10, 500, "Reason"), customer_consent: text(5, 300, "Customer consent"), replace_by: day }).strict(), output: saved },
    approve: { input: z.object({ id: uuid, note: text(3, 300, "Note").optional() }).strict(), output: saved },
    refuse: { input: z.object({ id: uuid, note: text(3, 300, "Note") }).strict(), output: saved },
    cancel: { input: z.object({ id: uuid, note: text(3, 300, "Note") }).strict(), output: saved },
    replace: { input: z.object({ id: uuid, request_id: uuid, quantity_kg: kg, reference: text(3, 60, "Reference") }).strict(), output: saved },
  },
  gst_compliance_command: {
    settings: { read: true, input: none, output: z.object({ einvoice_auto: z.boolean(), eway_auto: z.boolean(), reason: z.string().nullable(), updated_at: z.string().nullable(), updated_by: z.string().nullable(), can_change: z.boolean(),
      einvoice_applies: z.boolean(), eway_threshold: amount }) },
    save_settings: { input: z.object({ einvoice_auto: z.boolean(), eway_auto: z.boolean(), reason: text(10, 500, "Reason") }).strict(), output: z.object({ saved: z.literal(true) }) },
    queue: { read: true, input: z.object({ page, status: submissionStatus.optional() }).strict(),
      output: z.object({ rows: z.array(submissionRow), total: count, page: count, can_act: z.boolean(), counts: z.partialRecord(submissionStatus, count) }) },
    retry: { input: z.object({ id: uuid }).strict(), output: saved },
    withdraw: { input: z.object({ id: uuid, reason: text(5, 300, "Reason") }).strict(), output: saved },
    month: { read: true, input: z.object({ month: day }).strict(), output: z.object({ month: day, register: figures, actor_id: uuid,
      without_irn: z.array(z.object({ id: uuid, number: z.string(), date: day, total: amount })), reviews: z.array(review) }) },
    prepare_review: { input: z.object({ request_id: uuid, month: day, acknowledgement: text(5, 60, "Acknowledgement number"), filed_on: day, filed: figures, explanation: text(10, 1000, "Explanation").optional() }).strict(),
      output: z.object({ id: uuid }).passthrough() },
    decide_review: { input: z.object({ id: uuid, decision: z.enum(["agreed", "returned"]), note: text(3, 500, "Note").optional() }).strict()
      .refine(v => v.decision === "agreed" || Boolean(v.note), "Say what to correct"), output: saved },
  },
});
export type PendingGateway = keyof typeof PENDING_COMMANDS;
export type PendingCommand<G extends PendingGateway> = keyof (typeof PENDING_COMMANDS)[G] & string;
type Entry<G extends PendingGateway, C extends PendingCommand<G>> = (typeof PENDING_COMMANDS)[G][C] extends Command ? (typeof PENDING_COMMANDS)[G][C] : never;
export type PendingInput<G extends PendingGateway, C extends PendingCommand<G>> = z.input<Entry<G, C>["input"]>;
export type PendingOutput<G extends PendingGateway, C extends PendingCommand<G>> = z.output<Entry<G, C>["output"]>;

/** Screens refreshed after a change. */
export const PENDING_PATHS: Record<PendingGateway, string> = {
  stock_authority_command: "/inventory", customer_metal_borrow_command: "/inventory/customer-metal", gst_compliance_command: "/invoices",
};
export const STOCK_AUTHORITY_READERS = ["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "accounts", "quality"] as const;
export const METAL_BORROW_READERS = STOCK_AUTHORITY_READERS;
export const METAL_BORROW_WRITERS = ["owner", "admin", "inventory_manager", "factory_manager", "production_manager"] as const;
export const GST_QUEUE_READERS = ["owner", "admin", "accounts", "dispatch_manager", "dispatch"] as const;
export const GST_RETURN_ROLES = ["owner", "admin", "accounts"] as const;
