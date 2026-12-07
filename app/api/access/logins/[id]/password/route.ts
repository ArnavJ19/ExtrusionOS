import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { resetStaffPasswordSchema } from "@/lib/auth/staff-logins";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

/** Owner/admin sets a new password for a staff member who forgot theirs. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) {
    return NextResponse.json({ error: "Only an owner or admin can reset staff passwords." }, { status: 403 });
  }
  const { id } = await params;
  if (!z.string().guid().safeParse(id).success) return NextResponse.json({ error: "Staff member not found." }, { status: 404 });
  const parsed = resetStaffPasswordSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Enter a new password." }, { status: 400 });

  // The database checks the actor and target, and audits the reset, before the password changes.
  const db = await createClient();
  const authorized = await db.rpc("authorize_staff_password_reset", { p_user: id });
  if (authorized.error) {
    const status = authorized.error.code === "42501" ? 403 : authorized.error.code === "P0002" ? 404 : 500;
    return NextResponse.json({ error: getErrorMessage(authorized.error, "Could not reset the password.") }, { status });
  }
  try {
    const updated = await createAdminClient().auth.admin.updateUserById(id, { password: parsed.data.password });
    if (updated.error) return NextResponse.json({ error: getErrorMessage(updated.error, "Could not reset the password.") }, { status: 500 });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Could not reset the password.") }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
