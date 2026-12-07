"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { featureFlagSchema } from "@/lib/validations/schemas";
import { getErrorMessage } from "@/lib/utils/errors";

const inputSchema=z.object({ module:featureFlagSchema.shape.module_name, enabled:z.boolean(), expected:z.boolean() });
const outputSchema=z.object({ id:z.string().guid(), module_name:z.string(), is_enabled:z.boolean(), config_json:z.unknown().optional() });
export async function setModuleAccessAction(input:unknown) {
  try {
    const context=await getSessionContext();
    if (!["owner","admin"].includes(context.role)) return {success:false as const,error:"Only owner or admin may change module access"};
    const parsed=inputSchema.safeParse(input);
    if (!parsed.success) return {success:false as const,error:parsed.error.issues[0].message};
    const db=await createClient();
    const result=await db.rpc("set_feature_flag",{p_module:parsed.data.module,p_enabled:parsed.data.enabled,p_expected:parsed.data.expected});
    if (result.error) throw result.error;
    const output=outputSchema.safeParse(result.data);
    if (!output.success) throw Error("Module access could not be confirmed. Refresh before retrying.");
    revalidatePath("/settings/enterprise");
    revalidatePath("/", "layout");
    return {success:true as const,data:output.data};
  } catch(error){return {success:false as const,error:getErrorMessage(error,"Could not change module access")};}
}
