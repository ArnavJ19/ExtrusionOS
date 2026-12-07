import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { SessionContext, UserRole } from "@/types/app";

export const getSessionContext = cache(async function getSessionContext(): Promise<SessionContext> {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError && !isAuthSessionMissingError(authError)) redirect("/account-unavailable");
  if (!user) redirect("/login");

  const { data: appUser, error: appUserError } = await supabase.from("app_users")
    .select("company_id, full_name, role, dealer_id, department, sales_region, is_active, companies!app_users_company_id_fkey(name)")
    .eq("id", user.id).maybeSingle();
  if (appUserError) redirect("/account-unavailable");
  if (appUser && !appUser.is_active) redirect("/access-suspended");
  if (!appUser?.company_id) redirect("/onboarding");

  const company = appUser.companies as { name?: string } | null;
  return {
    userId: user.id,
    email: user.email ?? null,
    companyId: appUser.company_id,
    companyName: company?.name ?? "Company",
    fullName: appUser.full_name,
    role: appUser.role as UserRole,
    dealerId: appUser.dealer_id ?? null,
    department: appUser.department ?? null,
    salesRegion: appUser.sales_region ?? null
  };
});
