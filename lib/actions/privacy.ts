"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const reason = z.string().trim().min(10).max(300);
const policy = z.object({ days: z.number().int().min(30).max(365), enabled: z.boolean(), reason });
const subject = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("email"), value: z.string().trim().email().max(254), reason }),
  z.object({ kind: z.literal("phone"), value: z.string().trim().regex(/^\+?[\d ()-]{8,25}$/), reason }),
]);

export async function savePrivacyRetentionAction(input: unknown) {
  const parsed = policy.safeParse(input);
  if (!parsed.success) return { error: "Enter a window of 30 to 365 days and a reason of at least ten characters." };
  const staff = await getSessionContext();
  if (staff.role !== "owner") return { error: "Only the owner can change contact retention." };
  const db = await createClient();
  const { days, enabled, reason } = parsed.data;
  const { error } = await db.rpc("set_company_privacy_retention", { p_days: days, p_enabled: enabled, p_reason: reason });
  if (error) return { error: getErrorMessage(error, "The retention policy could not be saved.") };
  revalidatePath("/settings/privacy");
  revalidatePath("/audit-logs");
  return { success: true as const };
}

export async function exportPrivacySubjectAction(input: unknown) {
  const parsed = subject.safeParse(input);
  if (!parsed.success) return { error: "Enter a verified contact and a request reference of at least ten characters." };
  const staff = await getSessionContext();
  if (staff.role !== "owner") return { error: "Only the owner can generate this export." };
  const db = await createClient();
  const { kind, value, reason } = parsed.data;
  const { data, error } = await db.rpc("export_privacy_subject", { p_kind: kind, p_value: value, p_reason: reason });
  if (error) return { error: getErrorMessage(error, "The contact export could not be generated.") };
  const shape = z.object({
    generated_at: z.string(),
    staff: z.array(z.record(z.string(), z.unknown())),
    invitations: z.array(z.record(z.string(), z.unknown())),
    customer_contacts: z.array(z.record(z.string(), z.unknown())),
    driver_contacts: z.array(z.record(z.string(), z.unknown())),
  }).safeParse(data);
  if (!shape.success) return { error: "The contact export could not be verified." };
  revalidatePath("/audit-logs");
  return { receipt: shape.data };
}
