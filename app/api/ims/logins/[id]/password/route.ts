import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { resetStaffPasswordSchema } from "@/lib/auth/staff-logins";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** A new password for one of the dealer's people. The database decides who may reset whom, and records it, before anything changes. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionContext(), { id } = await params, hq = ["owner", "admin"].includes(session.role);
  if (!hq && session.role !== "dealer_admin") return no("Only an administrator resets passwords.", 403);
  if (!z.string().guid().safeParse(id).success) return no("That person was not found.", 404);
  const parsed = resetStaffPasswordSchema.safeParse(await request.json().catch(() => null)); if (!parsed.success) return no(parsed.error.issues[0]?.message ?? "Enter a new password.", 400);
  const allowed = await (await createClient()).rpc(hq ? "authorize_staff_password_reset" : "trade_staff_password_reset", { p_user: id });
  if (allowed.error) return no(getErrorMessage(allowed.error, "Could not reset the password."), allowed.error.code === "42501" ? 403 : allowed.error.code === "P0002" ? 404 : 500);
  try { const done = await createAdminClient().auth.admin.updateUserById(id, { password: parsed.data.password }); if (done.error) return no(getErrorMessage(done.error, "Could not reset the password."), 500); }
  catch (error) { return no(getErrorMessage(error, "Could not reset the password."), 500); }
  return NextResponse.json({ ok: true });
}
