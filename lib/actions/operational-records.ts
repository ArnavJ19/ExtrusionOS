"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getModuleConfig } from "@/components/modules/operations/module-config";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { calculateExpenseAmounts } from "@/lib/calculations/expense-amounts";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { canRunErpControl } from "@/lib/workflow/erp-control-roles";
import { invalidateMasterPicker } from "@/lib/data/master-pickers";

const inputSchema = z.strictObject({
  module: z.enum(["customers", "vendors", "inventory", "machines", "quality", "foundry_external_sources", "foundry_scrap",
    "packaging_materials", "packaging_material_purchases", "outsourced_billets"]),
  recordId: z.string().guid().optional(),
  requestId: z.string().guid().optional(),
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  observedStock: z.number().finite().nonnegative().optional(),
  record: z.record(z.string(), z.unknown()),
});

const metalReceiptModules = new Set(["foundry_external_sources", "foundry_scrap"]);
// Purchase money and the vendor on metal receipts are owned by accounts; this command never writes them.
const accountsOwnedFields = ["vendor_id", "rate", "base_amount", "tax_amount", "freight_amount", "discount_amount", "total_amount",
  "invoice_number", "invoice_date", "due_date", "payment_status", "payment_method"];

export async function saveOperationalRecordAction(input: unknown) {
  try {
    const request = inputSchema.safeParse(input);
    if (!request.success) return { success: false as const, error: "Select a supported record to save." };
    const { module, recordId, requestId, expectedUpdatedAt, record, observedStock } = request.data;
    const config = getModuleConfig(module);
    const session = await getSessionContext();
    const mayInspectStock = module === "quality" && Boolean(record.profile_stock_batch_id) && canRunErpControl(session.role, "stock_qc_release");
    if (session.dealerId || (!mayInspectStock && !can(session.role, recordId ? "update" : "create", config.resource))) {
      return { success: false as const, error: "You do not have permission to save this record." };
    }

    const parsed = config.schema?.safeParse(record);
    if (!parsed?.success) return { success: false as const, error: parsed?.error.issues[0]?.message ?? "Check the record details." };
    const values = Object.fromEntries(Object.entries(parsed.data as Record<string, unknown>).map(
      ([field, value]) => [field, value === "" ? null : value],
    ));
    if (config.numberField) delete values[config.numberField];
    // An edit writes only what the form sent. The schema turns a missing entry into a blank one, which would erase the saved value.
    if (recordId) for (const field of Object.keys(values)) if (!Object.hasOwn(record, field)) delete values[field];

    if (metalReceiptModules.has(module)) {
      for (const key of accountsOwnedFields) delete values[key];
      values.unit = values.unit || "kg";
      // The audited foundry command owns source availability on both create and edit.
      delete values.available_weight_kg;
    }
    if (module === "packaging_material_purchases") {
      const amounts = calculateExpenseAmounts({
        quantity: Number(values.quantity ?? 0),
        rate: Number(values.rate ?? 0),
        baseAmount: Number(values.base_amount ?? 0),
        totalAmount: Number(values.total_amount ?? 0),
        tax: Number(values.tax_amount ?? 0),
        freight: Number(values.freight_amount ?? 0),
        discount: Number(values.discount_amount ?? 0),
      });
      values.base_amount = amounts.base;
      values.total_amount = amounts.total;
    }
    if (module === "outsourced_billets") {
      const amounts = calculateExpenseAmounts({
        quantity: Number(values.weight_kg ?? 0),
        rate: Number(values.price_per_kg ?? 0),
        baseAmount: Number(values.base_amount ?? 0) || Number(values.total_price ?? 0),
        totalAmount: Number(values.total_price ?? 0),
        tax: Number(values.tax_amount ?? 0),
        freight: Number(values.freight_amount ?? 0),
        discount: Number(values.discount_amount ?? 0),
      });
      values.unit = values.unit || "kg";
      values.base_amount = amounts.base;
      values.total_price = amounts.total;
    }

    const db = await createClient();
    if (module === "quality") {
      if (!requestId || (recordId && !expectedUpdatedAt)) {
        return { success: false as const, error: "Reopen the inspection to review its current version before saving." };
      }
      if (typeof values.inspection_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(values.inspection_date)) {
        values.inspection_date += "T00:00:00+05:30";
      }
      const result = await db.rpc("save_quality_inspection", { p_request_id: requestId, p_inspection_id: recordId ?? null,
        p_expected_updated_at: expectedUpdatedAt ?? null, p_record: values });
      if (result.error) throw result.error;
      const id = z.string().guid().parse(result.data);
      revalidatePath("/quality");
      revalidatePath("/quality/database");
      revalidatePath(`/quality/${id}`);
      if (values.profile_stock_batch_id) {
        revalidatePath("/inventory/stock-balances");
        revalidatePath(`/inventory/stock-balances/${values.profile_stock_batch_id}`);
        revalidatePath("/inventory/reservations");
      }
      return { success: true as const, data: { id } };
    }
    if (module === "outsourced_billets" && !recordId) {
      return { success: false as const, error: "Record purchased billets through their incoming receipt." };
    }
    if (module === "foundry_external_sources" || module === "foundry_scrap" || module === "outsourced_billets") {
      if (!requestId || (recordId && !expectedUpdatedAt)) {
        return { success: false as const, error: "Reopen the receipt to review its current version before saving." };
      }
      const result = await db.rpc("save_foundry_record", {
        p_kind: module === "foundry_scrap" ? "scrap" : module === "outsourced_billets" ? "outsourced_billet" : "external_source", p_request: requestId,
        p_id: recordId ?? null, p_expected_updated_at: recordId ? expectedUpdatedAt : null, p_record: values
      });
      if (result.error) throw result.error;
      const id = z.string().guid().parse(result.data);
      revalidatePath(config.basePath);
      revalidatePath(`${config.basePath}/database`);
      revalidatePath(`${config.basePath}/${id}`);
      return { success: true as const, data: { id } };
    }
    const table = db.from(config.table);
    const adjustsPackaging = module === "packaging_materials" && Boolean(recordId) &&
      observedStock !== undefined && values.current_stock !== observedStock;
    if (module === "packaging_materials" && recordId && !adjustsPackaging) delete values.current_stock;

    const write = recordId
      ? table.update(values).eq("id", recordId).eq("company_id", session.companyId)
      : table.insert({ ...values, company_id: session.companyId, ...(module === "inventory" ? {} : { created_by: session.userId }) });
    const result = await (adjustsPackaging ? write.eq("current_stock", observedStock) : write).select("id").maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) {
      return { success: false as const, error: adjustsPackaging
        ? "Packaging stock changed since you opened this form. Reload and review the latest balance before adjusting it."
        : "The record is unavailable or you no longer have permission to save it." };
    }
    const { id } = z.object({ id: z.string().guid() }).parse(result.data);
    if (module === "customers") invalidateMasterPicker(session.companyId, "customers");
    revalidatePath(config.basePath);
    revalidatePath(`${config.basePath}/database`);
    revalidatePath(`${config.basePath}/${id}`);
    return { success: true as const, data: { id } };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not save the record.") };
  }
}
