import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { finishStaffLogin } from "@/lib/auth/staff-login-server";
import { createStaffLoginSchema, internalStaffEmail } from "@/lib/auth/staff-logins";
import { createClient } from "@/lib/supabase/server";
import { tradeRead } from "@/lib/trade/server";
import { getErrorMessage } from "@/lib/utils/errors";

const schema = createStaffLoginSchema.omit({ role_id: true, dealer_id: true, department: true }).extend({ unit_id: z.string().guid("Choose the dealer"), kind: z.enum(["dealer_admin", "dealer_staff"]) }).strict();
const no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** A login for a dealer's people. Omalco's owner or admin makes any; a dealer's administrator makes staff of the own dealer. */
export async function POST(request: Request) {
  const session = await getSessionContext(), hq = ["owner", "admin"].includes(session.role), parsed = schema.safeParse(await request.json().catch(() => null));
  if (!hq && session.role !== "dealer_admin") return no("Only an administrator creates logins.", 403);
  if (!parsed.success) return no(parsed.error.issues[0]?.message ?? "Review the login details.", 400);
  const input = parsed.data, email = input.email ?? internalStaffEmail(input.username), token_hash = createHash("sha256").update(randomBytes(32)).digest("hex"), db = await createClient(), base = { full_name: input.full_name, username: input.username, email, phone: input.phone, token_hash };
  let asked;
  if (hq) {
    const [dealer, role] = await Promise.all([tradeRead("dealers", { id: input.unit_id }), db.from("roles").select("id").eq("company_id", session.companyId).eq("role_key", input.kind).eq("is_active", true).limit(1).maybeSingle()]);
    if (!dealer.ok || !dealer.data.rows[0]) return no("Choose an open dealer.", 400); if (!role.data) return no("The dealer login role is not set up. Open Settings, Users and roles once, then try again.", 409);
    asked = await db.rpc("create_staff_login", { p_payload: { ...base, role_id: role.data.id, dealer_id: dealer.data.rows[0].dealer_id } });
  } else {
    if (input.kind !== "dealer_staff") return no("Omalco creates administrator logins.", 403);
    asked = await db.rpc("trade_staff_login", { p_payload: base });
  }
  if (asked.error) return no(getErrorMessage(asked.error, "Could not create the login."), asked.error.code === "42501" ? 403 : ["23514", "23505"].includes(asked.error.code) ? 400 : 500);
  const id = (asked.data as { id?: string } | null)?.id; if (!id) return no("The login request could not be confirmed. Reload before retrying.", 500);
  const done = await finishStaffLogin(input, email, id, token_hash);
  return done.error ? no(done.error, done.status) : NextResponse.json({ ok: true, user_id: done.user_id, username: input.username });
}
