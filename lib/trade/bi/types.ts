// Shapes shared by the reports, dashboards and models of the dealer system.
export type Row = Record<string, any>;
export type Kind = "text" | "words" | "id" | "date" | "month" | "datetime" | "money" | "kg" | "qty" | "int" | "percent" | "length" | "yesno";
export type Filter = { f: string; op?: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "has" | "in" | "not_in" | "empty" | "filled"; v?: string | number | string[] };
export type Query = { dataset: string; dims?: string[]; metrics?: string[]; filters?: Filter[]; sort?: { f: string; dir?: "asc" | "desc" }[]; limit?: number; offset?: number; compare?: "previous" | "year" };
export type Special = { key: string } & Record<string, unknown>;
export type Column = { k: string; label: string; kind: Kind; total?: boolean; role?: "dim" | "metric" };
export type Result = { columns?: Column[]; rows: Row[]; total_rows?: number; totals?: Row | null; previous?: Row | null; previous_from?: string | null; previous_to?: string | null; from?: string | null; to?: string | null; as_of?: string; site?: string | null; error?: string; refused?: boolean } & Row;
export const PERIODS = ["today", "yesterday", "week", "last_week", "month", "last_month", "quarter", "last_quarter", "fy", "last_fy", "year", "days_30", "days_90", "days_365", "all", "custom"] as const;
export type Period = (typeof PERIODS)[number];
/** How sure a figure is. Shown beside every analysis that is not a plain count of records. */
export type Basis = "actual" | "calculated" | "estimate" | "forecast" | "recommendation";
export type ChartKind = "line" | "area" | "column" | "bar" | "stacked" | "grouped" | "donut" | "scatter" | "bubble" | "treemap" | "heatmap" | "waterfall" | "funnel" | "pareto" | "histogram" | "box" | "gauge" | "bullet" | "cohort" | "sankey" | "timeline" | "combo";
export type ChartSpec = { type: ChartKind; x: string; y: string[]; series?: string; size?: string };
