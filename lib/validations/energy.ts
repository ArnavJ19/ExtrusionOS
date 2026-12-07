import { z } from "zod";

export const energyTypes = [
  "electricity", "grid_electricity", "solar", "dg_electricity", "natural_gas",
  "diesel", "furnace_oil", "lpg", "compressed_air", "other",
] as const;

export const energyUnits = ["kWh", "litres", "kg", "cubic_m", "units"] as const;

const decimal = (max: number) => z.number().min(0).max(max)
  .refine(value => /^\d+(?:\.\d{1,2})?$/.test(String(value)), "Use at most two decimal places.");

const amount = decimal(9_999_999_999.99);
const rate = decimal(99_999_999.99);
const sourceFields = {
  name: z.string().trim().min(1).max(160),
  energy_type: z.enum(energyTypes),
  unit: z.enum(energyUnits),
};
const source = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("existing"), id: z.string().guid() }),
  z.strictObject({ kind: z.literal("new"), ...sourceFields }),
]);
const rateEdit = { id: z.string().guid(), expected_rate: rate, rate };

export const energyCommandInput = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("save_source"), request: z.string().guid(), ...sourceFields, rate }),
  z.strictObject({ command: z.literal("source_rate"), request: z.string().guid(), ...rateEdit }),
  z.strictObject({
    command: z.literal("record_reading"), request: z.string().guid(), source, machine: z.string().trim().min(1).max(160),
    reading_date: z.string().date(), opening: amount, closing: amount, production_kg: amount, rate,
  }),
  z.strictObject({ command: z.literal("reading_rate"), request: z.string().guid(), ...rateEdit }),
]).superRefine((value, ctx) => {
  if (value.command === "record_reading" && value.closing < value.opening) {
    ctx.addIssue({ code: "custom", path: ["closing"], message: "Closing reading cannot be less than opening reading." });
  }
});

type EnergyCommand = z.input<typeof energyCommandInput>;
type WithoutRequest<T> = T extends { request: string } ? Omit<T, "request"> : never;
export type EnergyCommandDraft = WithoutRequest<EnergyCommand>;
export type EnergyType = typeof energyTypes[number];
export type EnergyUnit = typeof energyUnits[number];
