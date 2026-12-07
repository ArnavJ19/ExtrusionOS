import { Info } from "lucide-react";
import type { MetricDefinition } from "@/lib/insights/metrics";

export function KpiInfo({ metric, label }: { metric: MetricDefinition; label: string }) {
  return (
    <details>
      <summary
        aria-label={`${label}. How ${metric.label} is calculated`}
        className="relative z-[1] inline-flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange"
      >
        <span>{label}</span>
        <Info aria-hidden="true" size={15} className="shrink-0 opacity-80" />
      </summary>
      <div className="relative z-[1] my-1 max-w-xs rounded-xl border border-neutral-200 bg-white p-2.5 text-xs font-normal normal-case leading-relaxed tracking-normal text-neutral-700 shadow-sm">
        <p>{metric.definition}</p>
        {metric.excludes && metric.excludes !== "—" ? <p className="mt-1 text-neutral-500">Excludes {metric.excludes}</p> : null}
      </div>
    </details>
  );
}
