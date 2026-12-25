import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { appUrl } from "@/lib/communications/delivery-server";
import { createClient } from "@/lib/supabase/server";
import { DEVICE_COOKIE, LOCK_COOKIE, hashKey } from "@/lib/trade/device-server";
import { tradeError } from "@/lib/trade/errors";

const schema = z.object({ unit_id: z.string().guid(), request_id: z.string().guid(), name: z.string().trim().min(2, "Name this computer").max(60), lock_minutes: z.number().int().min(1).max(60) }).strict();
/** Makes this computer a shared counter. The database checks that the person is an administrator of the dealer. */
export async function POST(request: Request) {
  await getSessionContext(); const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Review the entry." }, { status: 400 });
  const key = randomBytes(32).toString("base64url"), { error } = await (await createClient()).rpc("trade_command", { p_command: "device.register", p_payload: { ...parsed.data, token_hash: hashKey(key) } as never });
  if (error) return NextResponse.json({ error: tradeError(error).error }, { status: error.code === "42501" ? 403 : 400 });
  const response = NextResponse.json({ ok: true }), base = { sameSite: "strict" as const, secure: appUrl().startsWith("https"), path: "/", maxAge: 60 * 60 * 24 * 365 };
  response.cookies.set(DEVICE_COOKIE, key, { ...base, httpOnly: true }); response.cookies.set(LOCK_COOKIE, String(parsed.data.lock_minutes), base); return response;
}
