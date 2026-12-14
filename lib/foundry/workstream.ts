import { z } from "zod";

export const HEAT_OPERATORS = ["owner", "admin", "factory_manager", "production_manager", "production"] as const;
export const QUALITY_REVIEWERS = ["owner", "admin", "quality"] as const;
export const CHEMISTRY_OPERATORS = ["owner", "admin", "quality", "factory_manager", "production_manager"] as const;
export const INSTRUMENT_MANAGERS = ["owner", "admin", "factory_manager"] as const;
export const COUNT_OPERATORS = ["owner", "admin", "factory_manager", "production_manager", "inventory_manager"] as const;

export function hasFoundryRole(role: string, roles: readonly string[]) {
  return roles.includes(role);
}

export function normalizeFoundryAlloy(alloy: string) {
  return alloy.replace(/[^0-9A-Za-z.]/g, "").toUpperCase().replace(/^AA/, "");
}

export const instrumentKinds = {
  weighbridge: "Weighbridge",
  platform_scale: "Platform scale",
  spectrometer: "Spectrometer",
  press_plc: "Press PLC",
  oven: "Oven controller",
  energy_meter: "Energy meter"
} as const;

export const instrumentPacket = z.object({
  device_id: z.string().guid(),
  packet_id: z.string().regex(/^[A-Za-z0-9_.-]{1,72}$/),
  measured_at: z.string().datetime({ offset: true }),
  subject_kind: z.enum(["weighing_session", "heat", "scrap_bin", "homogenising", "treatment", "production_job", "machine", "die", "packaging_job"]),
  subject_id: z.string().guid(),
  readings: z.record(z.string(), z.unknown())
}).strict();

export type Assay = Record<string, number>;
export type Specification = {
  id: string;
  alloy: string;
  revision: number;
  standard_reference: string;
  limits: Record<string, { min: number; max: number; review_band?: number }>;
  status: string;
  created_by: string;
  approved_by?: string | null;
};

export function parseFoundryCsv(text: string, mode: "assay" | "limits") {
  const rows = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).filter(line => line.trim());
  if (rows.length > 65 || text.length > 16000) throw new Error("Import one sample or specification at a time.");
  const result: Record<string, number | { min: number; max: number; review_band: number }> = {};
  for (const [index, row] of rows.entries()) {
    const [element, first, second, third, ...extra] = row.split(/[;,\t]/).map(value => value.trim().replace(/^"(.*)"$/, "$1"));
    if (index === 0 && element.toLowerCase() === "element") continue;
    if (!/^[A-Z][a-z]?$/.test(element) || element in result || first === undefined || !first
       || !Number.isFinite(Number(first)) || extra.length) {
      throw new Error(`Check the element and numeric columns on row ${index + 1}.`);
    }
    if (mode === "assay") {
      if (second !== undefined) throw new Error("Use the two columns Element and Percent for a sample.");
      result[element] = Number(first);
    } else {
      if (second === undefined || !second || !Number.isFinite(Number(second)) || (third && !Number.isFinite(Number(third)))) {
        throw new Error(`Check the limits on row ${index + 1}.`);
      }
      result[element] = { min: Number(first), max: Number(second), review_band: Number(third ?? 0) };
    }
  }
  if (!Object.keys(result).length) throw new Error("Enter at least one measured element.");
  return result;
}

export function weight(value: number | null | undefined) {
  return value == null ? "Pending" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 3 })} kg`;
}
