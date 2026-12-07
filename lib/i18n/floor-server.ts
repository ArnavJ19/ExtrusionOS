// AP-095: the signed-in person's floor-screen language, read through the database gateway (their own row only).
// Anything unreadable (gateway not yet migrated, no session) falls back to English.
// FS-35: the same row also says whether the person wants both languages shown on key floor buttons.
import { createClient } from "@/lib/supabase/server";
import { parseFloorLanguage, type FloorLanguage } from "@/lib/i18n/floor";

export type FloorPrefs = { lang: FloorLanguage; bilingual: boolean };

export async function getFloorPrefs(): Promise<FloorPrefs> {
  try {
    const supabase = await createClient();
    const result = await supabase.rpc("ap_language", { p_command: "get", p_payload: {} });
    if (result.error) return { lang: "en", bilingual: false };
    const data = result.data as { language?: string; bilingual?: boolean } | null;
    return { lang: parseFloorLanguage(data?.language), bilingual: data?.bilingual === true };
  } catch {
    return { lang: "en", bilingual: false };
  }
}

export async function getFloorLanguage(): Promise<FloorLanguage> {
  return (await getFloorPrefs()).lang;
}
