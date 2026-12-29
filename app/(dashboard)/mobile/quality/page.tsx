import { Bi } from "@/components/modules/floor/bilingual";
import Link from "next/link";
import { ArrowRight, Ruler, ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatWeight } from "@/lib/utils/format";
import { canAccessMobileDestination } from "@/lib/auth/role-experience";
import { redirect } from "next/navigation";
import { canReadPlans } from "@/lib/workflow/inspection-plans";
import { MobilePagination } from "@/components/ui/mobile-pagination";
import { FloorLanguageToggle } from "@/components/modules/autopilot-batch9/floor-language";
import { floorPair, floorStatus, floorText } from "@/lib/i18n/floor";
import { getFloorPrefs } from "@/lib/i18n/floor-server";

export default async function MobileQualityPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext();
  if (!canAccessMobileDestination(context.role, "quality")) redirect("/dashboard?denied=1");
  const supabase = await createClient();
  const requestedPage = Number((await searchParams).page ?? 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 100000) : 1;
  const pageSize = 10;
  const prefs = await getFloorPrefs(), lang = prefs.lang, t = floorText(lang), both = floorPair(lang, prefs.bilingual);
  const { data: checks, error, count } = await supabase
    .from("quality_inspections")
    .select("id, batch_number, quantity_checked_kg, dimensional_variance, hardness_webster, surface_finish_ok, weight_per_meter_actual, status, inspector_name, production_jobs!quality_inspections_production_job_id_fkey(job_number), aluminium_profiles(profile_code, profile_name)", { count: "exact" })
    .eq("company_id", context.companyId)
    .not("status", "eq", "approved")
    .order("created_at", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (error) return <div className="mx-auto max-w-xl space-y-4"><div className="rounded-3xl bg-slate-950 p-6 text-white"><ShieldCheck className="h-8 w-8 text-orange" /><h1 className="mt-3 text-2xl font-black"><Bi start {...both("mq.title")} /></h1><p className="mt-1 text-sm font-medium text-slate-300">{t("mq.subtitle")}</p></div><ErrorState description="Could not load quality inspections. Refresh and try again before assuming the queue is empty." /></div>;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex justify-end"><FloorLanguageToggle lang={lang} bilingual={prefs.bilingual} /></div>
      <div className="rounded-3xl bg-slate-950 p-6 text-white"><ShieldCheck className="h-8 w-8 text-orange" /><h1 className="mt-3 text-2xl font-black"><Bi start {...both("mq.title")} /></h1><p className="mt-1 text-sm font-medium text-slate-300">{t("mq.subtitle")}</p></div>
      {checks?.length ? checks.map((check: any) => (
        <Link href={canReadPlans(context.role) ? `/mobile/quality/${check.id}` : `/quality/${check.id}`} key={check.id} className="block rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition active:scale-[0.99]">
          <div className="flex items-start justify-between gap-3"><div><p className="text-xl font-black text-slate-950">{check.batch_number || check.production_jobs?.job_number || t("mq.inspection")}</p><p className="mt-1 text-sm font-medium text-slate-500">{check.aluminium_profiles?.profile_code || check.aluminium_profiles?.profile_name || t("mq.profile")} - {check.inspector_name || t("mq.noInspector")}</p></div><span className={`rounded-full px-3 py-1 text-xs font-black capitalize ${statusClass(check.status)}`}>{floorStatus(t, check.status || "pending")}</span></div>
          <p className="mt-4 rounded-2xl bg-slate-50 p-3 text-sm font-bold text-slate-700"><Ruler className="mr-2 inline h-4 w-4 text-orange" />{t("mq.checked")} {formatWeight(check.quantity_checked_kg)} - {check.surface_finish_ok === false ? t("mq.surfaceReview") : t("mq.surfaceOk")}</p>
          <p className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 min-h-14 px-4 py-3 text-base font-black text-white"><Bi {...both("mq.open")} /> <ArrowRight className="h-4 w-4" /></p>
        </Link>
      )) : <EmptyState title={t("mq.emptyTitle")} description={t("mq.emptyHelp")} />}
      <MobilePagination lang={lang} path="/mobile/quality" page={page} pageSize={pageSize} totalCount={count ?? 0} />
    </div>
  );
}

function statusClass(status: string) {
  if (["approved", "passed"].includes(status)) return "bg-emerald-100 text-emerald-800";
  if (["rework", "failed", "rejected"].includes(status)) return "bg-orange/10 text-orange";
  return "bg-blue-100 text-blue-800";
}
