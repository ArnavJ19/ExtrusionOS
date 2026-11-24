import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { logAuditEvent } from "@/lib/enterprise/audit";
import { coreExportPlan, exportCoreTables, moduleExportTables } from "@/lib/data-export/core-export";
import { recordsToCsv } from "@/lib/utils/csv";

export const maxDuration = 60;
const exportSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("core") }),
  z.object({ kind: z.literal("documents") }), z.object({ kind: z.literal("module"), module: z.string().max(40) })]);

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ error: "Same-origin export required" }, { status: 403 });
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) return NextResponse.json({ error: "Permission denied to export company data" }, { status: 403 });
  const input = exportSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Invalid export request" }, { status: 400 });
  if (input.data.kind === "module" && !Object.hasOwn(moduleExportTables, input.data.module)) return NextResponse.json({ error: "Unsupported export module" }, { status: 400 });
  const db = await createClient();
  async function rows(table: string, columns = "*") {
    const records: Record<string, unknown>[] = [];
    while (records.length <= 10000) {
      const size = Math.min(1000, 10001 - records.length);
      const result = await db.from(table).select(columns).eq("company_id", context.companyId).order("id").range(records.length, records.length + size - 1);
      if (result.error) throw new Error(`Could not export ${table}`);
      const page = (result.data ?? []) as unknown as Record<string, unknown>[];
      records.push(...page);
      if (records.length > 10000) throw new Error(`${table} exceeds the 10,000 row export limit. Use a managed database backup.`);
      if (page.length < size) return records;
    }
    return records;
  }
  try {
    let body: string; let file: string; let contentType: string; let action: string; let entity: string; let metadata: Record<string, unknown>; let incomplete = false;
    if (input.data.kind === "core") {
      const result = await exportCoreTables(coreExportPlan, rows);
      incomplete = result.manifest.errors.length > 0 || result.manifest.skipped.length > 0;
      body = JSON.stringify({ exported_at: new Date().toISOString(), company_id: context.companyId, scope: "core_operational_tables", row_limit_per_table: 10000, ...result }, null, 2);
      file = "core-company-data.json"; contentType = "application/json"; action = "export_company_data"; entity = "backup";
      metadata = { successful: result.manifest.successful, skipped: result.manifest.skipped.map(item => item.table), errors: result.manifest.errors.map(item => item.table) };
    } else {
      const documents = input.data.kind === "documents";
      const table = input.data.kind === "module" ? moduleExportTables[input.data.module] : "documents";
      const result = await rows(table, documents ? "id, document_type, file_name, file_url, related_entity_type, related_entity_id, created_at" : "*");
      body = result.length ? recordsToCsv(Object.keys(result[0]), result) : "";
      file = input.data.kind === "module" ? `${input.data.module}.csv` : "document-index.csv"; contentType = "text/csv;charset=utf-8";
      action = documents ? "export_document_index" : "export_module_csv"; entity = table; metadata = { table, rows: result.length };
    }
    const audit = await logAuditEvent(db, { companyId: context.companyId, actorId: context.userId, action, entityType: entity, metadata });
    if (audit.error) return NextResponse.json({ error: "The export audit could not be recorded. Retry before downloading." }, { status: 503 });
    return new Response(body, { headers: { "content-type": contentType, "content-disposition": `attachment; filename="${file}"`, "cache-control": "private, no-store", "x-export-incomplete": String(incomplete) } });
  } catch { return NextResponse.json({ error: "Export failed. Check the data source and connection, then retry." }, { status: 500 }); }
}
