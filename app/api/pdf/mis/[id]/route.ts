import { NextResponse } from "next/server";
import { readStoredJson } from "@/lib/database/json-contracts";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { buildMisPackPdf } from "@/lib/pdf/mis-pack-pdf";
import { companyLogo } from "@/lib/pdf/logo-loader-node";
import { MIS_ROLES } from "@/lib/fs-costing/commands";
import type { MisPackData } from "@/lib/reports/mis-pack";

// FS-74: printable MIS pack. Read through the MIS gateway (company and role checked in the database); the PDF prints the
// stored pack only, so it shows what was issued even after later corrections.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(MIS_ROLES as readonly string[]).includes(context.role)) return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  const parsed = z.string().guid().safeParse((await params).id);
  if (!parsed.success) return NextResponse.json({ error: "Invalid MIS pack ID" }, { status: 400 });
  const supabase = await createClient();
  const read = await supabase.rpc("fs_mis", { p_command: "pack", p_payload: { id: parsed.data } });
  if (read.error) return NextResponse.json({ error: read.error.message?.startsWith("AP: ") ? read.error.message.slice(4) : "The MIS pack is unavailable." }, { status: read.error.code === "42501" ? 403 : 404 });
  const p = read.data as { data: MisPackData; version: number; generated_at: string; generated_by: string | null; source: string; month: string };
  try {
    readStoredJson("mis_packs.data", p.data);
    const bytes = await buildMisPackPdf({ pack: p.data, version: p.version, generatedAt: p.generated_at, generatedBy: p.generated_by, source: p.source, logo: await companyLogo(supabase, context.companyId) });
    const name = `mis-pack-${String(p.data.month)}${p.version > 1 ? `-v${p.version}` : ""}.pdf`;
    return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "The MIS pack PDF could not be built." }, { status: 500 });
  }
}
