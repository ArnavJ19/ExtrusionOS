"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getModuleConfig } from "@/components/modules/operations/module-config";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { calculateExpenseAmounts } from "@/lib/calculations/expense-amounts";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const inputSchema = z.strictObject({
  module: z.enum(["customers", "vendors", "inventory", "machines", "quality", "foundry_external_sources", "foundry_scrap",
    "packaging_materials", "packaging_material_purchases", "outsourced_billets"]),
  recordId: z.string().uuid().optional(),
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
    const { module, recordId, record, observedStock } = request.data;
    const config = getModuleConfig(module);
    const session = await getSessionContext();
    if (session.dealerId || !can(session.role, recordId ? "update" : "create", config.resource)) {
      return { success: false as const, error: "You do not have permission to save this record." };
    }

    const parsed = config.schema?.safeParse(record);
    if (!parsed?.success) return { success: false as const, error: parsed?.error.issues[0]?.message ?? "Check the record details." };
    const values = Object.fromEntries(Object.entries(parsed.data as Record<string, unknown>).map(
      ([field, value]) => [field, value === "" ? null : value],
    ));
    if (config.numberField) delete values[config.numberField];

    if (metalReceiptModules.has(module)) {
      for (const key of accountsOwnedFields) delete values[key];
      values.unit = values.unit || "kg";
      // Source availability is owned by furnace charges; never post it on edit (0 is a real balance).
      if (recordId) delete values.available_weight_kg;
      else values.available_weight_kg = values.weight_kg;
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
    const table = db.from(config.table);
    const adjustsPackaging = module === "packaging_materials" && Boolean(recordId) &&
      observedStock !== undefined && values.current_stock !== observedStock;
    if (module === "packaging_materials" && recordId && !adjustsPackaging) delete values.current_stock;

    const write = recordId
      ? table.update(values).eq("id", recordId).eq("company_id", session.companyId)
      : table.insert({ ...values, company_id: session.companyId, created_by: session.userId });
    const result = await (adjustsPackaging ? write.eq("current_stock", observedStock) : write).select("id").maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) {
      return { success: false as const, error: adjustsPackaging
        ? "Packaging stock changed since you opened this form. Reload and review the latest balance before adjusting it."
        : "The record is unavailable or you no longer have permission to save it." };
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(result.data);
    revalidatePath(config.basePath);
    revalidatePath(`${config.basePath}/database`);
    revalidatePath(`${config.basePath}/${id}`);
    return { success: true as const, data: { id } };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not save the record.") };
  }
}
