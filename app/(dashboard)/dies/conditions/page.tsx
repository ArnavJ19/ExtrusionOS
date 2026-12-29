import Link from "next/link";
import { redirect } from "next/navigation";
import { ShowMore } from "@/components/ui/show-more";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { dieEngineeringAction } from "@/lib/actions/die-engineering";
import { DIE_PASSPORT_READERS, risksSchema } from "@/lib/dies/engineering";

/** The same reason can come from several failures of one die; show it once with its count. */
function countReasons(blocking: { reason: string }[]) {
  const counts = new Map<string, number>();
  for (const { reason } of blocking) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts];
}

export default async function DieConditionsPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(DIE_PASSPORT_READERS as readonly string[]).includes(context.role)) redirect("/dies");
  const result = await dieEngineeringAction({ command: "risks" });
  const data = result.success ? risksSchema.safeParse(result.data).data : undefined;
  const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
  return <div className="space-y-5">
    <PageHeader title="Die fitness: jobs and quotes at risk" description="Planned jobs in the next 30 days and open quotations whose die has a blocking reason: status, open failure, critical work order or a press or alloy it is not approved for."
      backHref="/dies" backLabel="Dies" />
    {!result.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p>
      : !data ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">The risks could not be read. Refresh and retry.</p> : <>
      <section className={`${box} space-y-2`}><h2 className="font-bold">Planned jobs</h2>
        {data.jobs.length ? <ul><ShowMore as="li" noun="jobs" initial={8}>{data.jobs.map((j) => <li key={j.job_id} className="border-t py-2 first:border-t-0">
          <p className="font-semibold"><Link className="underline" href={`/production/${j.job_id}`}>{j.job_number ?? j.job_id.slice(0, 8)}</Link> · {j.planned_date ?? "undated"}{j.machine ? ` · ${j.machine}` : ""}
            {" "}· die <Link className="underline" href={`/dies/${j.die_id}/passport`}>{j.die_number}</Link></p>
          <ul className="list-disc pl-5 text-sm text-rose-900">{countReasons(j.blocking).map(([reason, times]) => <li key={reason}>{reason}{times > 1 ? ` (${times} times)` : ""}</li>)}</ul></li>)}</ShowMore></ul>
          : <p className="text-sm text-slate-500">No planned job in the next 30 days depends on an unfit die.</p>}</section>
      <section className={`${box} space-y-2`}><h2 className="font-bold">Open quotations</h2>
        {data.quotes.length ? <ul><ShowMore as="li" noun="quotations" initial={8}>{data.quotes.map((q) => <li key={`${q.quote_id}:${q.die_id}`} className="border-t py-2 first:border-t-0">
          <p className="font-semibold"><Link className="underline" href={`/quotes/${q.quote_id}`}>{q.quote_number ?? q.quote_id.slice(0, 8)}</Link> · {q.status.replace(/_/g, " ")}
            {" "}· die <Link className="underline" href={`/dies/${q.die_id}/passport`}>{q.die_number}</Link></p>
          <ul className="list-disc pl-5 text-sm text-rose-900">{countReasons(q.blocking).map(([reason, times]) => <li key={reason}>{reason}{times > 1 ? ` (${times} times)` : ""}</li>)}</ul></li>)}</ShowMore></ul>
          : <p className="text-sm text-slate-500">No open quotation is priced on an unfit die.</p>}</section>
      <p className="text-xs text-slate-500">{data.policy}</p>
    </>}
  </div>;
}
