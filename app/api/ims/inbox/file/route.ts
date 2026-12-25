import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { INBOX_BUCKET } from "@/lib/trade/inbox-server";
import { tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
const no = (status: number) => NextResponse.json({ error: "File not available." }, { status });
/** One file a customer sent. The database decides, as the signed-in person, whether they may see that conversation. Only pictures, PDFs and sound open in the page; the rest is saved. */
export async function GET(request: Request) {
  try {
    const id = z.string().guid().safeParse(new URL(request.url).searchParams.get("id")), session = await getSessionContext(); if (!session.companyId || !id.success) return no(404);
    const row = await tradeRead("chat.file", { id: id.data }); if (!row.ok) return no(404); const { path, mime, name } = row.data as { path: string; mime: string; name: string };
    const file = await createAdminClient().storage.from(INBOX_BUCKET).download(path); if (file.error) return no(503);
    const shown = /^(image\/(jpeg|png|webp)|application\/pdf|audio\/[a-z0-9]+)$/.test(mime), safe = name.replace(/[^\p{L}\p{N}._ -]+/gu, "-").slice(0, 120) || "file";
    return new NextResponse(file.data, { headers: { "Content-Type": shown ? mime : "application/octet-stream", "Content-Disposition": `${shown ? "inline" : "attachment"}; filename="${safe.replace(/[^\x20-\x7e]/g, "-")}"; filename*=UTF-8''${encodeURIComponent(safe)}`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return no(503); }
}
