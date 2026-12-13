// Phase 4: SOP step photos go to floor-media under <company>/sop_step/<run>/<file>; documents go to documents under
// <company>/sop-evidence/<run>/<file>. The database checks the stored object and that the path belongs to the run.
import { createClient } from "@/lib/supabase/browser";
import { compressPhoto } from "@/lib/floor/media-upload";
import { MEDIA_BUCKET, MEDIA_MAX_BYTES } from "@/lib/floor/shop-floor";

export const SOP_DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx"
};
export const SOP_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

export async function uploadSopPhoto(companyId: string, runId: string, file: File): Promise<string> {
  const blob = await compressPhoto(file);
  if (blob.size > MEDIA_MAX_BYTES) throw new Error("The photo must be 5 MB or less.");
  const path = `${companyId}/sop_step/${runId}/${crypto.randomUUID()}.jpg`;
  const { error } = await createClient().storage.from(MEDIA_BUCKET).upload(path, blob, { upsert: false, contentType: "image/jpeg" });
  if (error) throw new Error("The photo could not be uploaded. Check the connection and retry.");
  return path;
}

export async function uploadSopDocument(companyId: string, runId: string, file: File): Promise<string> {
  const mime = file.type.split(";")[0].trim();
  const ext = SOP_DOCUMENT_TYPES[mime];
  if (!ext) throw new Error("Upload a PDF, photo, CSV or Excel file.");
  if (file.size > SOP_DOCUMENT_MAX_BYTES) throw new Error("The document must be 10 MB or less.");
  const path = `${companyId}/sop-evidence/${runId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await createClient().storage.from("documents").upload(path, file, { upsert: false, contentType: mime });
  if (error) throw new Error("The document could not be uploaded. Check the connection and retry.");
  return path;
}
