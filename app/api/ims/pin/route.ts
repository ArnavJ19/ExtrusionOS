import { createClient as createPlainClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSupabasePublishableKey, getSupabaseUrl } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { hashKey } from "@/lib/trade/device-server";
import { tradeError } from "@/lib/trade/errors";
import { checkRateLimit } from "@/lib/utils/rate-limit";

const schema = z.object({ password: z.string().min(1).max(200), pin: z.string().regex(/^\d{4,6}$/, "The PIN must be 4 to 6 digits") }).strict();
const no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** Sets the signed-in person's own PIN. The password is asked again, so an open screen is not enough to take over a PIN. */
export async function POST(request: Request) {
  const session = await getSessionContext(), parsed = schema.safeParse(await request.json().catch(() => null));
  if (session.role !== "dealer_staff") return no("A PIN is for the staff of a dealer. Administrators sign in with their password.", 403);
  if (!parsed.success) return no(parsed.error.issues[0]?.message ?? "Review the entry.", 400);
  const limit = await checkRateLimit(hashKey(`pin-set:${session.userId}`), { limit: 8, windowSeconds: 900 }); if (!limit.allowed) return no(limit.available ? "Too many tries. Wait 15 minutes." : "This is temporarily unavailable.", limit.available ? 429 : 503);
  const { data: { user } } = await (await createClient()).auth.getUser(); if (!user?.email) return no("Sign in again.", 401);
  const plain = createPlainClient(getSupabaseUrl(), getSupabasePublishableKey(), { auth: { persistSession: false, autoRefreshToken: false } }), check = await plain.auth.signInWithPassword({ email: user.email, password: parsed.data.password });
  if (check.error || check.data.user?.id !== user.id) return no("That is not your password.", 403);
  await plain.auth.signOut({ scope: "local" }).catch(() => undefined);
  const saved = await createAdminClient().rpc("trade_pin_worker", { p_command: "save", p_payload: { user_id: user.id, pin: parsed.data.pin } });
  return saved.error ? no(tradeError(saved.error).error, 400) : NextResponse.json({ ok: true });
}
