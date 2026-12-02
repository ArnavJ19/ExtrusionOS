import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { exportQueryFromView } from "@/lib/comms/commands";
import { buildXlsx, XLSX_MIME } from "@/lib/exports/xlsx";
import { databaseSheet, exportFileName, isExportableModule, moduleTitle } from "@/lib/exports/database-export";
import type { UserRole } from "@/types/app";

// FS-78: "Export to Excel" on a database page. The rows come from public.fs_export_rows as the signed-in person, so
// the list's own role check, company scope and *_authorized views apply; the columns are the ones their role may read
// on that page. Up to 2,000 rows; the file says so when there were more.
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const moduleKey = url.searchParams.get("module") ?? "";
  if (!isExportableModule(moduleKey)) return NextResponse.json({ error: "This list cannot be exported." }, { status: 404 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in to export." }, { status: 401 });
  const { data: me } = await supabase.from("app_users").select("role, dealer_id, is_active").eq("id", user.id).maybeSingle();
  if (!me?.is_active || me.dealer_id || ["dealer_admin", "dealer_staff"].includes(me.role)) return NextResponse.json({ error: "Not permitted." }, { status: 403 });
  const params = new URLSearchParams(url.search);
  params.delete("module");
  const result = await supabase.rpc("fs_export_rows", { p_module: moduleKey, p_query: exportQueryFromView(params.toString()), p_limit: 2000 });
  if (result.error) {
    const denied = result.error.code === "42501";
    return NextResponse.json({ error: denied ? "Your role cannot open this list." : "The export could not be prepared. Check the filters and retry." }, { status: denied ? 403 : 400 });
  }
  const data = result.data as { rows: Record<string, unknown>[]; count: number; truncated: boolean };
  const at = new Date();
  const stamp = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(at);
  const title = `${moduleTitle(moduleKey)} · exported ${stamp} IST · ${data.truncated ? `first ${data.rows.length} of ${data.count} rows` : `${data.rows.length} rows`}`;
  const file = buildXlsx([databaseSheet(moduleKey, me.role as UserRole, data.rows, title)]);
  return new NextResponse(Buffer.from(file), {
    status: 200,
    headers: { "content-type": XLSX_MIME, "content-disposition": `attachment; filename="${exportFileName(moduleKey, at)}"`, "cache-control": "private, no-store" }
  });
}
