// FS-44: choices for a form are searched on the server, so a list never ends silently at its first few hundred records.
import { customerIdentities, profileIdentities, type RecordClient } from "./record-reads.ts";

export const PICKER_KINDS = ["customer", "profile", "die"] as const;
export type PickerKind = (typeof PICKER_KINDS)[number];
export type PickerOption = { value: string; label: string };
export const PICKER_LIMIT = 30;

/** Search text without the characters that would change a filter. */
export const pickerTerm = (value: string) => value.replace(/[%*_,()"'\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

export function pickerRequest(db: RecordClient, companyId: string, kind: PickerKind) {
  if (kind === "customer") return customerIdentities(db, companyId).is("deleted_at", null);
  if (kind === "profile") return profileIdentities(db, companyId).is("deleted_at", null);
  return db.from("dies").select("id, die_number").eq("company_id", companyId).is("deleted_at", null);
}

export const PICKER_SEARCH: Record<PickerKind, { fields: string[]; order: string }> = {
  customer: { fields: ["customer_name", "company_name"], order: "customer_name" },
  profile: { fields: ["profile_code", "profile_name"], order: "profile_code" },
  die: { fields: ["die_number"], order: "die_number" },
};

export function pickerOption(kind: PickerKind, row: Record<string, unknown>): PickerOption {
  const parts = kind === "customer" ? [row.company_name || row.customer_name] : kind === "profile" ? [row.profile_code, row.profile_name] : [row.die_number];
  return { value: String(row.id), label: parts.filter(Boolean).join(" · ") || String(row.id).slice(0, 8) };
}
