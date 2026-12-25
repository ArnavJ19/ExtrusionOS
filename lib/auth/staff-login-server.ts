import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getErrorMessage } from "@/lib/utils/errors";

const activationErrors: Record<string, string> = {
  expired: "The login request expired before it was finished. Try again.",
  credential_changed: "The login request changed while it was being created. Try again.",
  invalid_identity: "The new login did not match the request. Try again.",
  invalid_role: "The selected role is no longer available. Reload and choose another role.",
  invalid_scope: "The selected dealership is no longer active.",
  user_conflict: "This login is already linked to a staff record.",
};

/** Creates the auth identity for a login request the database already approved, and binds it through the credential-checked path. */
export async function finishStaffLogin(input: { full_name: string; username: string; password: string }, email: string, invitationId: string, tokenHash: string): Promise<{ status: number; error?: string; user_id?: string }> {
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
      return { status: 400, error: /already|registered|exists/i.test(message) ? "That email already has a login." : message };
    }
    userId = created.data.user.id;

    const activated = await admin.rpc("activate_staff_login", { p_invitation: invitationId, p_user: userId, p_token_hash: tokenHash });
    const status = (activated.data as { status?: string } | null)?.status;
    if (activated.error || status !== "accepted") {
      await abandon(admin, invitationId, userId);
      return { status: 409, error: activationErrors[status ?? ""] ?? getErrorMessage(activated.error, "Could not activate the login.") };
    }
    return { status: 200, user_id: userId };
  } catch (error) {
    await abandon(admin, invitationId, userId);
    return { status: 500, error: getErrorMessage(error, "Could not create the login.") };
  }
}

/** Free the username again and remove a half-created auth identity. */
async function abandon(admin: ReturnType<typeof createAdminClient>, invitationId: string, userId: string | null) {
  await admin.from("invitations").update({ status: "revoked" }).eq("id", invitationId).eq("status", "pending");
  if (userId) await admin.auth.admin.deleteUser(userId);
}
