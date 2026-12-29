import { Bi } from "@/components/modules/floor/bilingual";
import Link from "next/link";
import { ArrowRight, Truck } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatWeight } from "@/lib/utils/format";
import { canAccessMobileDestination } from "@/lib/auth/role-experience";
import { redirect } from "next/navigation";
import { MobilePagination } from "@/components/ui/mobile-pagination";
import { canRecordMobileBundle } from "@/lib/workflow/mobile-bundle-task";
import { canLoadDispatch } from "@/lib/dispatches/loading-gate";
import { FloorLanguageToggle } from "@/components/modules/autopilot-batch9/floor-language";
import { floorPair, floorStatus, floorText } from "@/lib/i18n/floor";
import { getFloorPrefs } from "@/lib/i18n/floor-server";

export default async function MobileDispatchPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext();
  if (!canAccessMobileDestination(context.role, "dispatch")) redirect("/dashboard?denied=1");
  const supabase = await createClient();
  const requestedPage = Number((await searchParams).page ?? 1);
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 100000) : 1;
  const pageSize = 10;
  const prefs = await getFloorPrefs(), lang = prefs.lang, t = floorText(lang), both = floorPair(lang, prefs.bilingual);
  const { data: dispatches, error, count } = await supabase
    .from("dispatches")
    .select("id, dispatch_number, vehicle_number, transporter_name, number_of_bundles, total_weight_kg, delivery_status, orders(order_number, customers(customer_name, company_name))", { count: "exact" })
    .eq("company_id", context.companyId)
    .not("delivery_status", "in", "(delivered,returned)")
    .order("dispatch_date", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex justify-end"><FloorLanguageToggle lang={lang} bilingual={prefs.bilingual} /></div>
      {canRecordMobileBundle(context.role,context.dealerId)?<Link href="/mobile/dispatch/bundles" className="flex min-h-16 items-center justify-center rounded-2xl bg-orange p-4 text-center text-lg font-bold text-white"><Bi {...both("md.measure")} /></Link>:null}
      <div className="rounded-3xl bg-slate-950 p-6 text-white"><Truck className="h-8 w-8 text-orange" /><h1 className="mt-3 text-2xl font-black"><Bi start {...both("md.title")} /></h1><p className="mt-1 text-sm font-medium text-slate-300">{t("md.subtitle")}</p></div>
      {error ? <ErrorState description={t("md.error")} /> : dispatches?.length ? dispatches.map((load: any) => (
        <Link href={`/dispatches/${load.id}${load.delivery_status === "pending" && canLoadDispatch(context.role, context.dealerId) ? "/load" : ""}`} key={load.id} className="block rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition active:scale-[0.99]">
          <div className="flex items-start justify-between gap-3"><div><p className="text-xl font-black text-slate-950">{load.dispatch_number}</p><p className="mt-1 text-sm font-medium text-slate-500">{load.orders?.customers?.company_name || load.orders?.customers?.customer_name || load.orders?.order_number || t("md.customer")} - {load.vehicle_number || load.transporter_name || t("md.noVehicle")}</p></div><span className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-black capitalize ${statusClass(load.delivery_status)}`}>{floorStatus(t, load.delivery_status)}</span></div>
          <div className="mt-4 grid grid-cols-2 gap-3"><Metric label={t("md.bundles")} value={String(load.number_of_bundles ?? 0)} /><Metric label={t("md.weight")} value={formatWeight(load.total_weight_kg)} /></div>
          <p className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 min-h-14 px-4 py-3 text-base font-black text-white"><Bi {...both("md.open")} /> <ArrowRight className="h-4 w-4" /></p>
        </Link>
      )) : <EmptyState title={t("md.emptyTitle")} description={t("md.emptyHelp")} />}
      <MobilePagination lang={lang} path="/mobile/dispatch" page={page} pageSize={pageSize} totalCount={count ?? 0} />
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-2xl bg-aluminium p-4"><p className="text-xs font-black text-slate-500">{label}</p><p className="mt-1 text-xl font-black tabular-nums text-slate-950 [overflow-wrap:anywhere]">{value}</p></div>;
}

function statusClass(status: string) {
  if (["delivered", "ready"].includes(status)) return "bg-emerald-100 text-emerald-800";
  if (["loading", "in_transit", "delayed"].includes(status)) return "bg-orange/10 text-orange";
  return "bg-blue-100 text-blue-800";
}
