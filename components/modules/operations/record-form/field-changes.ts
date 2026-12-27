// FS-92: when one field of a record form decides others. Each rule says what changes and which choices to read again.
import { complementaryBlendPercent } from "@/lib/calculations/expense-amounts";
import { inchesToMm } from "@/lib/calculations/foundry";
import { isAcceptedFinishingReceiptForJob } from "@/lib/workflow/finishing-receipts";
import type { ModuleKey } from "../module-config";
import { inspectionStockValues, type FormValues, type LookupMap } from "./values";

export type LinkedChange = {
  /** Given the form as it is when the change lands, the values that replace it. */
  patch: (current: FormValues) => FormValues;
  search?: { field: string; values: FormValues };
};

/** Billets cast in one drop: 24 at 6 inch, 48 at 4 inch. Other diameters keep the count already entered. */
const billetsForDiameter = (inch: number, current: unknown) => inch === 6 ? 24 : inch === 4 ? 48 : current;

export function linkedFieldChange(moduleKey: ModuleKey, field: string, value: string, form: FormValues, lookups: LookupMap): LinkedChange | null {
  const chosen = (name: string) => lookups[name]?.find((option) => option.value === value);
  switch (`${moduleKey}.${field}`) {
    case "orders.production_profile_id": {
      const profile = chosen("production_profile_id");
      return { patch: () => ({ production_profile_id: value, production_die_id: "", billet_diameter_required_inch: profile?.billet_diameter_required_inch ?? "" }),
        search: { field: "production_die_id", values: { production_profile_id: value, production_die_id: "" } } };
    }
    case "orders.production_die_id": {
      const die = chosen("production_die_id");
      return { patch: (current) => ({ production_die_id: value, billet_diameter_required_inch: die?.billet_diameter_required_inch ?? current.billet_diameter_required_inch }) };
    }
    case "quality.production_job_id": {
      const job = chosen("production_job_id");
      const finishing = lookups.finishing_job_id?.find((option) => isAcceptedFinishingReceiptForJob(option, value));
      const needsFinishing = String(job?.finishing_type ?? "mill_finish") !== "mill_finish";
      return {
        patch: (current) => ({ production_job_id: value, profile_stock_batch_id: "", finishing_job_id: needsFinishing ? finishing?.value ?? "" : "", profile_id: job?.profile_id ?? "",
          batch_number: current.batch_number || job?.job_number || "", quantity_checked_kg: needsFinishing ? finishing?.output_weight_kg ?? 0 : job?.actual_quantity_kg ?? 0 }),
        search: needsFinishing ? { field: "finishing_job_id", values: { production_job_id: value, finishing_job_id: "" } } : undefined,
      };
    }
    case "quality.profile_stock_batch_id": {
      const selected = chosen("profile_stock_batch_id");
      const batch = selected?.profile_id ? { id: selected.value, profile_id: selected.profile_id, bundle_number: selected.bundle_number, total_weight_kg: selected.total_weight_kg } : undefined;
      const next = inspectionStockValues(batch);
      return { patch: () => next, search: batch ? { field: "profile_id", values: next } : undefined };
    }
    case "quality.finishing_job_id": {
      const receipt = lookups.finishing_job_id?.find((option) => option.value === value && isAcceptedFinishingReceiptForJob(option, String(form.production_job_id ?? "")));
      return { patch: () => ({ finishing_job_id: receipt?.value ?? "", quantity_checked_kg: receipt?.output_weight_kg ?? 0 }) };
    }
    case "foundry.order_id": {
      const inch = Number(chosen("order_id")?.billet_diameter_required_inch ?? form.billet_diameter_inch ?? 6);
      return { patch: (current) => ({ order_id: value, billet_diameter_inch: inch, billet_diameter_mm: inchesToMm(inch), billet_count: billetsForDiameter(inch, current.billet_count) }) };
    }
    case "foundry.billet_diameter_inch":
      return { patch: (current) => ({ billet_diameter_inch: value, billet_diameter_mm: inchesToMm(Number(value)), billet_count: billetsForDiameter(Number(value), current.billet_count) }) };
    case "foundry.scrap_percentage":
      return { patch: (current) => ({ scrap_percentage: value, external_aluminium_percentage: complementaryBlendPercent(value) ?? current.external_aluminium_percentage }) };
    case "foundry.external_aluminium_percentage":
      return { patch: (current) => ({ external_aluminium_percentage: value, scrap_percentage: complementaryBlendPercent(value) ?? current.scrap_percentage }) };
    case "packaging_materials.consumption_rate":
      return { patch: (current) => ({ consumption_rate: value, consumption_per_profile_meter: current.calculation_method === "per_profile_meter" ? value : current.consumption_per_profile_meter }) };
    case "packaging_materials.calculation_method":
      return { patch: (current) => ({ calculation_method: value, consumption_per_profile_meter: value === "per_profile_meter" ? current.consumption_rate : current.consumption_per_profile_meter }) };
    default: return null;
  }
}
