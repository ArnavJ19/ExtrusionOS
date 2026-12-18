"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { parseLoginIdentifier } from "@/lib/auth/staff-logins";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { checkRateLimit } from "@/lib/utils/rate-limit";
import { logEvent } from "@/lib/observability/log";

const credentials = z.object({
  // A username (owner/admin-created logins) or an email address.
  identifier: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(200),
});

/** Resolves the login box value to the Auth email. Unknown usernames return null. */
async function resolveLoginEmail(identifier: string) {
  const parsed = parseLoginIdentifier(identifier);
  if (!parsed) return null;
  if (parsed.kind === "email") return z.string().email().safeParse(parsed.email).success ? parsed.email : null;
  const found = await createAdminClient().from("app_users").select("email").eq("username", parsed.username).maybeSingle();
  return typeof found.data?.email === "string" ? found.data.email.toLowerCase() : null;
}
const factorCode = z.object({ factorId: z.string().guid(), code: z.string().regex(/^\d{6}$/) });
const accountSecurity = z.object({
  id: z.string().guid(),
  action: z.enum(["sign_out_all", "reset_mfa"]),
  reason: z.string().trim().min(10).max(2000),
});
const deviceSchema = z.array(z.object({
  signed_in_at: z.string(),
  refreshed_at: z.string().nullable(),
  user_agent: z.string().nullable(),
  current_device: z.boolean().nullable(),
}));

export async function signInStaffAction(input: unknown) {
  const parsed = credentials.safeParse(input);
  if (!parsed.success) return { error: "Enter your username or email and your password." };
  const request = await headers();
  const ip = (request.get("x-vercel-forwarded-for") ?? request.get("x-real-ip") ?? request.get("x-forwarded-for") ?? "")
    .split(",")[0].trim().slice(0, 64) || null;
  const identifier = parsed.data.identifier;
  const rateKey = (value: string) => createHash("sha256").update(value).digest("hex");
  const limits = await Promise.all([
    checkRateLimit(rateKey(`sign-in:source:${ip ?? "unknown"}`), { limit: 60, windowSeconds: 900 }),
    checkRateLimit(rateKey(`sign-in:account:${identifier}`), { limit: 8, windowSeconds: 900 }),
  ]);
  if (limits.some(limit => !limit.available)) return { error: "Sign-in protection is temporarily unavailable." };
  if (limits.some(limit => !limit.allowed)) return { error: "Too many sign-in attempts. Try again in 15 minutes." };

  let email: string | null = null;
  try {
    email = await resolveLoginEmail(identifier);
  } catch {
    return { error: "Sign-in is temporarily unavailable." };
  }
  const db = await createClient();
  const { data, error } = email
    ? await db.auth.signInWithPassword({ email, password: parsed.data.password })
    : { data: { session: null }, error: true };
  if (error || !data.session) {
    try {
      const receipt = await createAdminClient().rpc("record_staff_login_failure", {
        p_email: email ?? identifier, p_ip: ip, p_agent: request.get("user-agent")?.slice(0, 300) ?? null,
      });
      if (receipt.error) logEvent("error", "staff_signin.failure_not_recorded", { code: receipt.error.code });
    } catch {
      logEvent("error", "staff_signin.history_unavailable");
    }
    return { error: "Username, email or password is incorrect." };
  }
  return { success: true as const };
}

export async function signOutStaffAction() {
  const db = await createClient();
  await db.rpc("record_current_login_event", { p_event_type: "logout" });
  const { error } = await db.auth.signOut({ scope: "local" });
  return error ? { error: "Sign-out could not be confirmed. Try again." } : { success: true as const };
}

export async function enrollStaffAuthenticatorAction() {
  const db = await createClient();
  const { data: status, error: statusError } = await db.rpc("get_staff_session_status");
  if (statusError || status !== "mfa_required") return { error: "Start verification from an active staff sign-in." };
  const { data: factors, error: factorsError } = await db.auth.mfa.listFactors();
  if (factorsError || factors.all.some(factor => factor.status === "verified")) {
    return { error: "Use your existing authenticator to verify this sign-in." };
  }
  for (const factor of factors.all.filter(factor => factor.factor_type === "totp")) {
    const { error } = await db.auth.mfa.unenroll({ factorId: factor.id });
    if (error) return { error: "The incomplete authenticator setup could not be removed." };
  }
  const { data, error } = await db.auth.mfa.enroll({ factorType: "totp", issuer: "ExtrusionOS" });
  return error || !data ? { error: "Authenticator setup is unavailable. Ask your administrator to check the Auth configuration." }
    : { factorId: data.id, secret: data.totp.secret };
}

export async function verifyStaffAuthenticatorAction(input: unknown) {
  const parsed = factorCode.safeParse(input);
  if (!parsed.success) return { error: "Enter the six-digit code from your authenticator." };
  const db = await createClient();
  const result = await db.auth.mfa.challengeAndVerify(parsed.data);
  if (result.error) return { error: "The authenticator code could not be verified. Try a fresh code." };
  const { data } = await db.rpc("get_staff_session_status");
  return data === "active" ? { success: true as const } : { error: "Staff access could not be confirmed. Sign in again." };
}

export async function readStaffDevicesAction(input: unknown) {
  const id = z.string().guid().safeParse(input);
  if (!id.success) return { error: "Choose a staff account." };
  await getSessionContext();
  const db = await createClient();
  const { data, error } = await db.rpc("list_staff_devices", { p_user_id: id.data });
  if (error) return { error: getErrorMessage(error, "Could not load staff devices.") };
  const devices = deviceSchema.safeParse(data);
  return devices.success ? { devices: devices.data } : { error: "The device list could not be verified." };
}

export async function manageStaffAccountSecurityAction(input: unknown) {
  const parsed = accountSecurity.safeParse(input);
  if (!parsed.success) return { error: "Choose a staff account, an action and a reason of at least ten characters." };
  const context = await getSessionContext();
  if (context.role !== "owner" && context.role !== "admin") return { error: "Only an owner or admin can manage staff access." };
  const db = await createClient();
  const { data, error } = await db.rpc("manage_staff_account_security", {
    p_user_id: parsed.data.id, p_action: parsed.data.action, p_reason: parsed.data.reason,
  });
  if (error) return { error: getErrorMessage(error, "Could not update staff account security.") };
  const receipt = z.object({ sessions: z.number().int().nonnegative(), factors: z.number().int().nonnegative() }).safeParse(data);
  if (!receipt.success) return { error: "The result could not be verified. Reload before retrying." };
  revalidatePath("/settings/access");
  revalidatePath("/settings/security");
  revalidatePath("/audit-logs");
  return { receipt: receipt.data };
}
