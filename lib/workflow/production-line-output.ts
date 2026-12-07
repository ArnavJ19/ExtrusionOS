import { z } from "zod";
import { roundQuantity } from "../calculations/pcda/rounding.ts";

export const productionLineLimit = 20;
export const productionLinePlannerRoles = ["owner", "admin", "factory_manager", "production_manager"] as const;

const kilograms = z.union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number().min(0).max(99_999_999_999.999))
  .refine(value => value === roundQuantity(value), "Use up to three decimal places for kilograms.");
const pieces = z.union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number().int().min(0).max(2_147_483_647));

export const productionLinePlanSchema = z.object({
  job_id: z.string().guid(),
  expected_version: z.string().datetime({ offset: true }),
  planned_pieces: pieces.optional(),
  lines: z.array(z.object({
    order_item_id: z.string().guid(),
    planned_quantity_kg: kilograms.refine(value => value > 0, "Enter positive planned kilograms for each line.")
  })).min(1).max(productionLineLimit)
});

export const productionLineActualsSchema = z.array(z.object({
  order_item_id: z.string().guid(),
  actual_quantity_kg: kilograms,
  actual_pieces: pieces
}).refine(line => (line.actual_quantity_kg === 0) === (line.actual_pieces === 0),
  "Enter measured weight and pieces together, or record zero for both."))
  .min(2).max(productionLineLimit);

export type ProductionLineAllocation = {
  order_item_id: string;
  planned_quantity_kg: number;
  actual_quantity_kg: number | null;
  actual_pieces: number | null;
  label: string;
};

export function sumLineKilograms(values: number[]) {
  return roundQuantity(values.reduce((sum, value) => sum + value, 0));
}
