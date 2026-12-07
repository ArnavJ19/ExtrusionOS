"use server";

import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { technicalDrawingUploadRules, validateUploadFile } from "@/lib/validations/uploads";

const registrationInput = z.strictObject({
  operation: z.enum(["prepare", "register"]),
  request: z.string().guid(),
  title: z.string().trim().min(1, "Enter the drawing title.").max(500),
  notes: z.string().trim().max(2000),
  entityType: z.enum(["die", "profile", "quote", "order", "customer", "general"]),
  entityId: z.string().guid("Enter a valid related record ID.").nullable(),
  file: z.strictObject({
    name: z.string().trim().min(1).max(170, "Use a file name of 170 characters or fewer."),
    size: z.number().int().positive(),
    type: z.string(),
  }).nullable(),
});

const preparedDrawing = z.object({ registered: z.boolean() }).and(z.union([
  z.object({ path: z.string(), mime_type: z.string() }),
  z.object({ path: z.null(), mime_type: z.null() }),
]));
const savedDrawing = z.object({
  id: z.string().guid(),
  drawing_number: z.string(),
  title: z.string(),
  related_entity_type: z.string(),
  related_entity_id: z.string().guid().nullable(),
  revision_number: z.number().int(),
  approval_status: z.string(),
  notes: z.string().nullable(),
  created_at: z.string(),
  file_name: z.string().nullable(),
  file_mime_type: z.string().nullable(),
  storage_bucket: z.string().nullable(),
  storage_path: z.string().nullable(),
  file_url: z.string().nullable(),
});

export async function technicalDrawingRegistrationAction(input: unknown) {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !["owner", "admin", "sales_manager", "production_manager", "quality"].includes(context.role)) {
      return { success: false as const, error: "You do not have permission to register technical drawings." };
    }
    const parsed = registrationInput.safeParse(input);
    if (!parsed.success) {
      return { success: false as const, error: parsed.error.issues[0]?.message ?? "Check the drawing details." };
    }
    const { operation, request, title, notes, entityType, entityId, file } = parsed.data;
    if (file) {
      const validation = validateUploadFile(file, technicalDrawingUploadRules);
      if (!validation.ok) return { success: false as const, error: validation.error ?? "Select a valid drawing file." };
    }

    const db = await createClient();
    const result = await db.rpc("technical_drawing_registration", {
      p_operation: operation,
      p_request: request,
      p_payload: {
        title, notes, entity_type: entityType, entity_id: entityId,
        file_name: file?.name ?? null, file_size: file?.size ?? null,
      },
    });
    if (result.error) throw result.error;
    if (operation === "prepare") {
      return { success: true as const, operation, data: preparedDrawing.parse(result.data) };
    }
    const drawing = savedDrawing.parse(result.data);
    return {
      success: true as const,
      operation,
      data: {
        ...drawing,
        uploaded_by: context.fullName ?? context.email ?? "User",
        related_entity_id: drawing.related_entity_id ?? "",
        notes: drawing.notes ?? "",
      },
    };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not confirm the drawing. Retry the same details.") };
  }
}
