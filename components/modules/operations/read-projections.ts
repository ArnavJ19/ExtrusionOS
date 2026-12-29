import type { ModuleConfig, ModuleKey } from "./module-config";

const supportColumns: Partial<Record<ModuleKey, string[]>> = {
  customers: ["phone", "whatsapp_number", "email", "gst_number", "customer_type"],
  dispatches: ["dispatch_date", "delivery_status", "updated_at"],
  expenses: ["approval_status", "source_table", "source_record_id", "deleted_at"],
  inventory: ["current_stock", "reorder_level", "updated_at"],
  invoices: ["status", "due_date", "balance_due", "grand_total", "updated_at"],
  orders: ["priority", "current_stage", "expected_dispatch_date", "order_value"],
  outsourced_billets: ["purchase_receipt_line_id", "receipt_lot_label", "supplier_heat_number"],
  packaging: ["updated_at"],
  production: ["status", "planned_date", "planned_quantity_kg", "actual_quantity_kg", "die_id", "updated_at"],
  profiles: ["section_weight_kg_per_m", "standard_length_m"],
  quality: ["status", "surface_finish_ok", "profile_stock_batch_id", "updated_at"],
  quotes: ["customer_id"],
  vendors: ["phone", "email"],
};

const versionedForms = new Set<ModuleKey>(["foundry", "foundry_external_sources", "foundry_scrap", "quality", "packaging_material_purchases"]);

function projection(paths: (string | undefined)[], joins?: string) {
  const columns = [...new Set(paths.filter((path): path is string => Boolean(path && /^[a-z][a-z0-9_]*$/.test(path))))];
  return [...columns, ...(joins ? [joins] : [])].join(", ");
}

export function moduleReadProjection(config: ModuleConfig, detail = false) {
  const { card } = config;
  if (detail && config.select) return config.select;
  return projection([
    "id", config.groupField, config.defaultSort.column,
    card.titlePath, card.subtitlePath, card.badgePath, ...card.meta.map((field) => field.path),
    ...(supportColumns[config.key] ?? []),
    ...(detail ? (config.detailSections?.flatMap((section) => section.fields.map((field) => field.path)) ??
      config.columns.map((column) => column.path)) : []),
  ], config.joins);
}

/** Values a form keeps and saves without showing a box for them, such as an order's stage or a customer's shipping address. */
export function hiddenFormValues(config: ModuleConfig) {
  const boxes = new Set((config.fields ?? []).map((field) => field.name));
  return Object.keys(config.defaultValues ?? {}).filter((name) => !boxes.has(name));
}

export function moduleFormProjection(config: ModuleConfig) {
  return projection([
    // Loaded too: a value that is not loaded is saved back as blank, which erases it.
    ...hiddenFormValues(config),
    "id", config.numberField, ...(config.fields ?? []).filter((field) => !field.formOnly).map((field) => field.name),
    ...(versionedForms.has(config.key) ? ["updated_at"] : []),
    ...(config.key === "packaging_materials" ? ["current_stock"] : []),
  ]);
}
