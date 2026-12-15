import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { intelligenceAction } from "@/lib/actions/operational-intelligence";
import { DEPARTMENT_LABEL, INTELLIGENCE_DOMAINS, INTELLIGENCE_READERS, SEVERITIES, SEVERITY_LABEL, freshness, respondWithin, signalsPageSchema } from "@/lib/intelligence/operational";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const tone: Record<string, string> = { critical: "bg-rose-100 text-rose-900", high: "bg-amber-100 text-amber-900", medium: "bg-sky-100 text-sky-900", low: "bg-slate-100 text-slate-700" };
const inr = (v: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(v);
const when = (v: string) => new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const words = (v: string) => v.replace(/_/g, " ");

// Phase 12 §38: each recommendation with its condition, source records, severity, impact, action, department, response time,
// authorization, confidence and verification. Reading changes nothing; the action happens in the linked workflow.
export default async function RecommendationsPage({ searchParams }: { searchParams: Promise<{ domain?: string; severity?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(INTELLIGENCE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const domain = (INTELLIGENCE_DOMAINS as readonly string[]).includes(params.domain ?? "") ? params.domain : undefined;
  const severity = (SEVERITIES as readonly string[]).includes(params.severity ?? "") ? params.severity : undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const result = await intelligenceAction({ command: "signals", domain, severity, page });
  const data = result.success ? signalsPageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: { domain?: string; severity?: string; page?: number }) => {
    const q = new URLSearchParams(); const d = "domain" in next ? next.domain : domain; const s = "severity" in next ? next.severity : severity;
    if (d) q.set("domain", d); if (s) q.set("severity", s); if ((next.page ?? 1) > 1) q.set("page", String(next.page));
    return `/insights/intelligence/recommendations${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Recommendations" description="What needs attention now, why, who answers and how fast, computed by fixed rules from current records."
      backHref="/insights/intelligence" backLabel="Operational intelligence" />
    <nav aria-label="Filter" className="flex flex-wrap gap-2 text-sm">
      <Link className={`rounded-full border px-3 py-1 ${!domain ? "bg-slate-900 text-white" : "bg-white"}`} href={href({ domain: undefined })}>All areas</Link>
      {INTELLIGENCE_DOMAINS.map((d) => <Link key={d} className={`rounded-full border px-3 py-1 capitalize ${domain === d ? "bg-slate-900 text-white" : "bg-white"}`} href={href({ domain: d })}>{d}</Link>)}
    </nav>
    <nav aria-label="Severity" className="flex flex-wrap gap-2 text-sm">
      <Link className={`rounded-full border px-3 py-1 ${!severity ? "bg-slate-900 text-white" : "bg-white"}`} href={href({ severity: undefined })}>Any severity</Link>
      {SEVERITIES.map((s) => <Link key={s} className={`rounded-full border px-3 py-1 ${severity === s ? "bg-slate-900 text-white" : "bg-white"}`} href={href({ severity: s })}>
        {SEVERITY_LABEL[s]}{data?.severity_counts[s] ? ` (${data.severity_counts[s]})` : ""}</Link>)}
    </nav>
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>Recommendations could not be read. Refresh and retry.</p> : <>
      <p className="text-sm text-slate-600">Read {freshness(data.read_at)} · {data.total} recommendation(s).{data.restricted ? " Recommendations about money are shown to owner, admin and accounts." : ""}</p>
      {data.rows.length === 0 ? <p className={`${box} text-sm text-slate-600`}>Nothing needs attention here right now.</p> : <ul className="space-y-3">
        {data.rows.map((r) => <li key={`${r.kind}:${r.subject}:${r.sources[0]?.id}`} className={`${box} space-y-2`}>
          <div className="flex flex-wrap items-baseline gap-2">
            <span className={`rounded-full px-2 text-xs font-bold ${tone[r.severity]}`}>{SEVERITY_LABEL[r.severity]}</span>
            <h2 className="font-bold">{r.title}: <Link className="underline" href={r.href}>{r.subject}</Link></h2>
            <span className="text-xs capitalize text-slate-500">{r.domain}</span>
          </div>
          <p className="text-sm">{r.condition}</p>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <div><dt className="inline font-semibold">Impact: </dt><dd className="inline">{r.impact}{r.impact_value !== null ? ` · ${inr(r.impact_value)}` : ""}</dd></div>
            <div><dt className="inline font-semibold">Recommended action: </dt><dd className="inline">{r.action}</dd></div>
            <div><dt className="inline font-semibold">Responsible: </dt><dd className="inline">{DEPARTMENT_LABEL(r.department)}, within {respondWithin(r.respond_within_hours)} (by {when(r.respond_by)})</dd></div>
            <div><dt className="inline font-semibold">Authorization: </dt><dd className="inline">{r.authorization}</dd></div>
            <div><dt className="inline font-semibold">Confidence: </dt><dd className="inline capitalize">{r.confidence}</dd><dd className="inline"> · {r.uncertainty}</dd></div>
            <div><dt className="inline font-semibold">Closed when: </dt><dd className="inline">{r.verification}</dd></div>
          </dl>
          <p className="text-xs text-slate-600">Source records: {r.sources.map((s, i) => <span key={`${s.type}:${s.id}`}>{i ? ", " : ""}<Link className="underline" href={s.href}>{s.label ?? words(s.type)}</Link></span>)}</p>
        </li>)}
      </ul>}
      {data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm"><span>Page {page} of {pages}</span>
        <span className="flex gap-2">{page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
          {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}</span></nav> : null}
      <p className="text-xs text-slate-500">{data.basis}</p>
    </>}
  </div>;
}
