export const entityTypes = [
  { type: "order", table: "orders", label: "Order", url: "/orders/{id}" },
  { type: "quote", table: "quotes", label: "Quotation", url: "/quotes/{id}" },
  { type: "invoice", table: "invoices", label: "Invoice", url: "/invoices/{id}" },
  { type: "payment", table: "payments", label: "Payment", url: "/payments/{id}" },
  { type: "task", table: "tasks", label: "Task", url: "/tasks/{id}" },
  { type: "improvement_suggestion", table: "improvement_suggestions", label: "Improvement suggestion", url: "/tasks/improvement/suggestions/{id}" },
  { type: "production_job", table: "production_jobs", label: "Production job", url: "/production/{id}" },
  { type: "inventory_item", table: "inventory_items", label: "Inventory item", url: "/inventory/{id}" },
  { type: "die", table: "dies", label: "Die", url: "/dies/{id}" },
  { type: "dispatch", table: "dispatches", label: "Dispatch", url: "/dispatches/{id}" },
  { type: "packed_bundle", table: "packing_list_items", label: "Packed bundle", url: "/dispatches/bundles/{id}" },
  { type: "shipment", table: "shipments", label: "Shipment", url: "/shipments/{id}" },
  { type: "measuring_instrument", table: "measuring_instruments", label: "Measuring instrument", url: "/quality/workflows/instruments/{id}" },
  { type: "purchase_order", table: "purchase_orders", label: "Purchase order", url: "/vendors/purchasing/{id}" },
  { type: "expense", table: "expense_ledger", label: "Expense", url: "/expenses/{id}" },
  { type: "quality_inspection", table: "quality_inspections", label: "Quality inspection", url: "/quality/{id}" },
  { type: "quality_sample", table: "qc_sample_requirements", label: "In-process sample", url: "/quality/samples/{id}" },
  { type: "profile_stock_batch", table: "profile_stock_batches", label: "Finished-stock batch", url: "/inventory/stock-balances/{id}" },
  { type: "customer", table: "customers", label: "Customer", url: "/customers/{id}" },
  { type: "customer_project", table: "customer_projects", label: "Customer project", url: "/customers/projects/{id}" },
  { type: "dealer_order", table: "dealer_orders", label: "Dealer order", url: "/dealer-orders/{id}" },
  { type: "profile", table: "aluminium_profiles", label: "Profile", url: "/profiles/{id}" },
  { type: "vendor", table: "vendors", label: "Vendor", url: "/vendors/{id}" },
  { type: "machine", table: "machines", label: "Machine", url: "/machines/{id}" },
  { type: "breakdown_log", table: "breakdown_logs", label: "Breakdown", url: "/maintenance/breakdowns/{id}" },
  { type: "company", table: "companies", label: "Company", url: "/settings" },
  { type: "foundry_batch", table: "foundry_batches", label: "Foundry heat", url: "/foundry/{id}" },
  { type: "outsourced_billet_batch", table: "outsourced_billet_batches", label: "Purchased billet lot", url: "/foundry/outsourced-billets/{id}" },
  { type: "lab_request", table: "lab_requests", label: "Laboratory request", url: "/quality/workflows/lab/{id}" },
  { type: "weighing_session", table: "weighing_sessions", label: "Weighing session", url: "/dispatches/workflows/weighbridge/{id}" },
  { type: "purchase_receipt", table: "purchase_receipts", label: "Purchase receipt weighing", url: "/inventory/weighing/purchase_receipt/{id}" },
  { type: "app_user", table: "app_users", label: "Staff access", url: "/settings/access" },
  { type: "finishing_job", table: "finishing_jobs", label: "Finishing receipt", url: "/production/finishing/{id}" },
  { type: "packaging_job", table: "packaging_jobs", label: "Packaging job", url: "/packaging/{id}" },
  { type: "packaging_material", table: "packaging_materials", label: "Packaging material", url: "/packaging/materials/{id}" },
  { type: "packaging_purchase", table: "packaging_material_purchases", label: "Packaging purchase receipt", url: "/packaging/purchases/{id}" },
  { type: "stock_transfer", table: "stock_transfers", label: "Warehouse transfer", url: "/inventory/workflows/warehouse-transfers/{id}" },
  { type: "trade_doc", table: "trade_docs", label: "Dealer document", url: "/ims/documents/{id}" },
  { type: "cycle_count", table: "cycle_counts", label: "Cycle count", url: "/inventory/workflows/cycle-counts/{id}" },
  { type: "bundle_transformation", table: "bundle_transformations", label: "Bundle transformation", url: "/inventory/workflows/bundle-transformations/{id}" },
  { type: "cutting_run", table: "cutting_actual_runs", label: "Cutting run", url: "/production/cutting/rules" },
  { type: "material_disposition", table: "material_dispositions", label: "Material disposition", url: "/quality" },
  { type: "connected_return_receipt", table: "connected_return_receipts", label: "Return receipt", url: "/dispatches" },
  { type: "foundry_external_source", table: "foundry_external_aluminium_sources", label: "Foundry external source", url: "/foundry/external-sources/{id}" },
  { type: "foundry_scrap", table: "foundry_aluminium_scrap", label: "Foundry scrap", url: "/foundry/scrap/{id}" },
  { type: "foundry_billet", table: "foundry_billets", label: "Physical billet", url: "/foundry/billets/{id}" },
  { type: "scrap_lot_outflow", table: "scrap_lot_outflows", label: "Scrap lot withdrawal", url: "/foundry/scrap" },
  { type: "scrap_record", table: "scrap_records", label: "Production scrap posting", url: "/production" },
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
