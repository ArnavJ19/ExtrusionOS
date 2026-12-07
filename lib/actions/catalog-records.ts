"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { branchSchema, profileSchema } from "@/lib/validations/schemas";
import { invalidateMasterPicker } from "@/lib/data/master-pickers";

const createCatalogRecordSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("profile"), requestId: z.string().guid(), record: profileSchema }),
  z.strictObject({ kind: z.literal("branch"), requestId: z.string().guid(), record: branchSchema }),
]);

const profileResult = z.object({ id: z.string().guid() });
const branchResult = profileResult.extend({
  branch_name: z.string(),
  branch_type: z.string(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  manager_name: z.string().nullable(),
  is_active: z.boolean(),
});

export async function createCatalogRecordAction(input: unknown) {
  try {
    const context = await getSessionContext();
    const parsed = createCatalogRecordSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the catalog record." };
    }
    const { kind, requestId, record } = parsed.data;
    if (context.dealerId || !can(context.role, "create", kind === "profile" ? "profiles" : "branches")) {
      return { success: false as const, error: "You do not have permission to create this catalog record." };
    }
    const db = await createClient();
    const result = await db.rpc("create_catalog_records", { p_request: requestId, p_kind: kind, p_rows: [record] });
    if (kind === "profile" && result.error?.code === "23505") {
      return { success: false as const, error: "Profile code already exists. Use a unique code for traceability." };
    }
    if (result.error) throw result.error;
    const schema = kind === "profile" ? profileResult : branchResult;
    const [data] = z.tuple([schema]).parse(result.data);
    if (kind === "profile") invalidateMasterPicker(context.companyId, "profiles");
    return { success: true as const, data };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the catalog record. Retry the same details.") };
  }
}
