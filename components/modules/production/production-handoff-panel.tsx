import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatWeight } from "@/lib/utils/format";
import { labelize } from "@/types/app";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";

type Scope = { kind: "job" | "order"; id: string };

export async function ProductionHandoffPanel({ scope, search = {} }: { scope: Scope; search?: DetailSearch }) {
  const context = await getSessionContext();
  const inJob = scope.kind === "job";
  if (context.dealerId || !can(context.role, "read", inJob ? "production" : "orders")) return null;
  const showQuality = can(context.role, "read", "quality") && hasRouteAccess("/quality", context.role);
  const showFinishing = can(context.role, "read", "production") && hasRouteAccess("/production/finishing", context.role);
  const showPackaging = can(context.role, "read", "packaging") && hasRouteAccess("/packaging", context.role);
  const showDie = inJob && can(context.role, "read", "dies") && hasRouteAccess("/dies", context.role);
  if (!showQuality && !showFinishing && !showPackaging && !showDie) return null;

  const db = await createClient();
  const key = inJob ? "production_job_id" : "order_id";
  const inspectionPage = detailPageRange(search, "inspectionsPage");
  const inspections = inJob
    ? db.from("quality_inspections").select("id, batch_number, status, inspection_date, quantity_checked_kg", { count: "exact" }).eq("production_job_id", scope.id)
    : db.from("quality_inspections").select("id, batch_number, status, inspection_date, quantity_checked_kg, job:production_jobs!quality_inspections_production_job_id_fkey!inner(order_id, company_id)", { count: "exact" })
      .eq("job.order_id", scope.id).eq("job.company_id", context.companyId);
  const [quality, finishing, packaging, job] = await Promise.all([
    showQuality ? inspections.eq("company_id", context.companyId).order("inspection_date", { ascending: false }).order("id")
      .range(inspectionPage.from, inspectionPage.to) : null,
    showFinishing ? db.from("finishing_jobs").select("id, finishing_type, status, output_weight_kg, received_date")
      .eq("company_id", context.companyId).eq(key, scope.id).order("created_at", { ascending: false }).order("id").limit(10) : null,
    showPackaging ? db.from("packaging_jobs").select("id, packaging_number, status, scheduled_date, profile_weight_kg")
      .eq("company_id", context.companyId).eq(key, scope.id).order("scheduled_date", { ascending: false }).order("id").limit(10) : null,
    showDie ? db.from("production_jobs").select("die_id").eq("company_id", context.companyId).eq("id", scope.id).maybeSingle() : null,
  ]);
  const die = job?.data?.die_id ? await db.from("dies").select("id, die_number").eq("company_id", context.companyId)
    .eq("id", job.data.die_id).maybeSingle() : null;

  return <Card id="production-handoffs" className="scroll-mt-20">
    <CardHeader><div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="section-title">Production handoffs</h2>
      {die?.data ? <Link className="text-sm font-semibold underline" href={`/dies/${die.data.id}#die-run-history`}>Die history for {die.data.die_number}</Link> : null}
    </div></CardHeader>
    <CardContent className="grid gap-4 lg:grid-cols-3">
      {quality ? <HandoffGroup title="Quality inspections" href={inJob ? `/quality/database?${key}=${scope.id}` : undefined}
        error={Boolean(quality.error)} empty={!quality.data?.length} footer={inJob ? null :
          <DetailRecordPages search={search} field="inspectionsPage" path={`/orders/${scope.id}`} anchor="production-handoffs" count={quality.count} label="inspections" />}>
        {quality.data?.map(row => <HandoffRow key={row.id} href={`/quality/${row.id}`} title={row.batch_number || "Inspection"}
          status={row.status} detail={`${formatDate(row.inspection_date)} | ${formatWeight(row.quantity_checked_kg)} checked`} />)}
      </HandoffGroup> : null}
      {finishing ? <HandoffGroup title="Finishing receipts" href={`/production/finishing/database?${key}=${scope.id}`}
        error={Boolean(finishing.error)} empty={!finishing.data?.length}>
        {finishing.data?.map(row => <HandoffRow key={row.id} href={`/production/finishing/${row.id}`} title={labelize(row.finishing_type)}
          status={row.status} detail={`${formatDate(row.received_date)} | ${formatWeight(row.output_weight_kg)} received`} />)}
      </HandoffGroup> : null}
      {packaging ? <HandoffGroup title="Packaging jobs" href={`/packaging/database?${key}=${scope.id}`}
        error={Boolean(packaging.error)} empty={!packaging.data?.length}>
        {packaging.data?.map(row => <HandoffRow key={row.id} href={`/packaging/${row.id}`} title={row.packaging_number}
          status={row.status} detail={`${formatDate(row.scheduled_date)} | ${formatWeight(row.profile_weight_kg)}`} />)}
      </HandoffGroup> : null}
    </CardContent>
  </Card>;
}

function HandoffGroup({ title, href, error, empty, children, footer }: {
  title: string; href?: string; error: boolean; empty: boolean; children: ReactNode; footer?: ReactNode;
}) {
  return <section className="min-w-0 space-y-2 rounded-xl border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{title}</h3>
      {href ? <Link className="text-xs font-semibold underline" href={href} aria-label={`Open ${title.toLowerCase()} database`}>Open database</Link> : null}
    </div>
    {error ? <p role="alert" className="text-sm">These records could not be loaded.</p>
      : empty ? <p className="text-sm text-slate-600">No linked records on this page.</p>
      : <ul className="divide-y text-sm">{children}</ul>}
    {footer}
  </section>;
}

function HandoffRow({ href, title, status, detail }: { href: string; title: string; status: string; detail: string }) {
  return <li className="space-y-1 py-2">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <Link className="break-words font-semibold underline" href={href}>{title}</Link>
      <Badge value={status} />
    </div>
    <p className="text-xs text-slate-600">{detail}</p>
  </li>;
}
