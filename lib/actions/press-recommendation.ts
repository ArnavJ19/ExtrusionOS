"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { recommendPress, type PressRecommendation } from "@/lib/calculations/press-selection";
import { PRESS_PLANNING_ROLES } from "@/lib/intelligence/press-planning";
import { PRESS_PROFILE_COLUMNS, loadPressSpecs, toPressProfile } from "@/lib/production/press-recommendation";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

export type ProfilePressResult = { recommendation: PressRecommendation; quench: string | null; cut_length_m: number | null };

export async function profilePressRecommendationAction(profileId: string): Promise<{ success: true; data: ProfilePressResult } | { success: false; error: string }> {
  try {
    const id = z.string().guid().safeParse(profileId);
    if (!id.success) return { success: false, error: "Choose a profile." };
    const context = await getSessionContext();
    if (context.dealerId || !(PRESS_PLANNING_ROLES as readonly string[]).includes(context.role)) return { success: false, error: "You do not have permission to view press settings." };
    const supabase = await createClient();
    const [profile, presses] = await Promise.all([
      supabase.from("aluminium_profiles").select(`${PRESS_PROFILE_COLUMNS}, primary_die:dies!aluminium_profiles_primary_die_id_fkey(number_of_cavities)`)
        .eq("company_id", context.companyId).eq("id", id.data).maybeSingle(),
      loadPressSpecs(supabase, context.companyId)
    ]);
    if (profile.error) throw profile.error;
    if (!profile.data) return { success: false, error: "Profile not found." };
    if (!presses) return { success: false, error: "Press limits could not be read." };
    const row = profile.data as unknown as Record<string, unknown>;
    const die = (Array.isArray(row.primary_die) ? row.primary_die[0] : row.primary_die) as Record<string, unknown> | null;
    const input = toPressProfile(row, die);
    return { success: true, data: { recommendation: recommendPress(input, presses), quench: typeof row.quench_method === "string" ? row.quench_method : null, cut_length_m: input.cut_length_m ?? null } };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not calculate the press recommendation") };
  }
}
