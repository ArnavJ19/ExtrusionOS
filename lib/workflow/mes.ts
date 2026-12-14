import { z } from "zod";
import { NUMERIC_SETTINGS } from "../production/recipe-deviation.ts";

/** Phase 7 MES commands: job execution record, recipe scope and limits, recipe deviations, device mode and health. */
const uuid = z.string().guid();
const limitPair = z.object({ min: z.coerce.number(), max: z.coerce.number() }).strict().refine((l) => l.min <= l.max, "A minimum cannot exceed its maximum");
export const recipeLimitsSchema = z.partialRecord(z.enum(NUMERIC_SETTINGS), limitPair);

export const mesCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("job.record"), job_id: uuid }).strict(),
  z.object({ command: z.literal("recipe.deviations"), profile_id: uuid, machine_id: uuid }).strict(),
  z.object({ command: z.literal("recipe.scope"), revision_id: uuid, applies_die_id: uuid.nullable().optional(),
    applies_alloy: z.string().trim().max(40).optional(), applies_temper: z.string().trim().max(20).optional(),
    applies_billet_diameter_mm: z.coerce.number().min(50).max(600).nullable().optional(),
    quench_requirement: z.string().trim().max(120).optional(), heat_treatment_requirement: z.string().trim().max(160).optional(),
    limits: recipeLimitsSchema.optional(), limits_source: z.string().trim().max(300).optional() }).strict()
    .refine((s) => !s.limits || Object.keys(s.limits).length === 0 || (s.limits_source ?? "").length >= 10,
      "Name the engineering specification or trial report the limits come from"),
  z.object({ command: z.literal("devices.list") }).strict(),
  z.object({ command: z.literal("device.mode"), device_id: uuid, mode: z.enum(["simulated", "commissioned"]), reference: z.string().trim().min(5).max(200) }).strict(),
]);
export type MesCommand = z.infer<typeof mesCommandSchema>;
export const MES_READS = new Set(["job.record", "recipe.deviations", "devices.list"]);

const n = z.coerce.number();
export const DEVICE_KIND_LABEL: Record<string, string> = {
  weighbridge: "Weighbridge", platform_scale: "Platform scale", spectrometer: "Spectrometer", press_plc: "Press PLC (read only)", oven: "Oven",
  energy_meter: "Energy meter", tensile_tester: "Tensile tester", hardness_tester: "Hardness tester", digital_caliper: "Digital calliper",
  billet_furnace: "Billet furnace", die_oven: "Die oven", packaging_scale: "Packaging scale",
};
export const deviceListSchema = z.object({
  can_manage: z.boolean(),
  devices: z.array(z.object({ id: z.string(), code: z.string(), label: z.string(), kind: z.string(), enabled: z.boolean(),
    mode: z.enum(["simulated", "commissioned", "not_confirmed"]), mode_reference: z.string().nullable(), calibration_until: z.string().nullable(),
    calibration_current: z.boolean(), last_packet_at: z.string().nullable(), last_accepted_at: z.string().nullable(), seconds_since_accepted: n.nullable(), accepted_count: n,
    duplicate_count: n, rejected_count: n, last_rejected_at: z.string().nullable(), last_rejection: z.string().nullable() })),
});
export type DeviceList = z.infer<typeof deviceListSchema>;

/** Connection health from the age of the last accepted packet (database clock); silence is reported, never guessed as healthy. */
export function deviceHealth(d: Pick<DeviceList["devices"][number], "enabled" | "seconds_since_accepted">, quietMinutes = 60): "disabled" | "never_seen" | "quiet" | "receiving" {
  if (!d.enabled) return "disabled";
  if (d.seconds_since_accepted === null) return "never_seen";
  return d.seconds_since_accepted > quietMinutes * 60 ? "quiet" : "receiving";
}
