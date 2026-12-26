// Reads what the press calculation needs: each active press with its size and limits, and a profile with its die.
// Row-level security applies. Returns null when the signed-in employee may not see press limits, so nothing is guessed.
import type { createClient } from "@/lib/supabase/server";
import type { PressProfile, PressSpec } from "@/lib/calculations/press-selection";

type Db = Awaited<ReturnType<typeof createClient>>;
type Row = Record<string, unknown>;
const num = (value: unknown) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

export const PRESS_PROFILE_COLUMNS = "section_weight_kg_per_m, circumscribing_circle_diameter_mm, nominal_wall_thickness_mm, section_perimeter_mm, profile_classification, complexity_rating, alloy, standard_length_m, puller_speed_range, billet_temperature_range, quench_method, notes, compatible_presses";

export async function loadPressSpecs(supabase: Db, companyId: string): Promise<PressSpec[] | null> {
  const [machines, limits] = await Promise.all([
    supabase.from("machines").select("id, machine_name, machine_code, press_capacity_ton, billet_diameter_inch").eq("company_id", companyId)
      .eq("machine_type", "extrusion_press").eq("is_active", true).order("machine_name"),
    supabase.rpc("ap_billet_length", { p_command: "presses", p_payload: {} })
  ]);
  if (machines.error || limits.error) return null;
  const rows = ((limits.data as { rows?: { machine_id: string; settings: Row | null }[] } | null)?.rows ?? []);
  const settings = new Map(rows.map(r => [r.machine_id, r.settings]));
  return ((machines.data ?? []) as unknown as Row[]).map(m => {
    const s = settings.get(String(m.id)) ?? {};
    const inch = num(m.billet_diameter_inch);
    return {
      machine_id: String(m.id), machine_name: String(m.machine_name), machine_code: text(m.machine_code), capacity_ton: num(m.press_capacity_ton),
      billet_diameter_mm: inch === null ? null : Math.round(inch * 25.4 * 100) / 100,
      container_diameter_mm: num(s.container_diameter_mm), min_billet_mm: num(s.min_billet_mm), max_billet_mm: num(s.max_billet_mm),
      butt_mm: num(s.butt_mm), runout_m: num(s.runout_m), front_crop_m: num(s.front_crop_m), back_crop_m: num(s.back_crop_m), step_mm: num(s.step_mm)
    };
  });
}

export function toPressProfile(profile: Row, die?: Row | null, cutLengthM?: unknown): PressProfile {
  return {
    kg_per_m: num(profile.section_weight_kg_per_m), ccd_mm: num(profile.circumscribing_circle_diameter_mm), wall_mm: num(profile.nominal_wall_thickness_mm),
    perimeter_mm: num(profile.section_perimeter_mm), section: text(profile.profile_classification), complexity: text(profile.complexity_rating),
    alloy: text(profile.alloy), cavities: num(die?.number_of_cavities), cut_length_m: num(cutLengthM) || num(profile.standard_length_m),
    exit_speed_range: text(profile.puller_speed_range), billet_temperature_range: text(profile.billet_temperature_range),
    compatible_presses: Array.isArray(profile.compatible_presses) ? profile.compatible_presses.map(String) : null,
    needs_check: String(profile.notes ?? "").includes("CHECK:")
  };
}
