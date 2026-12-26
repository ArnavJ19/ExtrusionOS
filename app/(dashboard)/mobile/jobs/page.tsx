import type { ReactNode } from "react";
import { Bi } from "@/components/modules/floor/bilingual";
import Link from "next/link";
import { ArrowRight, Factory, Gauge } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatWeight } from "@/lib/utils/format";
import { canAccessMobileDestination } from "@/lib/auth/role-experience";
import { redirect } from "next/navigation";
import { MobilePagination } from "@/components/ui/mobile-pagination";
import { FloorLanguageToggle } from "@/components/modules/autopilot-batch9/floor-language";
import { floorPair, floorStatus, floorText } from "@/lib/i18n/floor";
import { getFloorPrefs } from "@/lib/i18n/floor-server";

export default async function MobileJobsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext();
  if (!canAccessMobileDestination(context.role, "jobs")) redirect("/dashboard?denied=1");
  const supabase = await createClient();
  const requestedPage = Number((await searchParams).page ?? 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 100000) : 1;
  const pageSize = 10;
  const prefs = await getFloorPrefs(), lang = prefs.lang, t = floorText(lang), both = floorPair(lang, prefs.bilingual);
  const { data: jobs, error, count } = await supabase
    .from("production_jobs")
    .select("id, job_number, status, planned_date, planned_quantity_kg, actual_quantity_kg, machines(machine_name), dies(die_number), orders(order_number, priority, customers(customer_name, company_name)), aluminium_profiles(profile_code, profile_name), scrap_records(weight_kg)", { count: "exact" })
    .eq("company_id", context.companyId)
    .not("status", "in", "(completed,cancelled)")
    .order("planned_date", { ascending: true, nullsFirst: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (error) return <div className="mx-auto max-w-xl space-y-4"><MobileTitle icon={Factory} title={<Bi start {...both("mj.title")} />} subtitle={t("mj.subtitle")} /><ErrorState description={t("mj.error")} /></div>;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex justify-end"><FloorLanguageToggle lang={lang} bilingual={prefs.bilingual} /></div>
      <MobileTitle icon={Factory} title={<Bi start {...both("mj.title")} />} subtitle={t("mj.subtitle")} />
      {jobs?.length ? jobs.map((job: any) => (
        <Link href={`/production/${job.id}`} key={job.id} className="block rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition active:scale-[0.99]">
          <div className="flex items-start justify-between gap-3"><div><p className="text-xl font-black text-slate-950">{job.job_number}</p><p className="mt-1 text-sm font-medium text-slate-500">{job.orders?.customers?.company_name || job.orders?.customers?.customer_name || job.orders?.order_number || t("mj.customer")} - {job.aluminium_profiles?.profile_code || job.aluminium_profiles?.profile_name || t("ps.profile")}</p></div><span className={`rounded-full px-3 py-1 text-xs font-black capitalize ${statusClass(job.orders?.priority || "normal")}`}>{floorStatus(t, job.orders?.priority || "normal")}</span></div>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center"><Mini label={t("mj.plan")} value={formatWeight(job.planned_quantity_kg)} /><Mini label={t("mj.actual")} value={formatWeight(job.actual_quantity_kg)} /><Mini label={t("mj.scrap")} value={formatWeight(totalScrapWeight(job.scrap_records))} /></div>
          <div className="mt-4 rounded-2xl bg-slate-50 p-3 text-sm font-bold text-slate-700"><Gauge className="mr-2 inline h-4 w-4 text-orange" />{job.machines?.machine_name || t("mj.noMachine")} - {floorStatus(t, job.status || "planned")} - {job.dies?.die_number || t("mj.noDie")}</div>
          <p className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 min-h-14 px-4 py-3 text-base font-black text-white"><Bi {...both("mj.open")} /> <ArrowRight className="h-4 w-4" /></p>
        </Link>
      )) : <EmptyState title={t("mj.emptyTitle")} description={t("mj.emptyHelp")} />}
      <MobilePagination lang={lang} path="/mobile/jobs" page={page} pageSize={pageSize} totalCount={count ?? 0} />
    </div>
  );
}

function MobileTitle({ icon: Icon, title, subtitle }: { icon: typeof Factory; title: ReactNode; subtitle: string }) {
  return <div className="rounded-3xl bg-slate-950 p-5 text-white"><Icon className="h-7 w-7 text-orange" /><h1 className="mt-3 text-2xl font-black">{title}</h1><p className="mt-1 text-sm font-medium text-slate-300">{subtitle}</p></div>;
}

function Mini({ label, value }: { label: string; value: string }) {
  return <div className="rounded-2xl bg-aluminium p-3"><p className="text-[10px] font-black uppercase text-slate-500">{label}</p><p className="mt-1 font-black text-slate-950">{value}</p></div>;
}

function totalScrapWeight(records: Record<string, any>[] | null | undefined) {
  return (records ?? []).reduce((total, record) => total + Number(record.weight_kg ?? 0), 0);
}

function statusClass(status: string) {
  if (["urgent", "high"].includes(status)) return "bg-orange/10 text-orange";
  if (["low"].includes(status)) return "bg-slate-100 text-slate-700";
  return "bg-blue-100 text-blue-800";
}
