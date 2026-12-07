import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { custodyReaders } from "@/lib/quality/workstream";
import { createClient } from "@/lib/supabase/server";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success) return new NextResponse(null, { status: 400 });
  const context = await getSessionContext();
  if (context.dealerId || !custodyReaders.includes(context.role)) return new NextResponse(null, { status: 403 });
  const db = await createClient();
  const result = await db.rpc("get_finishing_shade_photo", { p_shade: id.data });
  const image = z.object({ path: z.string(), mime: z.enum(["image/jpeg", "image/png", "image/webp"]) }).safeParse(result.data);
  if (!image.success || !image.data.path.startsWith(`${context.companyId}/`)) return new NextResponse(null, { status: 404 });
  const file = await db.storage.from("documents").download(image.data.path);
  if (file.error || file.data.type !== image.data.mime) return new NextResponse(null, { status: 404 });
  return new NextResponse(file.data, { headers: { "Content-Type": image.data.mime, "Cache-Control": "private, no-store" } });
}
