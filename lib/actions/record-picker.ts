"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { PICKER_KINDS, PICKER_LIMIT, PICKER_SEARCH, pickerOption, pickerRequest, pickerTerm, type PickerKind, type PickerOption } from "@/lib/data/record-picker";
import { createClient } from "@/lib/supabase/server";

const requestSchema = z.object({ kind: z.enum(PICKER_KINDS), query: z.string().max(200).default(""), selected: z.string().guid().optional() }).strict();
const RESOURCE = { customer: "customers", profile: "profiles", die: "dies" } as const satisfies Record<PickerKind, string>;

/** Up to 30 matches in the person's own company, with the record already chosen always among them. */
export async function searchRecordsAction(input: unknown): Promise<{ success: true; options: PickerOption[]; more: boolean } | { success: false; error: string }> {
  const request = requestSchema.safeParse(input);
  if (!request.success) return { success: false, error: "Review the search." };
  const context = await getSessionContext();
  const { kind, query, selected } = request.data;
  // Quality staff choose customers and profiles for documents and restrictions without the customer or profile module.
  const allowed = !context.dealerId && !context.role.startsWith("dealer") && (can(context.role, "read", RESOURCE[kind]) || can(context.role, "read", "quality") || can(context.role, "read", "financials"));
  if (!allowed) return { success: false, error: "Your role cannot search these records." };
  try {
    const db = await createClient(), { fields, order } = PICKER_SEARCH[kind], term = pickerTerm(query);
    const search = pickerRequest(db, context.companyId, kind);
    const [found, chosen] = await Promise.all([
      (term ? search.or(fields.map(field => `${field}.ilike.*${term}*`).join(",")) : search).order(order).order("id").limit(PICKER_LIMIT + 1),
      selected ? pickerRequest(db, context.companyId, kind).eq("id", selected).maybeSingle() : null,
    ]);
    if (found.error || chosen?.error) return { success: false, error: "The records could not be searched. Retry." };
    const rows = (found.data ?? []) as Record<string, unknown>[];
    const options = rows.slice(0, PICKER_LIMIT).map(row => pickerOption(kind, row));
    if (chosen?.data && !options.some(option => option.value === selected)) options.unshift(pickerOption(kind, chosen.data as Record<string, unknown>));
    return { success: true, options, more: rows.length > PICKER_LIMIT };
  } catch {
    return { success: false, error: "The records could not be searched. Retry." };
  }
}
