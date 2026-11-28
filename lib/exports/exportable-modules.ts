// FS-78: the database lists that can be exported to Excel or scheduled (no imports, so client screens can use it).
export const EXPORTABLE_MODULES = ["orders", "quotes", "dispatches", "production", "foundry", "foundry_external_sources", "foundry_scrap", "foundry_billets", "outsourced_billets",
  "packaging", "packaging_materials", "packaging_material_purchases", "packaging_job_materials", "inventory", "customers", "profiles", "quality", "invoices", "vendors", "tasks", "payments",
  "expenses", "expense_payments", "machines"] as const;
export type ExportableModule = (typeof EXPORTABLE_MODULES)[number];
export const isExportableModule = (value: string): value is ExportableModule => (EXPORTABLE_MODULES as readonly string[]).includes(value);
