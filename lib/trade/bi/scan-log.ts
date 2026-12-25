import "server-only";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
/** Remembers who scanned which code. A scan that cannot be written down never blocks the person. */
export async function logScan(unit: string, code: string, found: { kind: string; id: string } | null, purpose = "lookup") { try { const ok = found && ["lot", "location", "document"].includes(found.kind); await (await createClient()).rpc("trade_command", { p_command: "scan.log", p_payload: { unit_id: unit, code: code.slice(0, 400), purpose, ...(ok ? { kind: found.kind, ref_id: found.id } : {}), request_id: randomUUID() } as never }); } catch { /* the scan itself still works */ } }
