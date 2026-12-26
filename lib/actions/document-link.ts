"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { documentVerificationLink } from "@/lib/pdf/verification";
import { VERIFICATION_SOURCES, verifiedDocument } from "@/lib/pdf/verification-records";

const requestSchema = z.object({ kind: z.enum(["quote", "invoice", "dispatch"]), id: z.string().guid() }).strict();

/** FS-138: the public link that lets a customer check a document they were sent. Null until the document is issued. */
export async function customerDocumentLinkAction(input: unknown): Promise<string | null> {
  const request = requestSchema.safeParse(input);
  if (!request.success) return null;
  const context = await getSessionContext();
  if (context.dealerId) return null;
  const { id } = request.data, kind = request.data.kind === "dispatch" ? "challan" as const : request.data.kind;
  const source = VERIFICATION_SOURCES[kind], db = await createClient();
  // Read as the signed-in person, so a link can be made only for a record they may open.
  const { data, error } = await db.from(kind === "quote" ? "quotes_authorized" : source.table)
    .select<string, Record<string, unknown>>(source.columns).eq("company_id", context.companyId).eq("id", id).maybeSingle();
  if (error || !data) return null;
  const version = kind === "quote" ? Number(data.revision_number ?? 1) : 1;
  return verifiedDocument(kind, version, id, data) ? documentVerificationLink([kind, context.companyId, id, version]) : null;
}
