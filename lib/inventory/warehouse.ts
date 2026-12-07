import { z } from "zod";

export const stockReaders = ["owner", "admin", "inventory_manager", "factory_manager", "production_manager", "accounts"];
export const stockManagers = ["owner", "admin", "inventory_manager", "factory_manager"];
export const stockSigners = ["owner", "admin", "factory_manager"];
export const stockViews = {
  warehouse: "Warehouse map",
  ledger: "Stock ledger",
  packaging: "Packaging",
  counts: "Cycle counts",
  offcuts: "Short lengths",
  billets: "Billet identity",
} as const;

export const stockView = z.enum(["warehouse", "ledger", "packaging", "counts", "offcuts", "billets"]);
export type StockView = z.infer<typeof stockView>;
const uuid = z.string().guid();
const amount = z.number().finite();
const location = z.object({
  owner_type: z.string().optional(), owner_id: uuid.nullish(), custody: z.string().optional(),
  site_id: uuid.nullish(), rack_id: uuid.nullish(), location: z.string().nullish(),
});
const rack = z.object({ id: uuid, code: z.string(), name: z.string(), site_id: uuid.nullable(), bundles: z.number() });
const site = z.object({ id: uuid, name: z.string(), type: z.string() });
const base = z.object({ total: z.number().int().nonnegative(), page: z.number().int().positive() });
export const warehouseResult = base.extend({
  racks: z.array(rack), sites: z.array(site), rows: z.array(z.unknown()), summary: z.record(z.string(), z.unknown()),
});
export type WarehouseResult = z.infer<typeof warehouseResult>;
export const bundleRows = z.array(z.object({
  id: uuid, label: z.string().nullable(), profile_code: z.string(), profile_name: z.string(), profile_id: uuid,
  finish: z.string().nullable(), temper: z.string().nullable(), piece_length_m: amount.nullable(), pieces: amount,
  actual_kg: amount, theoretical_kg: amount.nullable(), status: z.string(), qc_status: z.string().nullable(),
  age_days: amount, reference_value: amount.nullable(), rack_id: uuid.nullable(), site_id: uuid.nullable(),
  location: z.string().nullable(), origin_type: z.string().nullable(), origin_reference: z.string().nullable(),
}));
export const ageingRows = z.array(z.object({ bucket: z.number(), bundles: z.number(), kg: amount, value: amount.nullable(), unpriced_kg: amount }));
export const ledgerRows = z.array(z.object({
  id: uuid, material_kind: z.string(), material_id: uuid, label: z.string(), unit: z.string(), source_quantity: amount,
  ledger_quantity: amount, source_pieces: amount.nullable(), ledger_pieces: amount, placement: location, state: z.string(),
}));
export const reconciliationRuns = z.array(z.object({
  business_date: z.string(),
  counts: z.object({ balance_differences: amount, opening_counts_due: amount, packaging_differences: amount }),
}));
export const countRows = z.array(z.object({
  rack_id: uuid, location_name: z.string(), interval_days: amount, priority: z.string(), next_due: z.string(), count_id: uuid.nullable(), status: z.string().nullable(),
}));
export const accuracyRows = z.array(z.object({ month_start: z.string(), observed: amount, matched: amount }));
export const packagingRows = z.array(z.object({
  id: uuid, label: z.string(), unit: z.string(), packaging_quantity: amount, inventory_quantity: amount.nullable(), state: z.string(),
}));
export const billetResult = base.extend({ rows: z.array(z.object({
  id: uuid, batch_number: z.string(), alloy: z.string(), temper: z.string().nullable(), total_weight_kg: amount,
  historical_available_kg: amount, foundry_batch_id: uuid.nullable(), outsourced_batch_id: uuid.nullable(),
  reconciled_at: z.string().nullable(), physical_available_kg: amount.nullable(), laboratory_requests: amount, incoming_releases: amount,
})) });

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const stockMutation = z.discriminatedUnion("command", [
  z.object({ command: z.literal("move"), batch: uuid, rack: text(1, 90), expected_location: text(0, 120), request: uuid, operation: z.enum(["putaway", "pick"]) }),
  z.object({ command: z.literal("rack"), site: uuid, code: text(2, 30), name: text(2, 80) }),
  z.object({ command: z.literal("schedule"), rack: uuid, interval: z.coerce.number().int().min(1).max(365), priority: z.enum(["high_value", "standard"]), due: date }),
  z.object({ command: z.literal("counts.open") }),
  z.object({ command: z.literal("opening.sign"), account: uuid, quantity: text(1, 20).pipe(z.coerce.number<string>().nonnegative()), pieces: text(1, 10).pipe(z.coerce.number<string>().int().nonnegative()).optional(), evidence: text(8, 240) }),
  z.object({ command: z.literal("transfer.document"), transfer: uuid, type: z.enum(["delivery_challan", "tax_invoice"]), reference: text(1, 120) }),
  z.object({ command: z.literal("billet.map"), legacy: uuid, lot_kind: z.enum(["foundry", "purchased"]), lot_number: text(1, 100), evidence: text(10, 2000) }),
  z.object({ command: z.literal("toll.return"), customer: uuid, job: uuid, quantity: text(1, 20).pipe(z.coerce.number<string>().positive()), reference: text(1, 60), request: uuid }),
  z.object({ command: z.literal("toll.billing"), dispatch: uuid, challan: text(1, 60), statement: text(1, 60),
    sac: z.string().regex(/^\d{6}$/), gst: text(1, 6).pipe(z.coerce.number<string>().min(0).max(100)), note: text(8, 240) }),
  z.object({ command: z.literal("clearance.rate"), profile: uuid, rate: text(1, 14).pipe(z.coerce.number<string>().positive()), evidence: text(8, 240) }),
]);

export const customerMetalMonth = z.object({
  customer: z.string(), month: z.string(), opening_kg: amount, closing_kg: amount, received_kg: amount, issued_kg: amount,
  profile_returned_kg: amount, scrap_returned_kg: amount, raw_returned_kg: amount, agreed_loss_kg: amount, net_reversals_kg: amount,
  custody: z.record(z.string(), amount),
});

export type StockActionState = { ok: boolean; message: string } | null;

export function stockQuantity(value: number | null, unit = "kg") {
  return value === null ? "Unavailable" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${unit}`;
}
