// FS-87: photos and voice notes from the floor go to the private floor-media bucket under
// <company>/<record kind>/<record id>/<file id>.<ext>; the database then checks the stored object before linking it.
// Photos are shrunk on the phone (long side 1600 px, JPEG) so a 12 MP camera shot stays well under the 5 MB limit.
import { createClient } from "@/lib/supabase/browser";
import { MEDIA_BUCKET, MEDIA_MAX_BYTES, fitWithin, mediaPath, type MediaParent } from "./shop-floor.ts";

export async function compressPhoto(file: File, max = 1600, quality = 0.8): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new Error("Choose a photo.");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("The photo could not be read.")); i.src = url; });
    const size = fitWithin(img.naturalWidth, img.naturalHeight, max);
    const canvas = document.createElement("canvas"); canvas.width = size.width; canvas.height = size.height;
    canvas.getContext("2d")?.drawImage(img, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("The photo could not be compressed.");
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

export async function uploadFloorMedia(companyId: string, parent: MediaParent, parentId: string, blob: Blob, mime: string): Promise<string> {
  if (blob.size > MEDIA_MAX_BYTES) throw new Error("A photo or voice note must be 5 MB or less.");
  const path = mediaPath(companyId, parent, parentId, crypto.randomUUID(), mime);
  if (!path) throw new Error("This file type cannot be saved.");
  const supabase = createClient();
  const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, blob, { upsert: false, contentType: mime.split(";")[0] });
  if (error) throw error;
  return path;
}

export async function floorMediaUrl(path: string): Promise<string> {
  const supabase = createClient();
  const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) throw error ?? new Error("The file could not be opened.");
  return data.signedUrl;
}
