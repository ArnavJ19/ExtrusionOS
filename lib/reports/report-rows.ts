import type { SupabaseClient } from "@supabase/supabase-js";
import { deriveReportRow, reportFieldMap, reportFilterOperators, reportImplicitFilters, reportSelectFields, reportSourceDateFieldMap, reportSourceTableMap } from "./report-builder.ts";

function nextIsoDate(dateValue: string) {
  const date = new Date(`${dateValue}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return dateValue;
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

const REPORT_EXPORT_MAX_ROWS = 5000;

/** Every row a saved report asks for, or an error: a partial export is never returned. */
export async function fetchReportRows(supabase: SupabaseClient, companyId: string, report: { data_source: string; config_json: Record<string, any> | null }) {
  const config = report.config_json ?? {};
  const effectiveSource = report.data_source === "purchases" ? "packaging_material_purchases" : report.data_source;
  const allowedFields = new Set(reportFieldMap[effectiveSource] ?? []);
  const selected: string[] = Array.isArray(config.selected_fields) && config.selected_fields.length
    ? config.selected_fields.filter((item: unknown): item is string => typeof item === "string" && allowedFields.has(item))
    : reportFieldMap[effectiveSource] ?? ["created_at"];
  const filters = Array.isArray(config.filters) ? config.filters : [];
  const grouping = typeof config.grouping === "string" && allowedFields.has(config.grouping) ? config.grouping : null;
  const dateRange = (config.date_range ?? {}) as { from?: string | null; to?: string | null };
  const tableName = reportSourceTableMap[effectiveSource] ?? effectiveSource;
  const dateField = reportSourceDateFieldMap[effectiveSource] ?? "created_at";
  const selectedFields = grouping && !selected.includes(grouping) ? [grouping, ...selected] : selected;
  if (!selectedFields.length) throw new Error("This saved report has no valid fields. Edit it and select at least one field.");

  const selectClause = [...new Set(["id", ...reportSelectFields(effectiveSource, selectedFields)])].join(",");
  let query: any = supabase.from(tableName).select(selectClause, { count: "exact" }).eq("company_id", companyId);
  // Finance sources follow the authoritative collection, spend and document rules (RPT-03, RPT-04).
  const implicitFilters = reportImplicitFilters(effectiveSource, filters);
  for (const implicit of implicitFilters) {
    query = implicit.operator === "is_null" ? query.is(implicit.field, null) : query.eq(implicit.field, implicit.value);
  }

  for (const filter of filters) {
    if (!filter || typeof filter !== "object") throw new Error("This saved report contains an invalid filter. Edit and save it again.");
    const field = typeof filter.field === "string" ? filter.field : "";
    const operator = typeof filter.operator === "string" ? filter.operator : "equals";
    const value = typeof filter.value === "string" ? filter.value : "";
    if (!field || !value || !allowedFields.has(field)) throw new Error("This saved report contains a filter for an unavailable field. Edit and save it again.");
    if (!reportFilterOperators(field).includes(operator)) throw new Error(`The saved ${operator} filter is not valid for ${field}.`);

    if (operator === "equals") query = query.eq(field, value);
    else if (operator === "contains") query = query.ilike(field, `%${value}%`);
    else if (operator === "gt") query = query.gt(field, value);
    else if (operator === "lt") query = query.lt(field, value);
    else if (operator === "between") {
      const [a, b] = value.split("|").map((item: string) => item.trim()).filter(Boolean);
      if (!a || !b) throw new Error("A saved between filter is missing its start or end value.");
      query = query.gte(field, a).lte(field, b);
    }
  }

  if (dateRange.from) query = query.gte(dateField, dateRange.from);
  if (dateRange.to) query = query.lt(dateField, nextIsoDate(dateRange.to));
  if (grouping) query = query.order(grouping, { ascending: true, nullsFirst: false });
  if (grouping !== dateField) query = query.order(dateField, { ascending: true, nullsFirst: false });
  query = query.order("id", { ascending: true });

  const result = await query.range(0, 499);
  if (result.error) throw new Error(result.error.message || "Could not fetch report rows");
  const rawRows = [...(result.data ?? [])] as Record<string, unknown>[];
  const rowCount = typeof result.count === "number" ? result.count : rawRows.length;
  if (rowCount > REPORT_EXPORT_MAX_ROWS) {
    throw new Error(`This report matches ${rowCount.toLocaleString("en-IN")} rows. Narrow the date range or filters to ${REPORT_EXPORT_MAX_ROWS.toLocaleString("en-IN")} rows for export.`);
  }
  while (rawRows.length < rowCount) {
    const next = await query.range(rawRows.length, rawRows.length + 499);
    if (next.error) throw new Error(next.error.message || "Could not fetch the next report page.");
    if (!next.data?.length || next.count !== rowCount) throw new Error("The report changed while loading. Run the export again.");
    rawRows.push(...next.data);
  }
  if (rawRows.length !== rowCount || new Set(rawRows.map((row) => row.id)).size !== rowCount) {
    throw new Error("The report changed while loading. Run the export again.");
  }
  const rows = rawRows.map((row) => deriveReportRow(effectiveSource, row));
  return { rows, selectedFields, grouping, source: effectiveSource, implicitFilters };
}
