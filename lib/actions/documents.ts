"use server";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logEvent } from "@/lib/observability/log";
import { commandSchemas, type DocumentCommand, type DocumentResult } from "@/lib/documents/commands";
import { NEEDS_UPGRADE, readDocuments } from "@/lib/documents/server";

/** Every change in the Reports & Documents Centre. The database decides who may do it and in which state. */
export async function documentAction(command: DocumentCommand, payload: unknown): Promise<DocumentResult> {
  const schema = Object.hasOwn(commandSchemas, command) ? commandSchemas[command] : null;
  const parsed = schema?.safeParse(payload);
  if (!parsed?.success) return { success: false, error: parsed?.error.issues[0]?.message ?? "Check the entry and try again." };
  try {
    const context = await getSessionContext();
    if (context.dealerId) return { success: false, code: "denied", error: "Only staff can use documents." };
    const { data, error } = await (await createClient()).rpc("document_command" as never, { p_command: command, p_payload: parsed.data } as never);
    if (error) {
      const code = error.code ?? "";
      if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, code: "missing", error: NEEDS_UPGRADE };
      if (["22023", "42501", "40001"].includes(code)) return { success: false, code, error: error.message };
      if (code === "23505") return { success: false, code, error: "That already exists." };
      if (code === "23514") return { success: false, code, error: "One of the values is not allowed. Check the entry." };
      logEvent("error", "documents.command_failed", { command, code });
      return { success: false, code, error: "The change was not saved. Try again." };
    }
    revalidatePath("/documents", "layout");
    return { success: true, data: (data ?? {}) as Record<string, unknown> };
  } catch { return { success: false, error: "The change was not saved. Check the connection and try again." }; }
}

/** Records of one kind, for choosing what a document is about. */
export async function documentRecords(anchor: string, q: string, id?: string): Promise<{ id: string; label: string; at: string | null }[]> {
  if (!/^[a-z_]{2,30}$/.test(anchor) || q.length > 80 || (id && !/^[0-9a-f-]{36}$/.test(id))) return [];
  const read = await readDocuments<{ items: { id: string; label: string; at: string | null }[] }>("records", { anchor, q, ...(id ? { id } : {}) });
  return read.ok ? read.data.items : [];
}
