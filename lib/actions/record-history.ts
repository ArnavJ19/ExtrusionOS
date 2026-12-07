"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const requestSchema = z.object({
  type: z.string().regex(/^[a-z_]+$/).max(60),
  id: z.string().guid(),
  page: z.number().int().min(1).max(10000),
});
const value = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const responseSchema = z.object({
  has_more: z.boolean(),
  rows: z.array(z.object({
    id: z.string().guid(),
    action_type: z.string(),
    occurred_at: z.string(),
    actor_name: z.string().nullable(),
    actor_role: z.string().nullable(),
    changes: z.array(z.object({ field: z.string(), old_value: value, new_value: value })),
  })),
});

export async function readRecordHistoryAction(input: unknown) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: "Choose a record and a valid history page." };
  const context = await getSessionContext();
  if (context.dealerId) return { error: "Staff history is unavailable." };
  const db = await createClient();
  const { type, id, page } = parsed.data;
  const { data, error } = await db.rpc("get_record_history", { p_type: type, p_id: id, p_page: page });
  if (error) return { error: "Record history could not be loaded." };
  const result = responseSchema.safeParse(data);
  return result.success ? { result: result.data } : { error: "Record history could not be verified." };
}
