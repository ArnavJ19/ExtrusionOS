import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { operationsHealthAction } from "@/lib/actions/operations-health";
import { OPERATIONS_HEALTH_ROLES, rpcLatencySchema } from "@/lib/operations/health";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";

// Phase 16 (§50–51): how long each database call takes, slowest first, from the database's own statement statistics.
// These are server execution times since the statistics were last reset; network time to the browser is not included.
export default async function LatencyPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(OPERATIONS_HEALTH_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const page = Math.max(1, Math.min(1000, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const result = await operationsHealthAction({ command: "rpc_latency", payload: { page } });
  const data = result.success ? rpcLatencySchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (p: number) => `/settings/system-health/latency${p > 1 ? `?page=${p}` : ""}`;
  return <div className="space-y-5">
    <PageHeader title="Database call times" description="Server time for each database call, slowest first. Network time is not included."
      backHref="/settings/system-health" backLabel="System health" density="compact" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Call times could not be read. Refresh and retry.</p>
      : !data.available ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">Statement statistics are not enabled on this database, so call times are not measured.</p> : <>
      <p className="text-sm text-slate-600">Since {data.stats_reset ? new Date(data.stats_reset).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : "the statistics were last reset"}. Calls averaging over {data.slow_ms ?? 1000} ms are marked.</p>
      {data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">No calls recorded yet.</p>
        : <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"><table className="w-full min-w-[640px] text-sm">
          <thead className="bg-slate-50 text-left"><tr><th scope="col" className="p-3">Call</th><th scope="col" className="p-3 text-right">Calls</th>
            <th scope="col" className="p-3 text-right">Average ms</th><th scope="col" className="p-3 text-right">Slowest ms</th><th scope="col" className="p-3 text-right">Spread ms</th></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.rpc} className={`border-t ${r.mean_ms >= (data.slow_ms ?? 1000) ? "bg-amber-50" : ""}`}>
            <td className="p-3 font-mono text-xs">{r.rpc}</td><td className="p-3 text-right tabular-nums">{r.calls.toLocaleString("en-IN")}</td>
            <td className="p-3 text-right tabular-nums font-semibold">{r.mean_ms.toLocaleString("en-IN")}</td><td className="p-3 text-right tabular-nums">{r.max_ms.toLocaleString("en-IN")}</td>
            <td className="p-3 text-right tabular-nums">{r.stddev_ms.toLocaleString("en-IN")}</td></tr>)}</tbody></table></div>}
      {pages > 1 ? <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? <Link href={href(page - 1)} className="underline">Previous</Link> : null}<span>Page {page} of {pages}</span>
        {page < pages ? <Link href={href(page + 1)} className="underline">Next</Link> : null}</nav> : null}
    </>}
  </div>;
}
