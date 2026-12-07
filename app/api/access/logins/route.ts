import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { createStaffLoginSchema, internalStaffEmail } from "@/lib/auth/staff-logins";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const activationErrors: Record<string, string> = {
  expired: "The login request expired before it was finished. Try again.",
  credential_changed: "The login request changed while it was being created. Try again.",
  invalid_identity: "The new login did not match the request. Try again.",
  invalid_role: "The selected role is no longer available. Reload and choose another role.",
  invalid_scope: "The selected dealership is no longer active.",
  user_conflict: "This login is already linked to a staff record.",
};

/** Owner/admin creates a staff login with a username and password they choose. */
export async function POST(request: Request) {
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) {
    return NextResponse.json({ error: "Only an owner or admin can create staff logins." }, { status: 403 });
  }
  const parsed = createStaffLoginSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Review the login details." }, { status: 400 });
  }
  const input = parsed.data;
  const email = input.email ?? internalStaffEmail(input.username);
  const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");

  // 1. The database checks the actor, role, dealership and username under the access lock.
  const db = await createClient();
  const requested = await db.rpc("create_staff_login", {
    p_payload: {
      full_name: input.full_name, username: input.username, email, role_id: input.role_id,
      dealer_id: input.dealer_id, phone: input.phone, department: input.department, token_hash: tokenHash,
    },
  });
  if (requested.error) {
    const status = requested.error.code === "42501" ? 403 : ["23514", "23505"].includes(requested.error.code) ? 400 : 500;
    return NextResponse.json({ error: getErrorMessage(requested.error, "Could not create the login.") }, { status });
  }
  const invitationId = (requested.data as { id?: string } | null)?.id;
  if (!invitationId) return NextResponse.json({ error: "The login request could not be confirmed. Reload before retrying." }, { status: 500 });

  // 2. Create the auth identity and bind it through the credential-checked acceptance path.
  const admin = createAdminClient();
  let userId: string | null = null;
  try {
    const created = await admin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
      user_metadata: { full_name: input.full_name, username: input.username },
    });
    if (!created.data.user) {
      await abandon(admin, invitationId, null);
      const message = getErrorMessage(created.error, "Could not create the login.");
      return NextResponse.json({ error: /already|registered|exists/i.test(message) ? "That email already has a login." : message }, { status: 400 });
    }
    userId = created.data.user.id;

    const activated = await admin.rpc("activate_staff_login", { p_invitation: invitationId, p_user: userId, p_token_hash: tokenHash });
    const status = (activated.data as { status?: string } | null)?.status;
    if (activated.error || status !== "accepted") {
      await abandon(admin, invitationId, userId);
      return NextResponse.json({ error: activationErrors[status ?? ""] ?? getErrorMessage(activated.error, "Could not activate the login.") }, { status: 409 });
    }
    return NextResponse.json({ ok: true, user_id: userId, username: input.username });
  } catch (error) {
    await abandon(admin, invitationId, userId);
    return NextResponse.json({ error: getErrorMessage(error, "Could not create the login.") }, { status: 500 });
  }
}

/** Free the username again and remove a half-created auth identity. */
async function abandon(admin: ReturnType<typeof createAdminClient>, invitationId: string, userId: string | null) {
  await admin.from("invitations").update({ status: "revoked" }).eq("id", invitationId).eq("status", "pending");
  if (userId) await admin.auth.admin.deleteUser(userId);
}
