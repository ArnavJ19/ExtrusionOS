import { unstable_cache, updateTag } from "next/cache";
import { cache } from "react";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { customerIdentities, profileSummaries, type RecordClient } from "./record-reads";

type Master = "customers" | "profiles" | "alloys";
type Actor = Awaited<ReturnType<typeof getSessionContext>>;
export const masterPickerTag = (companyId: string, master: Master) => `master:${companyId}:${master}`;

export function invalidateMasterPicker(companyId: string, master: Master) {
  updateTag(masterPickerTag(companyId, master));
}

async function cachedMaster<T>(
  actor: Actor,
  master: Master,
  variant: string,
  read: () => PromiseLike<{ data: T | null; error: unknown }>
): Promise<{ data: T | null; error: string | null }> {
  if (actor.dealerId || actor.role === "dealer_admin" || actor.role === "dealer_staff") {
    return { data: null, error: "This picker is available to company employees." };
  }
  try {
    const data = await unstable_cache(async () => {
      const result = await read();
      if (result.error) throw result.error;
      return result.data;
    }, ["master-picker-v1", actor.companyId, actor.userId, actor.role, master, variant], {
      tags: [masterPickerTag(actor.companyId, master)], revalidate: 60
    })();
    return { data, error: null };
  } catch {
    return { data: null, error: "The current master records could not be loaded." };
  }
}

export const listCustomersForPicker = cache(async (limit: number) => {
  const actor = await getSessionContext();
  if (!can(actor.role, "read", "customers")) return { data: [], error: "Customer access is required." };
  const db = await createClient();
  return cachedMaster(actor, "customers", String(limit), () => customerIdentities(db, actor.companyId)
    .eq("is_active", true).is("deleted_at", null).order("customer_name").order("id").limit(limit));
});

export const listProfilesForPicker = cache(async (limit: number) => {
  const actor = await getSessionContext();
  if (!can(actor.role, "read", "profiles") && !can(actor.role, "read", "quality")) {
    return { data: [], error: "Profile access is required." };
  }
  const db = await createClient();
  return cachedMaster(actor, "profiles", String(limit), () => profileSummaries(db, actor.companyId).eq("is_active", true)
    .is("deleted_at", null).order("profile_code").order("id").limit(limit));
});

export async function getApprovedAlloySpecification(db: RecordClient, actor: Actor, alloy: string) {
  return cachedMaster(actor, "alloys", alloy, () => db.from("alloy_specifications")
    .select("id, alloy, revision, source_reference, limits, status, approved_by, approved_at")
    .eq("company_id", actor.companyId).eq("alloy", alloy).eq("status", "approved").maybeSingle());
}

