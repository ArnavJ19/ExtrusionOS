import { redirect } from "next/navigation";
import { StaffVerificationForm } from "@/components/modules/settings/staff-verification-form";
import { createClient } from "@/lib/supabase/server";

export default async function VerifyAccessPage() {
  const db = await createClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect("/login");
  const { data: status, error } = await db.rpc("get_staff_session_status");
  if (error) redirect("/account-unavailable");
  if (status === "active" || status === "no_staff") redirect("/dashboard");
  if (status === "inactive") redirect("/access-suspended");

  const factors = status === "mfa_required" ? await db.auth.mfa.listFactors() : null;
  return <StaffVerificationForm
    sessionExpired={status !== "mfa_required"}
    factorError={!!factors?.error}
    factorId={factors?.data?.totp.find(factor => factor.status === "verified")?.id ?? null}
  />;
}
