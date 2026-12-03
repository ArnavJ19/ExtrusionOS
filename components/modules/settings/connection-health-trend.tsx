import Link from "next/link";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { entityLink } from "@/lib/entities/registry";
import { formatDate } from "@/lib/utils/format";

const snapshot = z.object({ as_of_date: z.string(), total: z.number().int().nonnegative(), groups: z.array(z.object({
  issue: z.string(), count: z.number().int().nonnegative(), sample: z.array(z.object({ entity_type: z.string(), entity_id: z.string().uuid() }))
})) });
const trend = z.array(z.object({ id: z.string().uuid(), started_at: z.string(), status: z.enum(["succeeded", "failed", "running"]),
  trigger_source: z.enum(["cron", "manual"]), snapshot: snapshot.nullable() }));

export async function ConnectionHealthTrend() {
  const result = await (await createClient()).rpc("get_connection_health_trend");
  const parsed = trend.safeParse(result.data);
  const records = !result.error && parsed.success ? parsed.data : null;
  const latest = records?.find(row => row.snapshot)?.snapshot;
  return <section aria-label="Nightly connection health" className="space-y-3 rounded-2xl border bg-white p-4 text-sm">
    <h2 className="text-base font-bold">Nightly Connection Health</h2>
    {!records ? <p role="alert" className="text-amber-900">Connection health could not be loaded.</p> : records.length ? <>
      {records[0].status === "failed" ? <p role="status" className="text-amber-900">The most recent run failed. Results below are from the last successful run.</p> : null}
      {latest ? <>
        <p><strong>{latest.total}</strong> findings on {formatDate(latest.as_of_date)}.</p>
        <div className="divide-y">{latest.groups.map(group => <details key={group.issue} className="py-2">
          <summary className="cursor-pointer font-semibold capitalize">{group.issue.replaceAll("_", " ")} ({group.count})</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{group.sample.map(row => {
            const link = entityLink(row.entity_type, row.entity_id);
            const stage = /^(extrusion|finishing|dispatch)_weight_/.exec(group.issue)?.[1];
            const href = group.issue.startsWith("dispatch_gate_") ? `/dispatches/${row.entity_id}/load`
              : stage ? `/production/metal-balance?stage=${stage}&id=${row.entity_id}`
              : row.entity_type === "billet_history" ? `/inventory/billet-reconciliation?q=${row.entity_id}` : link?.href;
            return <li key={`${row.entity_type}:${row.entity_id}`} className="break-all">
              {href ? <Link className="underline" href={href}>{link?.label ?? "Review record"} {row.entity_id.slice(0, 8)}</Link> : `${row.entity_type} ${row.entity_id}`}
            </li>;
          })}</ul>
        </details>)}</div>
      </> : null}
      <details><summary className="cursor-pointer font-semibold">Recent runs</summary><ul className="mt-2 divide-y">
        {records.map(row => <li key={row.id} className="flex justify-between gap-2 py-1"><span>{formatDate(row.started_at)} / {row.trigger_source === "cron" ? "Scheduled" : "Manual"}</span>
          <span>{row.snapshot ? `${row.snapshot.total} findings` : row.status}</span></li>)}
      </ul></details>
    </> : <p>No connection health run has been recorded.</p>}
  </section>;
}
