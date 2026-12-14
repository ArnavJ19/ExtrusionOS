import { z } from "zod";

/** Phase 10 §29–31: one position over every stock state, integrity scan, measured vs theoretical kg, retail counter chain. */
const uuid = z.string().guid();
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === "" || value === null ? undefined : value), schema.optional());
const page = optional(z.coerce.number().int().min(1).max(1000));
const search = optional(z.string().trim().max(60, "Search for at most 60 characters"));

export const INVENTORY_READERS = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "dispatch_manager", "dispatch", "accounts",
  "quality", "viewer", "factory_manager", "inventory_manager"] as const;
export const RETAIL_DESIGNATORS = ["owner", "admin"] as const;
export const VALUE_READERS = ["owner", "admin", "accounts"] as const;

export const BUNDLE_STATES = ["available", "reserved", "quality_held", "in_transit", "dealer", "customer_owned", "retail"] as const;
export const BUNDLE_FILTERS = [...BUNDLE_STATES, "variance"] as const;
export const INTEGRITY_CODES = ["negative_balance", "ledger_drift", "over_allocated", "possible_duplicate", "ownership_mismatch", "unknown_position",
  "weight_variance", "stale_in_transit"] as const;

export const STATE_LABEL: Record<string, string> = {
  available: "Available", reserved: "Reserved", quality_held: "Quality-held", in_transit: "In transit", dealer: "Dealer stock",
  customer_owned: "Customer-owned", retail: "Retail counter", variance: "Weight outside tolerance",
};
export const INTEGRITY_LABEL: Record<(typeof INTEGRITY_CODES)[number], { label: string; meaning: string }> = {
  negative_balance: { label: "Negative balance", meaning: "A ledger account holds less than nothing at a position. New outflows like this are refused at commit." },
  ledger_drift: { label: "Bundle differs from its ledger", meaning: "The bundle's recorded kg or pieces do not equal what its ledger account explains." },
  over_allocated: { label: "Over-allocated", meaning: "Open reservations on the bundle exceed what it holds." },
  possible_duplicate: { label: "Possible duplicate movement", meaning: "The same source posted an identical movement more than once. Check before correcting." },
  ownership_mismatch: { label: "Ownership disagrees with the ledger", meaning: "The bundle's dealer does not match the owner on its latest ledger movement." },
  unknown_position: { label: "Position unknown", meaning: "The bundle has no site, rack or transfer recorded." },
  weight_variance: { label: "Measured kg outside tolerance", meaning: "Measured kg differs from length x section weight by more than the profile tolerance (else 5 %)." },
  stale_in_transit: { label: "In transit over 7 days", meaning: "A transfer was issued more than 7 days ago and is not fully received." },
};

export const inventoryAuthorityCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("register") }).strict(),
  z.object({ command: z.literal("sites") }).strict(),
  z.object({ command: z.literal("bundles"), state: optional(z.enum(BUNDLE_FILTERS)), site_id: optional(uuid), search, page }).strict(),
  z.object({ command: z.literal("integrity"), code: optional(z.enum(INTEGRITY_CODES)), page }).strict(),
  z.object({ command: z.literal("retail.sites") }).strict(),
  z.object({ command: z.literal("retail.trace"), stock_batch_id: uuid }).strict(),
  z.object({ command: z.literal("retail.reconciliation"), site_id: optional(uuid), page }).strict(),
  z.object({ command: z.literal("retail.designate"), site_id: uuid, label: z.string().trim().min(2, "Name the counter").max(80),
    note: optional(z.string().trim().min(3).max(300)) }).strict(),
  z.object({ command: z.literal("retail.remove"), site_id: uuid, reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(300) }).strict(),
]);
export type InventoryAuthorityCommand = z.input<typeof inventoryAuthorityCommandSchema>;
export const INVENTORY_AUTHORITY_READS = new Set(["register", "sites", "bundles", "integrity", "retail.sites", "retail.trace", "retail.reconciliation"]);

const num = z.coerce.number();
const nnum = num.nullable();
export const registerSchema = z.object({
  states: z.array(z.object({ state: z.string(), label: z.string(), authority: z.string(), ledger: z.string(), ledger_backed: z.boolean(),
    count: num, kg: nnum.optional(), quantity: nnum.optional(), unit: z.string() })),
  notes: z.array(z.string()),
});
export const sitesSchema = z.object({
  sites: z.array(z.object({ site_id: uuid.nullable(), site: z.string(), retail: z.boolean().nullable(), kg: num, bundles: num,
    states: z.record(z.string(), z.object({ count: num, kg: num })) })),
});
export const bundleRowSchema = z.object({
  id: uuid, bundle_number: z.string().nullable(), profile_code: z.string().nullable(), profile_name: z.string().nullable(), finish: z.string().nullable(),
  state: z.string(), site_id: uuid.nullable(), site_name: z.string().nullable(), rack: z.string().nullable(), owner_type: z.string().nullable(),
  owner_name: z.string().nullable(), pieces: num, length_m: nnum, measured_kg: num, theoretical_kg: nnum, variance_percent: nnum,
  tolerance_percent: num, reserved_kg: num, retail: z.boolean(),
});
export const bundlePageSchema = z.object({ rows: z.array(bundleRowSchema), total: num, page: num });
export const integrityPageSchema = z.object({
  counts: z.record(z.string(), num), total: num, page: num,
  rows: z.array(z.object({ code: z.enum(INTEGRITY_CODES), severity: z.enum(["critical", "review"]), record_type: z.string(), record_id: uuid,
    label: z.string().nullable(), detail: z.record(z.string(), z.unknown()) })),
});
const money = nnum.optional();
export const retailSitesSchema = z.object({
  sites: z.array(z.object({ site_id: uuid, label: z.string(), branch: z.string(), branch_type: z.string(), note: z.string().nullable(),
    designated_at: z.string(), designated_by: z.string().nullable(),
    on_hand: z.object({ bundles: num, kg: num, single_pieces: num }), received_30d: z.object({ lines: num, kg: num }),
    sold_30d: z.object({ sales: num, kg: num, invoiced: money, paid: money }) })),
  candidates: z.array(z.object({ site_id: uuid, branch: z.string(), branch_type: z.string() })),
  values_visible: z.boolean(),
});
export const balanceSchema = z.object({
  started_kg: num, merged_in_kg: num, transformation_variance_kg: num, sold_at_counter_kg: num, dispatched_otherwise_kg: num, on_hand_kg: num,
  scrapped_kg: num, consumed_against_reservations_kg: num, unexplained_kg: num, includes_merge: z.boolean(), basis: z.string(),
});
const financialSchema = z.object({ invoiced: num, paid: num, balance_due: num, invoices: num }).optional();
export const traceSchema = z.object({
  root: z.object({ id: uuid, bundle_number: z.string().nullable(), status: z.string(), kg: num, pieces: num, profile_code: z.string().nullable(),
    finish: z.string().nullable(), origin: z.string().nullable(), production_job_id: uuid.nullable() }),
  transfers: z.array(z.object({ transfer_id: uuid, transfer_number: z.string(), status: z.string(), line_state: z.string(), bundle: z.string().nullable(),
    kg: num, pieces: num, from: z.string().nullable(), to: z.string().nullable(), to_retail: z.boolean(), issued_at: z.string().nullable(),
    received_at: z.string().nullable(), document: z.string().nullable() })),
  transformations: z.array(z.object({ id: uuid, kind: z.string(), status: z.string(), input_kg: num, output_kg: num, variance_kg: num,
    variance_reason: z.string().nullable(), recorded_at: z.string(),
    outputs: z.array(z.object({ bundle_id: uuid, bundle: z.string().nullable(), pieces: num, kg: num })).nullable() })),
  bundles: z.array(z.object({ id: uuid, bundle_number: z.string().nullable(), status: z.string(), qc_status: z.string().nullable(), pieces: num, kg: num,
    piece_length_m: nnum, single_piece: z.boolean(), site: z.string().nullable(), retail: z.boolean(), sold: z.boolean() })),
  sales: z.array(z.object({ bundle_id: uuid, bundle: z.string().nullable(), posted_at: z.string(), kg: num, pieces: num, invoice_id: uuid,
    invoice_number: z.string().nullable(), invoice_status: z.string().nullable(), customer: z.string().nullable(),
    grand_total: money, amount_paid: money, balance_due: money })),
  balance: balanceSchema,
  financial: financialSchema,
});
export const reconciliationSchema = z.object({
  rows: z.array(z.object({ bundle_id: uuid, site: z.string().nullable(), transfer_number: z.string(), received_at: z.string().nullable(),
    trace: z.object({ root: traceSchema.shape.root, balance: balanceSchema, financial: financialSchema.nullable(), sales: num, bundles: num }) })),
  total: num, page: num, values_visible: z.boolean(),
});
export type Trace = z.infer<typeof traceSchema>;

export const kg = (v: number | null | undefined) => v === null || v === undefined ? "—" : `${v.toLocaleString("en-IN", { maximumFractionDigits: 3 })} kg`;
export const inr = (v: number | null | undefined) => v === null || v === undefined ? "—" : v.toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
/** A kg balance within half a gram is reconciled. */
export const reconciled = (unexplained: number) => Math.abs(unexplained) < 0.0005;
