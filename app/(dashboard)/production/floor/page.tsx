import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { LiveRefresh } from "@/components/modules/intelligence/live";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { FloorClient } from "@/components/modules/press/floor-client";
import { ShiftPerformance } from "@/components/modules/press/shift-performance";

// Autopilot batch 2: the supervisor's press floor (plan vs actual, downtime, die changes, PM proposals). Data comes from
// the push events recorded at the workstation; nothing here is typed in again.
export default async function PressFloorPage() {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "factory_manager", "production_manager", "production"].includes(context.role)) redirect("/production");
  return <div className="mx-auto max-w-7xl space-y-5">
      {/* FS-36: refresh this screen when its records change. */}
      <div className="flex justify-end"><LiveRefresh name="floor" tables={["production_jobs", "production_push_events", "production_plan_slots", "breakdown_logs"]} /></div>
    <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-black uppercase tracking-[0.16em] text-orange">Production</p>
      <h1 className="text-2xl font-black">Press floor</h1>
      <p className="mt-1 max-w-3xl text-sm text-neutral-600">Live from one tap per billet at each press workstation. Targets come from the published plan; idle time, die changes and maintenance counters come from the same taps.</p></div>
      <div className="flex flex-wrap gap-2 text-sm font-semibold"><Link className="rounded-xl border bg-white px-3 py-2" href="/production/workstation">Workstation</Link>
        <Link className="rounded-xl border bg-white px-3 py-2" href="/production/scrap-standards">Scrap standards</Link>
        <Link className="rounded-xl border bg-white px-3 py-2" href="/production/wall">Wall view</Link>
        <Link className="rounded-xl border bg-white px-3 py-2" href="/production/material-plan">Material plan</Link>
        <Link className="rounded-xl border bg-white px-3 py-2" href="/production/promise">Promise dates</Link>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- A document navigation loads the camera permission header. */}
        <a className="rounded-xl border bg-white px-3 py-2" href="/production/press-planning?tab=oven">Die oven</a></div></div>
    <ShiftPerformance role={context.role} today={getBusinessDateBoundaries().today} />
    <FloorClient role={context.role} today={getBusinessDateBoundaries().today} />
  </div>;
}
