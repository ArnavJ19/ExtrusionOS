"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { brandingSettingsSchema, companySettingsSchema } from "@/lib/validations/schemas";

const controlSettings = z.object({
  delivery_completion_tolerance_percent: z.coerce.number().min(0).max(10),
  metal_receipt_max_kg: z.coerce.number().positive(),
  metal_receipt_weighbridge_threshold_kg: z.coerce.number().positive()
}).refine((value) => value.metal_receipt_weighbridge_threshold_kg <= value.metal_receipt_max_kg, {
  message: "The weighbridge threshold cannot exceed the receipt limit."
});

const saveInput = z.discriminatedUnion("section", [
  companySettingsSchema.extend({
    section: z.literal("profile"),
    settings: companySettingsSchema.shape.settings.omit({ id: true }),
    updateLogo: z.boolean()
  }),
  brandingSettingsSchema.extend({
    section: z.literal("branding"),
    company: brandingSettingsSchema.shape.company.omit({ id: true }),
    settings: brandingSettingsSchema.shape.settings.omit({ id: true }),
    updateLogo: z.boolean()
  }),
  z.object({ section: z.literal("controls"), settings: controlSettings })
]);

export async function saveCompanyConfigurationAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.role !== "owner" && context.role !== "admin") {
      return { success: false as const, error: "Only an owner or admin can save these settings." };
    }
    const parsed = saveInput.safeParse(input);
    if (!parsed.success) return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the settings." };

    const { section, settings } = parsed.data;
    const company = section === "controls" ? {} : { ...parsed.data.company };
    if (section !== "controls" && !parsed.data.updateLogo && "logo_url" in company) delete company.logo_url;
    if ("gst_state_code" in company && company.gst_state_code === "") company.gst_state_code = null;

    const db = await createClient();
    const result = await db.rpc("save_company_configuration", { p_section: section, p_company: company, p_settings: settings });
    if (result.error) throw result.error;
    const id = z.string().guid().safeParse(result.data);
    if (!id.success) throw Error("The save could not be confirmed. Reload the settings before retrying.");

    revalidatePath("/settings");
    revalidatePath("/settings/branding");
    return { success: true as const, id: id.data };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not save company configuration.") };
  }
}
