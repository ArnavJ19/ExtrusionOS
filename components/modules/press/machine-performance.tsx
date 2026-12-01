import Link from "next/link";
import { ASSET_STAGES, formatRatio, pressReasonLabel, type AssetEnergyRow } from "@/lib/press/asset-performance";
import { fmtKg, fmtTime } from "@/lib/press/types";

export type MachinePerformanceData = {
  incidents: number; observed_running_hours: number; mtbf_hours: number | null; mttr_hours: number | null; cost_per_tonne: number | null;
  breakdowns: { id: string; issue_description: string; status: string; failure_category: string; start_time: string; end_time: string | null; jobs: { id: string; number: string }[] }[];
  jobs: { id: string; job_number: string; status: string; actual_quantity_kg: number }[];
  energy: AssetEnergyRow[];
  critical_spares: { id: string; part_code: string; part_name: string; current_stock: number; reorder_level: number; unit: string }[];
};

export function MachinePerformance({ data }: { data: MachinePerformanceData }) {
  return <section id="asset-performance" aria-labelledby="asset-performance-heading" className="space-y-4 rounded-2xl border bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-baseline justify-between gap-3">
      <div><h2 id="asset-performance-heading" className="text-lg font-bold">Machine performance</h2>
        <p className="text-sm text-slate-600">Last 30 days · {data.incidents} breakdowns · {formatRatio(data.observed_running_hours, " h")} recorded running time</p>
      </div>
      <div className="flex flex-wrap gap-3 text-sm font-semibold underline">
        <Link href="/maintenance">Maintenance register</Link><Link href="/energy/press-meters#asset-energy">Meter readings</Link>
      </div>
    </div>
    <dl className="grid gap-2 sm:grid-cols-3">
      {[
        ["Mean time between failures", formatRatio(data.mtbf_hours, " h")],
        ["Mean time to repair", formatRatio(data.mttr_hours, " h")],
        ["Approved maintenance cost", data.cost_per_tonne === null ? "Pending" : `₹${formatRatio(data.cost_per_tonne, "/t")}`],
      ].map(([label, value]) => <div key={label} className="rounded-xl bg-slate-50 px-3 py-2"><dt className="text-sm text-slate-600">{label}</dt><dd className="font-black tabular-nums">{value}</dd></div>)}
    </dl>
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="min-w-0 space-y-2"><h3 className="font-bold">Breakdowns and interrupted jobs</h3>
        {data.breakdowns.length ? <ul className="divide-y rounded-xl border px-3">
          {data.breakdowns.map(row => <li key={row.id} className="space-y-1 py-2 text-sm">
            <p className="font-semibold [overflow-wrap:anywhere]">{pressReasonLabel(`breakdown_${row.failure_category}`)} · {row.issue_description}</p>
            <p className="text-xs text-slate-600">{fmtTime(row.start_time)} · {row.status.replaceAll("_", " ")}</p>
            {row.jobs.map(job => <Link key={job.id} href={`/production/${job.id}#production-readiness`} className="mr-3 font-semibold underline">{job.number ?? "Open job"}</Link>)}
          </li>)}</ul> : <p className="text-sm text-slate-600">No breakdowns in this period.</p>}
      </div>
      <div className="min-w-0 space-y-2"><h3 className="font-bold">Recent jobs</h3>
        {data.jobs.length ? <ul className="divide-y rounded-xl border px-3">
          {data.jobs.map(row => <li key={row.id} className="py-2 text-sm"><Link href={`/production/${row.id}`} className="font-semibold underline">{row.job_number}</Link> · {row.status.replaceAll("_", " ")} · {fmtKg(row.actual_quantity_kg)}</li>)}
        </ul> : <p className="text-sm text-slate-600">No linked production jobs.</p>}
      </div>
      <div className="min-w-0 space-y-2"><h3 className="font-bold">Recent meter readings</h3>
        {data.energy.length ? <ul className="divide-y rounded-xl border px-3">
          {data.energy.map(row => <li key={row.id} className="py-2 text-sm">{ASSET_STAGES[row.stage]} · {row.reading_day} · {formatRatio(row.consumption, ` ${row.unit}`)}
            {row.units_per_tonne !== null ? ` · ${formatRatio(row.units_per_tonne, ` ${row.unit}/t`)}` : ""}</li>)}
        </ul> : <p className="text-sm text-slate-600">No completed meter readings in this period.</p>}
      </div>
      <div className="min-w-0 space-y-2"><h3 className="font-bold">Critical spares</h3>
        {data.critical_spares.length ? <ul className="divide-y rounded-xl border px-3">
          {data.critical_spares.map(row => <li key={row.id} className="py-2 text-sm"><strong>{row.part_code}</strong> · {row.part_name} · {row.current_stock} {row.unit} on hand · minimum {row.reorder_level}
            {row.current_stock <= row.reorder_level ? <span className="ml-2 font-semibold text-amber-900">Reorder</span> : null}</li>)}
        </ul> : <p className="text-sm text-slate-600">No critical spares marked for this machine type.</p>}
      </div>
    </div>
  </section>;
}
