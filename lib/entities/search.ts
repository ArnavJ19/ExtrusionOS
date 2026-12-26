import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { searchRecordLink } from "@/lib/entities/search-record-link";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { tradeFindResults } from "@/lib/trade/search";
import { cleanFindQuery, findNextAction, rankFindResults, type FindResponse, type FindResult } from "@/lib/workflow/instant-search";
import type { SessionContext } from "@/types/app";

const resultSchema = z.object({
  type_key: z.string(),
  record_id: z.string().guid(),
  record_number: z.string(),
  title: z.string(),
  status: z.string(),
});

export async function searchIndexedRecords(context: SessionContext, input: string, limit = 24): Promise<FindResponse> {
  const query = cleanFindQuery(input);
  if (input.length > 80 || query.length < 2) return { query, items: [], unavailable: [] };

  const supabase = await createClient();
  const [{ data, error }, dealers] = await Promise.all([supabase.rpc("search_records", { p_query: input, p_limit: limit }), hasRouteAccess("/ims", context.role) ? supabase.rpc("trade_search", { p_query: input, p_limit: Math.min(limit, 24) }) : null]);
  const parsed = z.array(resultSchema).safeParse(data);
  if (error || !parsed.success) return { query, items: [], unavailable: [], error: "Search is unavailable. Retry the lookup." };

  const items: FindResult[] = [];
  for (const row of parsed.data) {
    const link = searchRecordLink(row.type_key, row.record_id, context.role);
    if (!link) continue;
    items.push({
      id: row.record_id,
      resource: link.table,
      label: link.label,
      title: row.record_number || row.title,
      detail: row.record_number === row.title || !row.record_number ? "" : row.title,
      status: row.status,
      href: link.href,
      action: findNextAction(link.table, row.record_id, row.status, context.role),
    });
  }
  const found = tradeFindResults(dealers?.data ?? [], Boolean(context.dealerId));
  return { query, items: found.length ? rankFindResults([...items, ...found], query).slice(0, Math.max(limit, 24)) : items, unavailable: dealers?.error ? ["dealer records"] : [] };
}
