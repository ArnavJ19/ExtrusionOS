"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { searchIndexedRecords } from "@/lib/entities/search";
import type { FindResponse } from "@/lib/workflow/instant-search";

export async function instantFindAction(input: string): Promise<FindResponse> {
  try {
    const context = await getSessionContext();
    return await searchIndexedRecords(context, z.string().max(80).parse(input));
  } catch {
    return { query: "", items: [], unavailable: [], error: "Search is unavailable. Retry the lookup." };
  }
}
