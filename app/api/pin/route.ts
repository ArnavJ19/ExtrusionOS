import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { deviceKey, hashKey } from "@/lib/trade/device-server";

export const dynamic = "force-dynamic";
const schema = z.object({ user_id: z.string().guid(), pin: z.string().regex(/^\d{4,6}$/) }).strict();
const no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** PIN sign-in on a registered shared computer. The database checks device, dealer, person and PIN; then the person gets a normal session of their own. */
export async function POST(request: Request) {
  const key = await deviceKey(), parsed = schema.safeParse(await request.json().catch(() => null));
  if (!key) return no("This computer is not a shared counter. Sign in with your username and password.", 403);
  if (!parsed.success) return no("Enter your PIN.", 400);
  try {
    const admin = createAdminClient(), { data, error } = await admin.rpc("trade_pin_worker", { p_command: "enter", p_payload: { token_hash: hashKey(key), ...parsed.data } }), r = data as { ok?: boolean; email?: string; user_id?: string; message?: string; device?: null } | null;
    if (error) return no("Sign-in is unavailable. Use your username and password.", 503);
    if (r?.device === null) return no("This computer is no longer a shared counter. Sign in with your username and password.", 403);
    if (!r?.ok || !r.email) return no(r?.message ?? "Wrong PIN.", 401);
    // A one-time token made here and used here: nothing is mailed, and it never reaches the browser.
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: r.email }), token = link.data?.properties?.hashed_token;
    if (link.error || !token || link.data.user?.id !== r.user_id) return no("Sign-in is unavailable. Use your username and password.", 503);
    const client = await createClient(); await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    const done = await client.auth.verifyOtp({ type: "magiclink", token_hash: token });
    return done.error || !done.data.session ? no("Sign-in could not be completed. Use your username and password.", 503) : NextResponse.json({ ok: true });
  } catch { return no("Sign-in is unavailable. Use your username and password.", 503); }
}
