import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { finishStaffLogin } from "@/lib/auth/staff-login-server";
import { createStaffLoginSchema, internalStaffEmail } from "@/lib/auth/staff-logins";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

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
  const done = await finishStaffLogin(input, email, invitationId, tokenHash);
  return done.error ? NextResponse.json({ error: done.error }, { status: done.status }) : NextResponse.json({ ok: true, user_id: done.user_id, username: input.username });
}
