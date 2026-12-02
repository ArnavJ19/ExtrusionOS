import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CycleCountScheduleForm } from "@/components/modules/inventory/cycle-count-schedule-form";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { formatDate } from "@/lib/utils/format";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { cycleProgrammeRoles, cycleProgrammeSchema } from "@/lib/workflow/cycle-count-programme";

const results = {
  staff_unavailable: "Assign the schedule to an active stock supervisor.",
  empty_location: "The rack currently has no countable bundles.",
  split_location: "This rack exceeds 200 bundles. Use smaller stock locations.",
  opened: "A blind count was opened.",
};

export default async function CycleCountsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !cycleProgrammeRoles.includes(context.role)) redirect("/tasks/assurance/database?view=counts");
  const page = Math.max(1, Math.min(Number.parseInt((await searchParams).page ?? "", 10) || 1, 100000));
  const response = await (await createClient()).rpc("get_cycle_count_programme", { p_page: page });
  const parsed = cycleProgrammeSchema.safeParse(response.data);
  const data = !response.error && parsed.success ? parsed.data : null;
  return <div className="space-y-5">
    <PageHeader title="Cycle Count Programme" description="Schedule blind counts for finished-stock racks. Unresolved signed counts and ledger discrepancies can bring a rack forward."
      actions={<Link href="/tasks/assurance/database?view=counts" className="font-semibold underline">Open count queue</Link>} />
    <section className="space-y-3 rounded-2xl border bg-white p-4">
      <h2 className="font-bold">Schedule a rack</h2>
      <CycleCountScheduleForm date={getBusinessDateBoundaries().today} />
    </section>
    {data ? <>
      <section className="space-y-3 rounded-2xl border bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-bold">Rack schedules</h2>
          <CycleCountScheduleForm date="" run /></div>
        {data.schedules.length ? <ul className="divide-y">{data.schedules.map(schedule => <li key={schedule.id} className="space-y-2 py-3 text-sm">
          <p className="break-words font-semibold">{schedule.location} · {schedule.enabled ? "Active" : "Paused"}</p>
          <p>Every {schedule.interval_days} days · Next date {formatDate(schedule.next_due)}</p>
          {schedule.last_result ? <p>{results[schedule.last_result]}</p> : null}
          {schedule.count_id ? <Link className="font-semibold underline" href={"/tasks/assurance/counts/" + schedule.count_id}>
            {schedule.count_status === "open" ? "Open count" : "Last count"}{schedule.schedule_reason === "data_health" ? " from Data Health" : ""}
          </Link> : null}
          <details><summary className="cursor-pointer font-semibold">Change schedule</summary><div className="mt-3">
            <CycleCountScheduleForm key={schedule.next_due + schedule.interval_days + schedule.enabled} date={schedule.next_due}
              location={schedule.location} interval={schedule.interval_days} enabled={schedule.enabled} />
          </div></details>
        </li>)}</ul> : <p className="text-sm">No rack schedules on this page.</p>}
        <nav className="flex gap-4 text-sm" aria-label="Cycle count schedule pages">
          {page > 1 ? <Link href={"?page=" + (page - 1)}>Previous</Link> : null}<span>Page {page}</span>
          {page * 10 < data.total ? <Link href={"?page=" + (page + 1)}>Next</Link> : null}
        </nav>
      </section>
      <section className="space-y-2 rounded-2xl border bg-white p-4">
        <h2 className="font-bold">Monthly first-count accuracy</h2>
        <p className="text-sm text-slate-600">Matches on the first weighed observation across closed scheduled counts.</p>
        {data.accuracy.length ? <ul className="divide-y text-sm">{data.accuracy.map(point => <li className="flex flex-wrap justify-between gap-2 py-2" key={point.month}>
          <span>{point.month.slice(0, 7)}</span><span>{point.matched} of {point.observed} matched · {formatFixedDecimal(100 * point.matched / point.observed, 1)}%</span>
        </li>)}</ul> : <p className="text-sm">Accuracy will appear once a scheduled count is closed.</p>}
      </section>
    </> : <p role="alert">The cycle-count programme could not be loaded.</p>}
  </div>;
}
