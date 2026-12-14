import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { AnalyticsView } from "@/components/modules/quality/release";
import { getSessionContext } from "@/lib/auth";
import { qualityReleaseAction } from "@/lib/actions/quality-release";
import { analyticsSchema } from "@/lib/quality/release";
import { qualityInput, qualityLink } from "@/lib/quality/workstream";

const READERS = ["owner", "admin", "quality", "factory_manager", "production_manager"];
const isoDay = (offset = 0) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
const valid = (v: string | undefined) => v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;

export default async function QualityAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (context.dealerId || !READERS.includes(context.role)) redirect("/quality");
  const sp = await searchParams;
  const to = valid(sp.to) ?? isoDay();
  const from = valid(sp.from) ?? isoDay(-29);
  const read = await qualityReleaseAction({ command: "analytics", from, to });
  const data = read.success ? analyticsSchema.safeParse(read.data).data : undefined;
  return <div className="space-y-5">
    <PageHeader title="Quality analytics" description="First-pass yield and where scrap and nonconformance come from, from recorded inspections and scrap postings."
      backHref="/quality" backLabel="Quality" />
    <form className="flex flex-wrap items-end gap-3">
      <label className="text-sm"><span className="form-label">From</span><input type="date" name="from" defaultValue={from} className={qualityInput} /></label>
      <label className="text-sm"><span className="form-label">To</span><input type="date" name="to" defaultValue={to} className={qualityInput} /></label>
      <button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Show</button>
      <Link href="/quality/spc" className={qualityLink}>Control charts and capability</Link>
    </form>
    {!read.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{read.error}</p> : null}
    {data ? <AnalyticsView data={data} /> : null}
  </div>;
}
