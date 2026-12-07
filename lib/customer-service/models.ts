import { z } from "zod";

export const identity = z.string().guid();
export const salesRoles = ["owner", "admin", "sales_manager", "sales"];
export const accountRoles = ["owner", "admin", "accounts"];
export const qualityRoles = ["owner", "admin", "quality"];
export const integrationRoles = ["owner", "admin"];
export const orderServiceRoles = [...new Set([...salesRoles, ...accountRoles, ...qualityRoles])];
export const commercialRoles = ["owner", "admin", "sales_manager"];
export const exportRoles = [...commercialRoles, "dispatch_manager"];

export const publicationKinds = ["drawing", "shade", "test_certificate", "issued_invoice", "packing_list"] as const;
export const exportDocumentKinds = ["proforma_invoice", "commercial_invoice", "packing_list", "certificate_of_origin",
  "test_certificate", "bill_of_lading", "shipping_bill", "insurance", "fumigation_certificate", "other"] as const;
export const webhookEvents = ["dispatch.released", "invoice.issued"] as const;
export const exportStatuses = ["draft", "confirmed", "production", "packing", "shipped", "in_transit", "delivered", "completed", "cancelled"] as const;
export const exportPaymentStatuses = ["pending", "lc_received", "advance_received", "partial", "full", "overdue"] as const;
export const incoterms = ["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"] as const;
export const shippingModes = ["sea", "air", "road", "courier"] as const;
export const currencies = ["USD", "EUR", "GBP", "AED", "SAR", "AUD", "INR"] as const;
export const dateInput = z.string().date();

export type Search = Record<string, string | string[] | undefined>;
export function serviceFilters(search: Search) {
  return {
    page: z.coerce.number().int().min(1).max(10000).catch(1).parse(search.page),
    search: typeof search.search === "string" ? search.search.trim().slice(0, 80) : "",
    id: identity.safeParse(search.id).data,
    order: identity.safeParse(search.order).data,
    quote: identity.safeParse(search.quote).data,
    customer: identity.safeParse(search.customer).data,
    dealer: identity.safeParse(search.dealer).data
  };
}

export function serviceHref(path: string, filters: Record<string, string | number | boolean | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  return query.size ? `${path}?${query}` : path;
}

export const displayStatus = (value: string) => value.replaceAll("_", " ");
export const localNumber = (value: number, digits = 2) => value.toLocaleString("en-IN", { maximumFractionDigits: digits });
export const rupees = (value: number) => value.toLocaleString("en-IN", { style: "currency", currency: "INR" });

export type OrderCard = { id: string; order_number: string; order_date: string; stage: string; expected_dispatch_date: string | null };
export type Approval = { id: string; kind: "drawing" | "shade"; label: string; revision: number; decision: string | null;
  decision_note: string | null; decided_at: string | null };
export type PortalTracking = OrderCard & {
  can_respond: boolean;
  milestones: { id: string; stage: string; changed_at: string }[];
  shipments: { id: string; dispatch_number: string | null; dispatch_date: string; delivery_status: string; weight_kg: number; departed_at: string }[];
  documents: { id: string; kind: "file" | "invoice" | "packing"; label: string }[];
  approvals: Approval[];
  requests: { id: string; reference: string; status: string; created_at: string }[];
};
export type Statement = {
  outstanding: number; total: number;
  rows: { id: string; invoice_number: string; invoice_date: string; due_date: string | null; grand_total: number;
    amount_paid: number; credited_amount: number; balance_due: number; status: string; pdf_available: boolean; pay_available: boolean }[];
};
export type DealerScheme = { quarter_start: string; slabs: { kg: number; discount: number }[]; target: number | null;
  turnover: number | null; earned_percent: number | null };
export type DealerHome = {
  slab: string | null;
  catalog: { profile_id: string; profile_code: string; profile_name: string; rate: number; favourite: boolean;
    factory_kg: number; held_kg: number; review_batches: number }[];
  orders: { id: string; order_number: string; status: string; expected_delivery_date: string | null;
    pricing: { quantity_discount: number; estimated_subtotal: number } | null;
    shipments: { id: string; shipment_number: string; status: string }[] | null }[];
  scheme: DealerScheme | null;
  account_access: boolean;
};
export type DealerOptions = {
  dealers: { id: string; dealer_code: string; dealer_name: string }[];
  customers: { id: string; name: string }[];
  profiles: { id: string; profile_code: string; profile_name: string }[];
};
export type DealerDetail = {
  account: { customer_id: string; slab_label: string } | null;
  rates: { profile_code: string; profile_name: string; rate: number }[];
  schemes: (Pick<DealerScheme, "quarter_start" | "target" | "slabs"> & { turnover_discount: number })[];
};
export type Obligation = { id: string; title: string; owner_id: string; owner_name: string; lead_days: number;
  reference: string; version: number; expires_on: string; days_remaining: number; last_reminder: number | null };
export type Certificate = { version: number; reference: string; expires_on: string; recorded_at: string; recorded_by: string };
export type StaffOrder = {
  id: string; order_number: string; quote_id: string | null;
  files: (Omit<Approval, "kind"> & { kind: typeof publicationKinds[number]; decision_by: string | null })[];
  reorders: { id: string; request_number: string; description: string; status: string;
    reorder_lines: { id: string; profile_code: string | null; description: string | null; kg: number | null;
      pieces: number | null; length_m: number | null }[] | null }[];
  ncrs: { id: string; ticket_number: string; description: string; closed_at: string | null; closure_note: string | null; photo_count: number }[];
  invoices: { id: string; invoice_number: string; balance_due: number; expires_at: string | null }[];
};
export type Integrations = {
  keys: { id: string; label: string; key_prefix: string; per_minute: number; expires_at: string; revoked_at: string | null }[];
  access: { id: number; label: string; status: number; resource: string; accessed_at: string }[];
  subscriptions: { id: string; destination: string; events: string[]; revoked_at: string | null }[];
  deliveries: { id: string; event: string; status: string; attempts: number; last_result: string | null }[];
};
export type CommercialOptions = { quotes: { id: string; quote_number: string }[];
  orders: { id: string; order_number: string; quote_id: string | null }[] };
type CommercialLink = { id: string; quote_id: string | null; quote_number: string | null;
  order_number: string | null; link_needs_review: boolean; status: string };
export type TenderLink = CommercialLink & { tender_number: string; tender_title: string; issuing_authority: string;
  submission_deadline: string; converted_order_id: string | null };
export type ExportOrder = CommercialLink & { order_id: string | null; export_customer_name: string; destination_country: string;
  incoterm: string; port_of_loading: string | null; port_of_discharge: string | null; shipment_mode: string;
  container_number: string | null; seal_number: string | null; shipping_bill_number: string | null; commercial_invoice_number: string | null;
  total_value: number; currency: string; payment_status: string | null; estimated_ship_date: string | null; actual_ship_date: string | null;
  documents: { id: string; document_type: string; status: string; downloadable: boolean }[] };

export type ServiceResult = { message: string; success: boolean; secret?: string; reference?: string };
