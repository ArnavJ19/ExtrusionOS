"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { technicalAttachmentInput } from "@/lib/validations/uploads";

const attachmentReply = z.object({ path: z.string().min(1), id: z.string().guid().optional() });

export async function technicalDocumentAttachmentAction(input: unknown) {
  const parsed = technicalAttachmentInput.safeParse(input);
  if (!parsed.success) return { success: false as const, error: "Check the attachment details and file name." };
  try {
    const context = await getSessionContext();
    if (context.dealerId || context.role.startsWith("dealer")) {
      return { success: false as const, error: "Your role cannot attach this document." };
    }
    const entry = parsed.data;
    const client = await createClient();
    const { data, error } = await client.rpc("technical_document_attachment", {
      p_operation: entry.operation,
      p_request: entry.request,
      p_entity_type: entry.entityType,
      p_entity_id: entry.entityId,
      p_document_type: entry.documentType,
      p_file_name: entry.fileName,
      p_notes: entry.notes,
    });
    if (error) {
      const message = error.code === "42501" ? "Your role cannot attach this document."
        : error.code === "23503" ? "The attachment's source record is unavailable."
        : error.code === "23514" ? "The private upload is missing or its file type or size is invalid."
        : error.code === "23505" ? "This upload was already used for different evidence. Select the file again."
        : "Could not confirm the attachment. Retry the same upload.";
      return { success: false as const, error: message };
    }
    const reply = attachmentReply.parse(data);
    if (entry.operation === "register" && !reply.id) throw Error("Missing registered attachment ID");
    return { success: true as const, ...reply };
  } catch {
    return { success: false as const, error: "Could not confirm the attachment. Retry the same upload." };
  }
}
