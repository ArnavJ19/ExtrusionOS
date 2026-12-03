import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { can } from "@/lib/auth/permissions";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { getErrorMessage } from "@/lib/utils/errors";

const pageSize = 10;
const cursorSchema = z.object({ before: z.string().datetime({ offset: true }), entry: z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i) });

export default async function AuditLogsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "audit_logs")) redirect("/dashboard");
  const params = await searchParams;
  const cursor = cursorSchema.safeParse(params);
  const supabase = await createClient();
  let query = supabase.from("audit_logs_enterprise")
    .select("id, timestamp, actor_name, actor_dealer_id, actor_role, action_type, module_name, entity_reference_number, entity_id, entity_type, change_summary, status")
    .eq("company_id", context.companyId).order("timestamp", { ascending: false }).order("id", { ascending: false }).limit(pageSize + 1);
  if (cursor.success) {
    const { before, entry } = cursor.data;
    query = query.lte("timestamp", before).or(`timestamp.lt.${before},and(timestamp.eq.${before},id.lt.${entry})`);
  }
  if (params.module) query = query.eq("module_name", params.module);
  if (params.action) query = query.eq("action_type", params.action);
  if (params.status) query = query.eq("status", params.status);
  if (params.q) query = query.or(`entity_reference_number.ilike.%${params.q}%,change_summary.ilike.%${params.q}%,actor_name.ilike.%${params.q}%`);
  const result = await query;
  const rows = (result.data ?? []).slice(0, pageSize);
  const last = result.data && result.data.length > pageSize ? rows.at(-1) : null;
  const filters = new URLSearchParams();
  for (const name of ["module", "action", "status", "q"]) {
    if (typeof params[name] === "string") filters.set(name, params[name]);
  }
  const firstPage = `/audit-logs${filters.size ? `?${filters}` : ""}`;
  if (last) {
    filters.set("before", last.timestamp);
    filters.set("entry", last.id);
  }

  return (
    <div>
      <PageHeader title="Audit Logs" description="Append-only activity trail for access, quotes, orders, dealer inventory, shipment receipt, recounts, and sensitive changes." actions={<a className="rounded-2xl border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold shadow-sm" href="/api/reports/audit-logs/export">Export CSV</a>} />
      <QueryErrorNotice messages={result.error ? [getErrorMessage(result.error)] : []} />
      <Card>
        <CardContent>
          <div className="overflow-x-auto"><table className="industrial-table min-w-[1040px]"><thead><tr>{["Time", "User", "Role", "Action", "Module", "Entity", "Summary", "Status"].map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>{rows.map((log) => <tr key={log.id} data-audit-entry={log.id}><td>{formatDate(log.timestamp)}</td><td><div className="flex flex-col"><span>{log.actor_name ?? "System"}</span>{log.actor_dealer_id ? <span className="text-xs text-neutral-500">Dealer User</span> : null}</div></td><td>{log.actor_role ?? "-"}</td><td><Badge value={log.action_type} /></td><td>{log.module_name}</td><td>{log.entity_reference_number ?? log.entity_id ?? log.entity_type}</td><td className="max-w-md"><div className="truncate">{log.change_summary ?? "-"}</div></td><td><Badge value={log.status} /></td></tr>)}{!rows.length ? <tr><td colSpan={8} className="px-4 py-12 text-center font-semibold text-neutral-500">No audit logs found.</td></tr> : null}</tbody></table></div>
          {cursor.success || last ? <nav aria-label="Audit log pages" className="mt-4 flex justify-end gap-4 text-sm font-semibold">
            {cursor.success ? <Link className="underline" href={firstPage}>Newest entries</Link> : null}
            {last ? <Link className="underline" href={`/audit-logs?${filters}`}>Older entries</Link> : null}
          </nav> : null}
        </CardContent>
      </Card>
    </div>
  );
}
