import { z } from "zod";

const text = z.string().trim().max(4000);
const id = z.string().guid();
const common = {
  machine_id: id,
  machine_type: z.enum(["extrusion_press", "billet_heater", "aging_oven", "puller", "stretcher",
    "cutting_machine", "powder_coating_line", "anodizing_line", "compressor", "packing_equipment", "other"])
};

export const maintenanceSaveInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("schedule"),
    request: id,
    ...common,
    maintenance_type: z.enum(["preventive", "corrective", "inspection", "calibration", "breakdown"]),
    description: text,
    frequency: z.enum(["daily", "weekly", "monthly", "quarterly", "half_yearly", "yearly", "run_hours"]),
    due_date: z.string().date(),
    assigned_to: text
  }),
  z.strictObject({
    kind: z.literal("breakdown"),
    request: id,
    ...common,
    issue: text.min(1, "Describe the breakdown."),
    failure_category: z.enum(["mechanical", "electrical", "hydraulic", "unspecified"]),
    root_cause: text,
    action_taken: text,
    cost: z.string().max(30),
    vendor: text,
    bill_number: text,
    bill_path: z.string().max(240).nullable(),
    spare_id: id.nullable(),
    spare_quantity: z.string().max(30)
  })
]);
