export const entityTypes = [
  { type: "order", table: "orders", label: "Order", url: "/orders/{id}" },
  { type: "quote", table: "quotes", label: "Quotation", url: "/quotes/{id}" },
  { type: "invoice", table: "invoices", label: "Invoice", url: "/invoices/{id}" },
  { type: "payment", table: "payments", label: "Payment", url: "/payments/{id}" },
  { type: "task", table: "tasks", label: "Task", url: "/tasks/{id}" },
  { type: "production_job", table: "production_jobs", label: "Production job", url: "/production/{id}" },
  { type: "inventory_item", table: "inventory_items", label: "Inventory item", url: "/inventory/{id}" },
  { type: "die", table: "dies", label: "Die", url: "/dies/{id}" },
  { type: "dispatch", table: "dispatches", label: "Dispatch", url: "/dispatches/{id}" },
  { type: "quality_inspection", table: "quality_inspections", label: "Quality inspection", url: "/quality/{id}" },
  { type: "customer", table: "customers", label: "Customer", url: "/customers/{id}" },
  { type: "dealer_order", table: "dealer_orders", label: "Dealer order", url: "/dealer-orders/{id}" },
  { type: "profile", table: "aluminium_profiles", label: "Profile", url: "/profiles/{id}" },
  { type: "vendor", table: "vendors", label: "Vendor", url: "/vendors/{id}" },
  { type: "machine", table: "machines", label: "Machine", url: "/machines/{id}" },
  { type: "breakdown_log", table: "breakdown_logs", label: "Breakdown", url: "/maintenance/breakdowns/{id}" },
  { type: "company", table: "companies", label: "Company", url: "/settings" },
  { type: "foundry_batch", table: "foundry_batches", label: "Foundry heat", url: "/foundry/{id}" },
  { type: "outsourced_billet_batch", table: "outsourced_billet_batches", label: "Purchased billet lot", url: "/foundry/outsourced-billets/{id}" },
  { type: "lab_request", table: "lab_requests", label: "Laboratory request", url: "/tasks/specialist/lab/{id}" },
  { type: "weighing_session", table: "weighing_sessions", label: "Weighing session", url: "/tasks/specialist/weighing/{id}" },
  { type: "purchase_receipt", table: "purchase_receipts", label: "Purchase receipt weighing", url: "/inventory/weighing/purchase_receipt/{id}" },
  { type: "app_user", table: "app_users", label: "Staff access", url: "/settings/access" },
  { type: "invitation", table: "invitations", label: "Staff invitation", url: "/settings/access" }
] as const;

export function entityType(value: string | null | undefined) {
  const key = value?.trim().toLowerCase();
  return entityTypes.find(entry => entry.type === key || entry.table === key) ?? null;
}

/** Builds a path, not an authorization decision. Consumers must verify access
 * and current record existence before offering an actionable link. */
export function entityLink(type: string | null | undefined, id: string | null | undefined) {
  const entry = entityType(type);
  if (!entry || !id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  return { type: entry.type, label: entry.label, href: entry.url.replace("{id}", encodeURIComponent(id)) };
}
