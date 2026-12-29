"use client";

// FS-77: every dictionary KPI for a period, from the one SQL path (public.fs_kpi), each with its definition one tap
// away. "Not captured" and "not measurable" are said in words, never shown as zero.
import { formatMoney } from "@/lib/utils/format";
import { useState } from "react";
import { KpiInfo } from "@/components/modules/insights/kpi-info";
import { kpiDefinitionFor, measuredKpiValue } from "@/lib/insights/metrics";
import { businessToday } from "@/lib/utils/business-date";
import { Failure, Loading, Pill, Section, inputClass, useB4Read } from "./shared";

export type KpiItem = { value: number | null; numerator: number | null; denominator: number | null; unit: string; status: "measured" | "not_captured" | "not_measurable"; note: string | null };
type Values = Record<string, KpiItem> & { _period?: unknown };

export function kpiText(item: KpiItem | undefined) {
  if (!item) return "—";
  if (item.status === "not_measurable") return "Not measurable yet";
  const v = measuredKpiValue(item);
  if (v === null) return "Not captured";
  if (item.unit === "INR") return formatMoney(v, { decimals: 0 });
  if (item.unit === "%") return `${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
  if (item.unit === "kg") return `${v.toLocaleString("en-IN", { maximumFractionDigits: 1 })} kg`;
  return `${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${item.unit}`;
}

const ORDER = ["shipped_kg", "on_time_dispatch", "otif", "production_planned_kg", "production_completed_kg", "recovery", "process_scrap_percent", "scrap_kg", "qc_rejected_kg",
  "oee_quality", "oee_availability", "oee_performance", "oee", "kwh_per_tonne", "die_life_kg", "quote_win_rate", "order_intake", "collections", "receivables_outstanding",
  "receivables_overdue", "dso_days", "invoiced_value", "conversion_cost_per_tonne"];

export function KpiValues() {
  const today = businessToday();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const { data, error, loading } = useB4Read<Values>("fs_kpi", "values", { from, to }, [from, to]);
  return <Section title="KPI values" description="One definition per number, computed in one place. The same figures appear on Command Center and analytics."
    actions={<div className="flex flex-wrap gap-2">
      <label className="text-xs font-semibold">From<input type="date" className={inputClass} value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
      <label className="text-xs font-semibold">To<input type="date" className={inputClass} value={to} max={today} onChange={e => e.target.value && setTo(e.target.value)} /></label>
    </div>}>
    {loading && !data ? <Loading what="KPI values" /> : null}
    {error ? <Failure text={error} /> : null}
    {data ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {ORDER.filter(k => k in data).map(k => {
        const item = data[k] as KpiItem, metric = kpiDefinitionFor(k);
        return <div key={k} className="stat-tile relative min-w-0 rounded-xl border border-neutral-200 p-3">
          <div className="text-xs font-bold uppercase text-neutral-500">{metric ? <KpiInfo metric={metric} label={metric.label} /> : k.replaceAll("_", " ")}</div>
          <p className="mt-1 text-xl font-black tabular-nums [overflow-wrap:anywhere]">{kpiText(item)}</p>
          {item.status !== "measured" ? <p className="mt-1"><Pill value={item.status === "not_measurable" ? "unknown" : "held"} label={item.status.replace("_", " ")} /></p> : null}
          {item.note ? <p className="mt-1 text-xs text-neutral-600">{item.note}</p> : null}
        </div>;
      })}
    </div> : null}
  </Section>;
}
