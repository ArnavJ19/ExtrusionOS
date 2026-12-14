import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CapacityForecast, FrozenHorizonForm, FrozenSlots, RescheduleRequests } from "@/components/modules/production/schedule-control";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { apsAction } from "@/lib/actions/aps";
import { forecastSchema, requestsSchema } from "@/lib/workflow/aps";

export default async function ScheduleControlPage() {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "production")) redirect("/production");
  const [fr, rr] = await Promise.all([apsAction({ command: "forecast.load", weeks: 6 }), apsAction({ command: "requests.list" })]);
  const forecast = fr.success ? forecastSchema.safeParse(fr.data).data : undefined;
  const requests = rr.success ? requestsSchema.safeParse(rr.data).data : undefined;
  return (
    <div className="space-y-5">
      <PageHeader title="Schedule control" description="Capacity and bottlenecks by resource and week, the frozen schedule and manager-approved rescheduling."
        actions={<div className="flex gap-3 text-sm font-bold"><Link className="underline" href="/production/schedule">Schedule</Link><Link className="underline" href="/production/capacity">Capacity</Link></div>} />
      {!forecast ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{fr.success ? "Schedule control could not be read." : fr.error}</p> : <>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Frozen schedule</h2><FrozenHorizonForm forecast={forecast} /><FrozenSlots forecast={forecast} /></section>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Reschedule requests</h2>
          {requests ? <RescheduleRequests rows={requests.rows} userId={requests.user_id} canDecide={requests.can_decide} /> : <p role="alert" className="text-sm">Requests could not be loaded.</p>}</section>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Capacity forecast and bottlenecks</h2>
          <p className="text-sm text-slate-600">Capacity comes from recorded shift capacity, the factory calendar and planned maintenance. Load is the kg on scheduled slots plus jobs planned for the week without a slot. The resource with the highest load each week is marked as the bottleneck.</p>
          <CapacityForecast forecast={forecast} /></section>
      </>}
    </div>
  );
}
