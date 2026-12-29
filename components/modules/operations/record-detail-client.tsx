"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading";
import { createClient } from "@/lib/supabase/browser";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { entityLink } from "@/lib/entities/registry";
import { getOperationalRisks } from "@/lib/calculations/operations";
import { canEditManualExpense } from "@/lib/financials/expenses";
import { canReadAssurance } from "@/lib/workflow/assurance";
import type { SessionContext } from "@/types/app";
import { displayValue, getPath, titleValue } from "./value";
import { getModuleConfig, type ModuleKey } from "./module-config";
import { moduleReadProjection } from "./read-projections";
import { LocationGuidance } from "./operator-tools";
import { RecordNextAction } from "@/components/modules/shared/record-next-action";
import { RecordContextLinks } from "@/components/modules/shared/record-context-links";
import type { NextActionRecord } from "@/lib/workflow/record-next-action";
import { RecordDiscussion } from "./collaboration-tools";
import { canUseCollaboration, type DiscussionType } from "@/lib/operations/collaboration-workflows";
import { getWorkspaceStorage, isSafeWorkspaceHref, readWorkspacePreferences, upsertWorkspaceLink, workspacePreferenceKey, writeWorkspacePreferences } from "@/lib/preferences/workspace-preferences";
import { PageHeader } from "@/components/layout/page-header";
import { RecordIdentityStrip } from "@/components/forms/record-identity-strip";
import { classifyReadFailure, readStateMessage } from "@/lib/ui/read-state";
import { historyTables, RecordHistory } from "@/components/modules/shared/record-history";

const nextActionKinds: Partial<Record<ModuleKey, NextActionRecord["kind"]>> = {
  production: "production", dispatches: "dispatch", invoices: "invoice", quality: "quality", packaging: "packaging",
  vendors: "vendor", inventory: "inventory_item", machines: "machine",
};

/** heading={false}: the page already names the record at its top, so only the saved-record strip is shown here. */
type RecordDetailProps = { moduleKey: ModuleKey; context: SessionContext; recordId: string; canEdit: boolean; heading?: boolean; headerLinks?: ReactNode };

export function RecordDetailClient({ moduleKey, context, recordId, canEdit, heading = true, headerLinks }: RecordDetailProps) {
  return <RecordDetailWorkspace key={`${context.companyId}:${context.userId}:${context.role}:${moduleKey}:${recordId}`} moduleKey={moduleKey} context={context} recordId={recordId} canEdit={canEdit} heading={heading} headerLinks={headerLinks} />;
}

function RecordDetailWorkspace({ moduleKey, context, recordId, canEdit, heading = true, headerLinks }: RecordDetailProps) {
  const config = getModuleConfig(moduleKey);
  const discussionType = ({ orders: "order", production: "production_job", dispatches: "dispatch", quality: "quality_inspection" } as Partial<Record<ModuleKey, DiscussionType>>)[moduleKey];
  const searchParams = useSearchParams();
  const preferenceKey = workspacePreferenceKey(context);
  const supabase = useMemo(() => createClient(), []);
  const [row, setRow] = useState<Record<string, any> | null>(null);
  const [relatedCounts, setRelatedCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [relatedErrors, setRelatedErrors] = useState<string[]>([]);

  async function loadRecord() {
    setLoading(true);
    setError(null);
    setMissing(false);
    try {
    const { data, error: queryError } = await supabase.from((config.readTable ?? config.table) as any)
      .select(moduleReadProjection(config, true)).eq("id", recordId).eq("company_id", context.companyId).single();
    if (queryError) throw queryError;
    setRow(data);
    if (config.relatedRecords?.length) {
      const related = await Promise.all(config.relatedRecords.map(async (item) => {
        try {
        const { count, error } = await supabase.from(item.table as any).select("id", { count: "exact", head: true }).eq("company_id", context.companyId).eq(item.field, recordId);
        return { label: item.label, count: error ? null : count, failed: Boolean(error) };
        } catch { return { label: item.label, count: null, failed: true }; }
      }));
      setRelatedCounts(Object.fromEntries(related.filter((item) => item.count !== null).map((item) => [item.label, item.count!])));
      setRelatedErrors(related.filter((item) => item.failed || item.count === null).map((item) => item.label));
    } else {
      setRelatedCounts({});
      setRelatedErrors([]);
    }
    } catch (err) { setRow(null); setMissing((err as { code?: string } | null)?.code === "PGRST116"); setError(readStateMessage(classifyReadFailure(err)).description); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    void loadRecord();
  }, [moduleKey, recordId]);

  useEffect(() => {
    if (!row) return;
    const label = String(titleValue(row, config.card.titlePath) || recordId).slice(0, 100);
    const href = `${config.basePath}/${encodeURIComponent(recordId)}`;
    try {
      const storage = getWorkspaceStorage();
      const preferences = readWorkspacePreferences(storage, preferenceKey);
      writeWorkspacePreferences(storage, preferenceKey, {
        ...preferences,
        recent: upsertWorkspaceLink(preferences.recent, { href, label, moduleKey, recordId, updatedAt: Date.now() }, 20)
      });
    } catch { /* Browser storage can be disabled. */ }
  }, [row, config.basePath, config.card.titlePath, moduleKey, preferenceKey, recordId]);

  const requestedReturnTo = searchParams.get("returnTo");
  const returnTo = (() => {
    if (!isSafeWorkspaceHref(requestedReturnTo)) return config.basePath;
    try {
      const parsed = new URL(requestedReturnTo, "https://extrusionos.invalid");
      return parsed.pathname === `${config.basePath}/database` ? requestedReturnTo : config.basePath;
    } catch {
      return config.basePath;
    }
  })();

  if (loading) return <LoadingState title={`Loading ${config.title.toLowerCase()} record`} description="Fetching the selected record." />;
  if (missing) return <ErrorState title="Record not found" description="It may have been removed, or your role may not include it. Go back to the list to find another record." onRetry={() => void loadRecord()} />;
  if (error || !row) return <ErrorState description={error ?? "Record not found."} onRetry={() => void loadRecord()} />;
  const risks = getOperationalRisks(moduleKey, row);
  const identityQuantity = config.card.meta.find((item) => item.type === "weight" || item.type === "number");
  const sourceLink = moduleKey === "expenses"
    ? (() => {
      const sourceId = row.source_record_id ? String(row.source_record_id) : "";
      if (!sourceId) return null;
      const sourceTable = String(row.source_table || "");
      if (sourceTable === "foundry_external_aluminium_sources") return `/foundry/external-sources/${sourceId}`;
      if (sourceTable === "foundry_aluminium_scrap") return `/foundry/scrap/${sourceId}`;
      if (sourceTable === "outsourced_billet_batches") return `/foundry/outsourced-billets/${sourceId}`;
      if (sourceTable === "packaging_material_purchases") return `/packaging/purchases/${sourceId}`;
      if (sourceTable === "energy_readings") return `/energy`;
      if (sourceTable === "breakdown_logs" && !context.dealerId && hasRouteAccess("/maintenance", context.role)) {
        return entityLink("breakdown_log", sourceId)?.href ?? null;
      }
      return null;
    })()
    : null;

  const purchaseReceipt = moduleKey === "outsourced_billets" ? row.purchase_receipt_line_id : null;
  const editable = canEdit && config.fields && !purchaseReceipt && !(moduleKey === "expenses" && !canEditManualExpense(row as any)) && moduleKey !== "expense_payments";
  const nextActionKind = moduleKey === "quality" && row.profile_stock_batch_id ? undefined : nextActionKinds[moduleKey];
  const subtitle = config.card.subtitlePath ? String(getPath(row, config.card.subtitlePath) ?? "") : "";
  return (
    <div className="space-y-6">
      {heading ? <div role="region" aria-label="Current record"><PageHeader title={titleValue(row, config.card.titlePath)} description={[subtitle, config.detailIntro ?? "Review this record and its connected work."].filter(Boolean).join(" · ")} backHref={returnTo} backLabel={`Back to ${config.title}`} status={config.card.badgePath ? <Badge value={String(getPath(row, config.card.badgePath) || "unknown")} /> : undefined} actions={editable ? <Link href={`${config.basePath}/${recordId}/edit`} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-neutral-800"><Pencil className="h-4 w-4" /> Edit</Link> : undefined} /></div> : <RecordIdentityStrip kind={config.title} number={titleValue(row, config.card.titlePath)} context={config.card.subtitlePath ? String(getPath(row, config.card.subtitlePath) ?? "") : undefined} status={config.card.badgePath ? String(getPath(row, config.card.badgePath) ?? "") : undefined} quantity={identityQuantity ? <span>{identityQuantity.label}: {displayValue(row, identityQuantity.path, identityQuantity.type)}</span> : undefined} />}
      {headerLinks ? <div className="flex flex-wrap items-center gap-2">{headerLinks}</div> : null}
      {nextActionKind ? <RecordNextAction context={context} record={{ kind: nextActionKind, id: recordId,
        status: String(row.status ?? row.delivery_status ?? ""), updatedAt: row.updated_at ?? null }} /> : null}
      {moduleKey === "machines" && !context.dealerId && hasRouteAccess("/maintenance", context.role) && hasRouteAccess("/energy", context.role) ?
        <RecordContextLinks role={context.role} links={[{ href: `/machines/${recordId}/energy`, label: "Energy readings" }]} /> : null}
      {!context.dealerId && historyTables.has(config.table) ? <RecordHistory type={config.table} id={recordId} /> : null}

      {purchaseReceipt ? <div className="flex flex-wrap items-center gap-x-4 text-sm">
        <span>Receipt lot label {String(row.receipt_lot_label)}</span>
        <span>Supplier heat {String(row.supplier_heat_number)}</span>
        {canReadAssurance(context.role, "incoming") ? <Link href={`/tasks/assurance/incoming/${String(purchaseReceipt)}`} className="inline-flex min-h-11 items-center font-semibold underline">View purchase receipt release</Link> : null}
      </div> : null}

      {moduleKey === "invoices" ? <a className="inline-flex rounded-xl border border-neutral-200 px-4 py-2 text-sm font-semibold" href={`/api/pdf/invoice/${recordId}`} target="_blank" rel="noreferrer">Open Invoice PDF</a> : null}
      {moduleKey === "inventory" ? <div id="stock-locations" className="scroll-mt-28">
        <LocationGuidance key={`${context.companyId}:${context.userId}:${context.role}:${recordId}`} context={context} entityType="inventory_item" entityId={recordId} />
      </div> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {config.card.meta.slice(0, 4).map((item) => <div key={item.label} className="metric-card"><p className="relative z-[1] text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">{item.label}</p><p className="relative z-[1] mt-3 text-xl font-bold text-neutral-950">{displayValue(row, item.path, item.type)}</p></div>)}
      </div>

      {risks.length ? (
        <Card className="border-violet-200 bg-violet-50/60">
          <CardHeader><h2 className="section-title">Attention Required</h2></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {risks.map((risk) => (
              <div key={risk.label} className="rounded-2xl border border-neutral-100 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between gap-3"><p className="font-bold text-neutral-950">{risk.label}</p><Badge value={risk.severity} /></div>
                <p className="mt-2 text-sm font-medium leading-6 text-neutral-600">{risk.detail}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {(config.detailSections?.length ? config.detailSections : [{ title: "Details", fields: config.columns.map((column) => ({ label: column.header, path: column.path, type: column.type })) }]).map((section) => (
        <Card key={section.title}>
          <CardHeader><h2 className="section-title">{section.title}</h2></CardHeader>
          <CardContent className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            {section.fields.map((field) => <div key={`${section.title}-${field.label}`}><p className="text-xs font-semibold uppercase tracking-[0.12em] text-neutral-500">{field.label}</p><div className="mt-1 text-sm font-semibold text-neutral-950">{displayValue(row, field.path, field.type)}</div></div>)}
          </CardContent>
        </Card>
      ))}

      {sourceLink ? (
        <Card>
          <CardHeader><h2 className="section-title">Source Record</h2></CardHeader>
          <CardContent>
            <Link href={sourceLink} className="inline-flex items-center justify-center rounded-2xl bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-neutral-800">
              Open Source Transaction
            </Link>
          </CardContent>
        </Card>
      ) : null}

      {discussionType && !context.dealerId && canUseCollaboration(context.role, "discussions.list", discussionType) ? <RecordDiscussion key={`${context.companyId}:${context.userId}:${context.role}:${moduleKey}:${recordId}`} context={context} entityType={discussionType} entityId={recordId} /> : null}
      {config.relatedRecords?.length ? (
        <Card>
          <CardHeader><h2 className="section-title">Connected Records</h2></CardHeader>
          {relatedErrors.length ? <div role="status" className="mx-5 mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">Some connected counts could not be loaded. The record above is available. <button type="button" className="min-h-10 rounded-lg px-2 font-semibold underline" onClick={() => void loadRecord()}>Retry connected reads</button></div> : null}
          <CardContent className="grid gap-3 md:grid-cols-3">
            {config.relatedRecords.map((item) => (
                <Link key={item.label} href={`${item.href}?${item.field}=${recordId}`} className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50">
                <div className="flex items-center justify-between gap-3"><p className="font-bold text-neutral-950">{item.label}</p><span className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-bold text-neutral-700">{relatedCounts[item.label] ?? "Unavailable"}</span></div>
                <p className="mt-2 text-xs font-semibold leading-5 text-neutral-500">{item.hint}</p>
              </Link>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
