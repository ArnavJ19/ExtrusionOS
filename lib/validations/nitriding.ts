import { z } from "zod";

const numberValue = z.union([z.number(), z.string().trim().regex(/^[+-]?(?:\d+\.?\d*|\.\d+)$/)])
  .transform(value => Number(value)).pipe(z.number().finite().nonnegative());
const optionalNumber = z.preprocess(value => value === "" || value == null ? null : value, numberValue.nullable());
const optionalText = z.string().trim().max(200).nullable().optional().transform(value => value || null);
export const nitridingSchema = z.object({
  nitriding_cycle_number: numberValue.pipe(z.number().int().positive()),
  nitriding_vendor: optionalText,
  nitriding_date: z.string().date(),
  nitriding_process_type: optionalText,
  nitriding_temperature_c: optionalNumber,
  nitriding_duration_hours: optionalNumber,
  case_depth_mm: optionalNumber,
  white_layer_thickness_mm: optionalNumber,
  surface_hardness: optionalNumber,
  core_hardness: optionalNumber,
  pre_nitriding_cleaning_done: z.boolean(),
  post_nitriding_inspection_done: z.boolean(),
  tons_since_last_nitriding: optionalNumber,
  runs_since_last_nitriding: optionalNumber.refine(value => value === null || Number.isInteger(value), "Run count must be an integer"),
  next_nitriding_due_date: z.preprocess(value => value === "" ? null : value, z.string().date().nullable()),
  status: z.enum(["scheduled", "in_progress", "completed", "failed"]),
  notes: z.string().trim().max(2000).nullable().optional().transform(value => value || null)
}).refine(value => !value.next_nitriding_due_date || value.next_nitriding_due_date >= value.nitriding_date,
  { path: ["next_nitriding_due_date"], message: "Next nitriding cannot precede this cycle" });
