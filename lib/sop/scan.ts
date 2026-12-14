import { parseScanInput } from "../qr/payload.ts";

export type ScanValue = { scan_id: string } | { code: string };

/** A scanned ExtrusionOS label gives the record id; a typed or printed code is sent as the code. Links are refused. */
export function scanEvidence(value: string): ScanValue | { error: string } {
  const input = parseScanInput(value);
  if (input.kind === "rejected") return { error: input.reason };
  if (input.kind === "v1") return { scan_id: input.payload.entityId };
  if (input.kind === "v2" || input.kind === "uuid") return { scan_id: input.entityId };
  return { code: input.raw };
}
