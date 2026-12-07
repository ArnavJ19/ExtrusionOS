import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { sendInviteEmail } from "@/lib/communications/email";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const inviteSchema = z.object({
  full_name: z.string().trim().min(2).max(180),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().max(180).optional(),
  role_id: z.string().guid(),
  dealer_id: z.string().guid().nullish(),
  branch_id: z.string().guid().nullish(),
  sales_region: z.string().trim().max(180).nullish(),
  department: z.string().trim().max(180).nullish(),
  expires_in_days: z.number().int().min(1).max(30).default(7),
}).strict();
const receipt = z.object({ id: z.string().guid(), email: z.string().email(), full_name: z.string(), expires_at: z.string() });

export async function POST(request: Request) {
  const context = await getSessionContext();
  if (!can(context.role, "create", "users")) {
    return NextResponse.json({ error: "You do not have permission to invite users." }, { status: 403 });
  }
  const parsed = inviteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Review the invitation details." }, { status: 400 });

  try {
    const token = randomBytes(32).toString("base64url");
    const db = await createClient();
    const result = await db.rpc("create_staff_invitation", {
      p_payload: { ...parsed.data, token_hash: createHash("sha256").update(token).digest("hex") },
    });
    if (result.error) {
      const status = result.error.code === "42501" ? 403 : ["23514", "23505"].includes(result.error.code) ? 400 : 500;
      return NextResponse.json({ error: getErrorMessage(result.error, "Could not create invite.") }, { status });
    }
    const invite = receipt.safeParse(result.data);
    if (!invite.success) return NextResponse.json({ error: "The invitation could not be verified. Reload the invitation list." }, { status: 500 });

    const email = await sendInviteEmail({
      to: invite.data.email,
      fullName: invite.data.full_name,
      companyName: context.companyName,
      inviteLink: new URL(`/accept-invite?token=${token}`, request.url).href,
      expiresAt: invite.data.expires_at,
    });
    return NextResponse.json({ invite: invite.data, email });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Invite creation failed.") }, { status: 500 });
  }
}
