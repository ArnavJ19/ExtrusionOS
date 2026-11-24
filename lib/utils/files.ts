import { createClient } from "@/lib/supabase/browser";
import { getStorageObjectPath } from "@/lib/utils/storage-path";

export { getStorageObjectPath } from "@/lib/utils/storage-path";

/** Write the bytes to the private path reserved by the attachment command. */
export async function uploadTenantFile(bucket: string, path: string, file: Blob) {
  const supabase = createClient();
  const { error } = await supabase.storage.from(bucket).upload(path, file, {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (error) throw error;
}

/**
 * Get a fresh signed URL for an existing storage path.
 * Use this when displaying files that were previously uploaded.
 */
export async function getSignedFileUrl(bucket: string, path: string, ttlSeconds = 3600) {
  const cleanPath = getStorageObjectPath(bucket, path);
  if (!cleanPath) return path;
  const supabase = createClient();
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(cleanPath, ttlSeconds);
  if (error || !data?.signedUrl) throw error ?? new Error("Could not generate signed URL");
  return data.signedUrl;
}
