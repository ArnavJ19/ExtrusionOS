export type CoreExportPlanItem = {
  table: string;
  /** Relation to read instead of the table, for tables whose sensitive columns are granted only through a view. */
  source?: string;
  skipReason?: string;
};

export const moduleExportTables: Record<string, string> = {
  customers: "customers", profiles: "aluminium_profiles", dies: "dies", quotes: "quotes", orders: "orders",
  dispatches: "dispatches", invoices: "invoices", payments: "payments", inventory: "inventory_items",
  production_jobs: "production_jobs", quality_inspections: "quality_inspections", vendors: "vendors", documents: "documents"
};

export type CoreExportManifest = {
  successful: { table: string; rows: number }[];
  skipped: { table: string; reason: string }[];
  errors: { table: string; error: string }[];
};

export const coreExportPlan: CoreExportPlanItem[] = [
  { table: "customers" },
  { table: "aluminium_profiles" },
  { table: "dies" },
  { table: "quotes" },
  { table: "orders" },
  { table: "dispatches" },
  { table: "invoices" },
  { table: "credit_notes" },
  { table: "payments" },
  { table: "inventory_items" },
  { table: "production_jobs" },
  { table: "quality_inspections" },
  { table: "vendors" },
  { table: "purchase_orders", skipReason: "Purchase orders are not supported by the current data model." },
  { table: "documents" },
  // Material flow (foundry / billets / scrap)
  { table: "foundry_batches" },
  { table: "foundry_billets" },
  { table: "foundry_aluminium_scrap", source: "foundry_aluminium_scrap_authorized" },
  { table: "foundry_external_aluminium_sources", source: "foundry_external_aluminium_sources_authorized" },
  { table: "outsourced_billets" },
  { table: "scrap_records" },
  // Machines & packaging
  { table: "machines" },
  { table: "packaging_jobs" },
  { table: "packaging_materials" },
  { table: "packaging_material_purchases" },
  // Finance ledgers
  { table: "expense_ledger" },
  { table: "expense_payments" },
  // Dealer network & pipeline
  { table: "dealer_orders" },
  { table: "tenders" },
  // Operations & utilities
  { table: "energy_readings" },
  { table: "breakdown_logs" },
  { table: "tasks" },
];

export async function exportCoreTables(
  plan: CoreExportPlanItem[],
  fetchRows: (table: string) => Promise<Record<string, unknown>[]>,
) {
  const data: Record<string, Record<string, unknown>[]> = {};
  const manifest: CoreExportManifest = { successful: [], skipped: [], errors: [] };

  for (const item of plan) {
    if (item.skipReason) {
      manifest.skipped.push({ table: item.table, reason: item.skipReason });
      continue;
    }
    try {
      const rows = await fetchRows(item.source ?? item.table);
      data[item.table] = rows;
      manifest.successful.push({ table: item.table, rows: rows.length });
    } catch (error) {
      manifest.errors.push({
        table: item.table,
        error: error instanceof Error ? error.message : "Export query failed",
      });
    }
  }

  return { data, manifest };
}
