import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { kpiDictionaryValuesAction } from "@/lib/actions/kpi-dictionary";
import { KPI_DICTIONARY, kpiDepartmentsFor } from "@/lib/kpi/dictionary";
import { kpiDictionaryCsv } from "@/lib/kpi/values";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// Phase 18 (§53): the KPI dictionary with the period's figures as CSV. The figures come from the same read as the
// dictionary page (public.kpi_command), so the export cannot differ from the screen.
export async function GET(request: Request) {
  const context = await getSessionContext();
  const departments = kpiDepartmentsFor(context.role);
  if (context.dealerId || !departments.length) return NextResponse.json({ error: "Your role has no KPI departments." }, { status: 403 });
  const url = new URL(request.url);
  const today = getBusinessDateBoundaries(new Date()).today;
  const rawTo = url.searchParams.get("to"), rawFrom = url.searchParams.get("from");
  const to = rawTo && ISO.test(rawTo) && rawTo <= today ? rawTo : today;
  const from = rawFrom && ISO.test(rawFrom) && rawFrom <= to ? rawFrom : to.slice(0, 8) + "01";
  const result = await kpiDictionaryValuesAction({ from, to });
  if (!result.success) return NextResponse.json({ error: result.error }, { status: 502 });
  const entries = KPI_DICTIONARY.filter((e) => departments.includes(e.department));
  return new Response(kpiDictionaryCsv(result.data, entries), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename=kpi-dictionary-${from}-to-${to}.csv`, "cache-control": "no-store" },
  });
}
