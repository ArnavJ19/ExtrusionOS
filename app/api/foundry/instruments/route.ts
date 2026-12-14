import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { instrumentPacket } from "@/lib/foundry/workstream";
import { getSupabasePublishableKey, getSupabaseUrl } from "@/lib/supabase/config";

const maximumBytes = 16000;

export async function POST(request: Request) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return NextResponse.json({ error: "Instrument credential required." }, { status: 401 });

  const reader = request.body?.getReader();
  if (!reader) return NextResponse.json({ error: "Instrument packet required." }, { status: 400 });
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel();
        return NextResponse.json({ error: "Instrument packet is too large." }, { status: 413 });
      }
      body += decoder.decode(part.value, { stream: true });
    }
    body += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Invalid instrument JSON." }, { status: 400 });
  }
  const packet = instrumentPacket.safeParse(decoded);
  if (!packet.success) return NextResponse.json({ error: "Invalid instrument packet fields." }, { status: 400 });

  const db = createClient(getSupabaseUrl(), getSupabasePublishableKey(), { auth: { persistSession: false } });
  const p = packet.data;
  const { data, error } = await db.rpc("ingest_foundry_instrument_packet", {
    p_device: p.device_id, p_token: token, p_packet: p.packet_id, p_time: p.measured_at,
    p_subject_kind: p.subject_kind, p_subject: p.subject_id, p_values: p.readings
  });
  if (error?.code === "42501") return NextResponse.json({ error: "Instrument credential rejected." }, { status: 401 });
  if (error?.code === "23514" || error?.code === "23505") {
    // Connection health shows refusals; logging one never changes the answer to the device.
    await db.rpc("record_instrument_rejection", { p_device: p.device_id, p_token: token, p_packet: p.packet_id, p_reason: error.message }).then(() => undefined, () => undefined);
    return NextResponse.json({ error: error.message }, { status: 422 });
  }
  if (error) return NextResponse.json({ error: "Instrument capture unavailable. Retry this packet ID." }, { status: 503 });
  return NextResponse.json({ id: data });
}
