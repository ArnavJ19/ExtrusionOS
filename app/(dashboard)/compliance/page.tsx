import { AlertTriangle, CheckCircle2, Clock, FileText, Gauge, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { entityLink } from "@/lib/entities/registry";
import { assuranceAction } from "@/lib/actions/assurance";
import { assuranceDetailSchema } from "@/lib/workflow/assurance";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { DetailRecordPages, detailPageRange } from "@/components/modules/shared/detail-record-pages";


const STATUS_COLORS: Record<string, string> = {
  valid: "bg-green-100 text-green-800",
  due_soon: "bg-amber-100 text-amber-800",
  overdue: "bg-red-100 text-red-800",
  expired: "bg-red-100 text-red-800",
  scheduled: "bg-blue-100 text-blue-800",
  in_progress: "bg-indigo-100 text-indigo-800",
  completed: "bg-green-100 text-green-800",
  non_conformance: "bg-red-100 text-red-800",
  closed: "bg-slate-100 text-slate-700"
};

export default async function CompliancePage({ searchParams }: { searchParams: Promise<{ instrument?: string; calibrationPage?: string }> }) {
  const context = await getSessionContext();
  if (!hasRouteAccess("/compliance", context.role) || context.dealerId) redirect("/dashboard");
  const supabase = await createClient();
  const search = await searchParams;
  const calibrationQuery = (paged = false) => supabase.from("calibration_records")
    .select("id,equipment_name,equipment_id_code,calibration_date,next_due_date,calibrated_by,status", paged ? { count: "exact" } : undefined)
    .eq("company_id", context.companyId).order("next_due_date").order("id");
  if (search.instrument !== undefined) {
    const selected = z.string().guid().safeParse(search.instrument);
    if (!selected.success) notFound();
    const result = await assuranceAction({ command: "detail", view: "instruments", id: selected.data, page: 1 });
    const detail = result.success ? assuranceDetailSchema.safeParse(result.data) : null;
    const instrument = z.object({ code: z.string(), name: z.string() }).safeParse(detail?.data?.row.details);
    if (!instrument.success) return <div className="space-y-5">
      <PageHeader title="Instrument unavailable" backHref="/quality/workflows/instruments" backLabel="Measuring instruments" />
      <p role="alert" className="text-sm text-slate-700">The selected instrument could not be opened. Check the instrument register and try again.</p>
    </div>;
    const { from, to } = detailPageRange(search, "calibrationPage");
    const records = await calibrationQuery(true).eq("equipment_id_code", instrument.data.code).range(from, to);
    if (records.error) throw new Error("Could not load calibration history.");
    return <div className="space-y-5">
      <PageHeader title={`Calibration Records for ${instrument.data.name}`} description={instrument.data.code}
        backHref={entityLink("measuring_instrument", selected.data)!.href} backLabel="Back to instrument"
        actions={<Link href="/compliance" className="inline-flex min-h-11 items-center underline">Compliance overview</Link>} />
      <section id="calibration-records" className="space-y-3 scroll-mt-32">
        <CalibrationRecordList records={records.data ?? []} />
        <DetailRecordPages search={search} field="calibrationPage" path="/compliance" anchor="calibration-records" count={records.count} label="calibrations" />
      </section>
    </div>;
  }
  const [standardsResult, calibrationsResult, auditsResult] = await Promise.all([
    supabase.from("compliance_standards").select("id, standard_code, standard_name, product_category, is_applicable").eq("company_id", context.companyId).order("standard_code").limit(200),
    calibrationQuery().limit(100),
    supabase.from("compliance_audit_records").select("id, audit_name, audit_type, audit_date, auditor_name, status, findings, corrective_actions").eq("company_id", context.companyId).order("audit_date", { ascending: false }).limit(100)
  ]);

  const standards = standardsResult.data ?? [];
  const calibrations = calibrationsResult.data ?? [];
  const audits = auditsResult.data ?? [];
  const calValid = calibrations.filter((item) => item.status === "valid").length;
  const calDueSoon = calibrations.filter((item) => item.status === "due_soon").length;
  const calOverdue = calibrations.filter((item) => item.status === "overdue").length;
  const readiness = readinessScore(standards, calibrations, audits);

  return (
    <div className="space-y-6">
      <PageHeader title="BIS/QCO Compliance Center" description="Review standards, calibration evidence, audit records, and compliance readiness."
        actions={<div className="flex flex-wrap gap-4">
          <Link href="/compliance/renewals" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold">Renewals and certificates</Link>
          <Link href="/quality/workflows/instruments" className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 text-sm font-semibold">Open measuring instruments</Link>
        </div>} />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <Metric label="Audit Readiness" value={`${readiness}%`} icon={Gauge} tone={readiness >= 80 ? "green" : "amber"} />
        <Metric label="Standards" value={String(standards.filter((item) => item.is_applicable).length)} icon={FileText} tone="blue" />
        <Metric label="Cal. Valid" value={String(calValid)} icon={CheckCircle2} tone="green" />
        <Metric label="Cal. Due Soon" value={String(calDueSoon)} icon={Clock} tone="amber" />
        <Metric label="Cal. Overdue" value={String(calOverdue)} icon={AlertTriangle} tone="red" />
      </div>

      <Card>
        <CardContent className="p-0">
          <SectionTitle title="Standards" />
          {standards.length ? <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b bg-slate-50">{["Code", "Standard Name", "Category", "Status"].map((heading) => <th key={heading} className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-slate-500">{heading}</th>)}</tr></thead><tbody>{standards.map((standard) => <tr key={standard.id} className="border-b last:border-0"><td className="px-4 py-3 font-mono font-bold text-slate-900">{standard.standard_code}</td><td className="px-4 py-3 text-slate-700">{standard.standard_name}</td><td className="px-4 py-3"><Badge value={standard.product_category} /></td><td className="px-4 py-3"><Badge value={standard.is_applicable ? "Applicable" : "Not applicable"} className={standard.is_applicable ? "bg-green-100 text-green-800" : "bg-slate-100 text-slate-500"} /></td></tr>)}</tbody></table></div> : <div className="p-4"><EmptyState title="No standards recorded" description="Add compliance standards before using BIS/QCO readiness tracking." /></div>}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <div id="calibration-records"><SectionTitle title="Calibration Records" /></div>
          <CalibrationRecordList records={calibrations} />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <SectionTitle title="Audit Records" />
          {audits.length ? audits.map((audit) => <div key={audit.id} className="rounded-2xl border border-slate-200 bg-white p-4"><div className="flex items-start justify-between gap-3"><div><div className="mb-1 flex items-center gap-2"><Badge value={audit.audit_type} /><Badge value={audit.status} className={STATUS_COLORS[audit.status] ?? STATUS_COLORS.scheduled} /></div><p className="text-sm font-black text-slate-900">{audit.audit_name}</p><p className="mt-0.5 text-xs text-slate-500">Auditor: {audit.auditor_name || "Not captured"} · Date: {formatDate(audit.audit_date)}</p></div><ShieldCheck className={`h-5 w-5 shrink-0 ${["completed", "closed"].includes(audit.status) ? "text-green-500" : audit.status === "non_conformance" ? "text-red-500" : "text-slate-300"}`} /></div>{audit.findings ? <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs font-medium text-slate-700">{audit.findings}</p> : null}</div>) : <EmptyState title="No audit records" description="BIS, ISO, customer, and internal audit records appear here once recorded." />}
        </CardContent>
      </Card>
    </div>
  );
}

type CalibrationRecord = { id: string; equipment_name: string; equipment_id_code: string; calibration_date: string; next_due_date: string;
  calibrated_by: string | null; status: string };

function CalibrationRecordList({ records }: { records: CalibrationRecord[] }) {
  if (!records.length) return <EmptyState title="No calibration records on this page" description="Calibration records appear when the equipment's calibration is recorded." />;
  return <ul className="space-y-2">{records.map(record => <li key={record.id} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
    <div><div className="mb-1 flex flex-wrap items-center gap-2"><span className="font-mono text-xs font-bold text-slate-600">{record.equipment_id_code}</span>
      <Badge value={record.status} className={STATUS_COLORS[record.status] ?? STATUS_COLORS.valid} /></div>
      <p className="font-bold">{record.equipment_name}</p>
      <p className="text-sm text-slate-700">Calibrated {formatDate(record.calibration_date)} · {record.calibrated_by || "Technician unavailable"}</p>
    </div>
    <div><p className="text-xs font-semibold text-slate-600">Next due</p><p className="text-sm font-bold">{formatDate(record.next_due_date)}</p></div>
  </li>)}</ul>;
}

function readinessScore(standards: any[], calibrations: any[], audits: any[]) {
  const parts = [
    standards.length ? standards.filter((item) => item.is_applicable).length / standards.length : 0,
    calibrations.length ? calibrations.filter((item) => item.status === "valid").length / calibrations.length : 0,
    audits.length ? audits.filter((item) => ["completed", "closed"].includes(item.status)).length / audits.length : 0
  ];
  return roundHalfUp((parts.reduce((sum, part) => sum + part, 0) / parts.length) * 100);
}

function SectionTitle({ title }: { title: string }) {
  return <h2 className="px-4 py-3 text-sm font-black uppercase tracking-[0.12em] text-slate-500">{title}</h2>;
}

function Metric({ label, value, icon: Icon, tone }: { label: string; value: string; icon: typeof Gauge; tone: "green" | "amber" | "blue" | "red" }) {
  const tones = { green: "bg-green-50 text-green-600", amber: "bg-amber-50 text-amber-600", blue: "bg-blue-50 text-blue-600", red: "bg-red-50 text-red-600" };
  return <Card><CardContent className="p-4"><div className="mb-1 flex items-center gap-2"><div className={`flex h-7 w-7 items-center justify-center rounded-lg ${tones[tone]}`}><Icon className="h-3.5 w-3.5" /></div><p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p></div><p className="mt-1 text-xl font-black text-slate-900">{value}</p></CardContent></Card>;
}

function Badge({ value, className = "bg-slate-100 text-slate-700" }: { value: string; className?: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-bold capitalize ${className}`}>{String(value ?? "-").replace(/_/g, " ")}</span>;
}
