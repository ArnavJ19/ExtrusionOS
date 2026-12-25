import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";

/** The random key of a shared counter computer. It proves the device, never a person; the PIN or password does that. */
export const DEVICE_COOKIE = "ims_device";
/** Minutes without use before the screen locks. Readable by the page; it grants nothing. */
export const LOCK_COOKIE = "ims_lock";
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
export const deviceKey = async () => { const v = (await cookies()).get(DEVICE_COOKIE)?.value; return v && /^[A-Za-z0-9_-]{40,60}$/.test(v) ? v : null; };
export type PinDevice = { device: { id: string; name: string; lock_minutes: number; unit_id: string; dealer: string } | null; people: { id: string; name: string }[] };
/** Who can sign in by PIN on this computer. Nobody, when it is not registered or was removed. */
export async function pinDevice(): Promise<PinDevice> {
  const key = await deviceKey(); if (!key) return { device: null, people: [] };
  const { data, error } = await createAdminClient().rpc("trade_pin_worker", { p_command: "people", p_payload: { token_hash: hashKey(key) } });
  return error || !(data as PinDevice | null)?.device ? { device: null, people: [] } : data as PinDevice;
}
