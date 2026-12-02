import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseWebhook, verifyChallenge, verifySignature } from "@/lib/communications/whatsapp-cloud";

// FS-48: Meta's WhatsApp Cloud API webhook. GET answers the one-time verification challenge; POST carries delivery
// statuses and replies, signed with the app secret (X-Hub-Signature-256). Nothing is trusted before the signature
// checks out; afterwards every item goes to public.fs_comms_worker, which matches the number to a customer or an
// employee, honours STOP and decides approval buttons. Meta retries on non-2xx, so a valid call always gets 200.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const challenge = verifyChallenge(new URL(request.url).searchParams, process.env.WHATSAPP_VERIFY_TOKEN);
  if (!challenge) return new NextResponse("Forbidden", { status: 403 });
  return new NextResponse(challenge, { status: 200, headers: { "content-type": "text/plain" } });
}

export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 1_000_000 || !verifySignature(raw, request.headers.get("x-hub-signature-256"), process.env.WHATSAPP_APP_SECRET)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: true, ignored: "not JSON" }); }
  const { statuses, messages } = parseWebhook(body);
  let admin;
  try { admin = createAdminClient(); } catch { return NextResponse.json({ error: "Not configured" }, { status: 500 }); }
  let failed = 0;
  for (const s of statuses) {
    const r = await admin.rpc("fs_comms_worker", { p_command: "wa_status", p_payload: s });
    if (r.error) failed++;
  }
  for (const m of messages) {
    const r = await admin.rpc("fs_comms_worker", { p_command: "wa_inbound", p_payload: m });
    if (r.error) failed++;
  }
  // A database failure is worth Meta's retry (inbound handling is idempotent on the message id).
  return NextResponse.json({ statuses: statuses.length, messages: messages.length, failed }, { status: failed ? 500 : 200 });
}
