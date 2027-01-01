import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { inventoryAuthorityAction } from "@/lib/actions/inventory-authority";
import { recordReference } from "@/lib/ui/record-reference";
import { INTEGRITY_CODES, INTEGRITY_LABEL, INVENTORY_READERS, integrityPageSchema } from "@/lib/inventory/authority";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const recordHref = (type: string, id: string) => type === "profile_stock_batch" ? `/inventory/retail/${id}` : type === "stock_transfer" ? `/inventory/warehouse?view=transfers` : null;
const readable = (v: string) => /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : /^[a-z]+(_[a-z]+)+$/.test(v) ? v.replaceAll("_", " ") : v;
const detailText = (detail: Record<string, unknown>) => Object.entries(detail).filter(([, v]) => v !== null && v !== undefined && v !== "")
  // Linked records show as the short reference support can match, so two similar rows can be told apart.
  .map(([k, v]) => `${k.replace(/_id$/, "").replace(/_/g, " ")}: ${/(^|_)id$/.test(k) ? recordReference(String(v)) : typeof v === "number" ? v.toLocaleString("en-IN", { maximumFractionDigits: 3 }) : readable(String(v))}`).join(" · ");

export default async function InventoryIntegrityPage({ searchParams }: { searchParams: Promise<{ code?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(INVENTORY_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  const params = await searchParams;
  const code = INTEGRITY_CODES.find((c) => c === params.code);
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const result = await inventoryAuthorityAction({ command: "integrity", code, page });
  const data = result.success ? integrityPageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams(); const merged = { code, page, ...next };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && !(k === "page" && v === 1)) q.set(k, String(v));
    return `/inventory/authority/integrity${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Stock integrity checks" description="Negative balances, ledger drift, over-allocation, possible duplicate movements, ownership disagreements, unknown positions, weight outside tolerance and stale transfers. Checks only report; corrections go through the stock workflows."
      backHref="/inventory/authority" backLabel="Stock position" />
    <nav aria-label="Filter by check" className="flex flex-wrap gap-2">
      {([undefined, ...INTEGRITY_CODES] as const).map((c) => <Link key={c ?? "all"} aria-current={c === code ? "page" : undefined} href={href({ code: c, page: 1 })}
        className={`inline-flex min-h-10 items-center gap-1 rounded-xl px-3 text-sm font-semibold ${c === code ? "bg-neutral-950 text-white" : "border border-neutral-300 bg-white"}`}>
        {c ? INTEGRITY_LABEL[c].label : "All checks"}{c && data?.counts[c] ? <span className="rounded-full bg-amber-100 px-2 text-xs text-amber-900">{data.counts[c]}</span> : null}</Link>)}
    </nav>
    {code ? <p className="text-sm text-slate-600">{INTEGRITY_LABEL[code].meaning}</p> : null}
    {!result.success ? <p role="alert" className={alert}>{result.error}</p>
      : !data ? <p role="alert" className={alert}>The checks could not be read. Refresh and retry.</p>
      : data.rows.length === 0 ? <p className="rounded-2xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">Nothing to report for this check.</p>
      : <ul className="space-y-2">{data.rows.map((r) => {
        const link = recordHref(r.record_type, r.record_id);
        return <li key={`${r.code}:${r.record_id}:${r.label}`} className="rounded-2xl border border-slate-200 bg-white p-4">
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            <span className={`rounded-full px-2 text-xs font-bold ${r.severity === "critical" ? "bg-rose-100 text-rose-900" : "bg-amber-100 text-amber-900"}`}>{r.severity}</span>
            {INTEGRITY_LABEL[r.code].label} · {link ? <Link className="underline" href={link}>{r.label ?? r.record_id.slice(0, 8)}</Link> : r.label ?? r.record_id.slice(0, 8)}</p>
          <p className="mt-1 text-sm text-slate-600">{detailText(r.detail)}</p></li>;
      })}</ul>}
    {data && data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm">
      <span>Page {page} of {pages} · {data.total} exceptions</span>
      <span className="flex gap-2">
        {page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
        {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}
      </span></nav> : null}
  </div>;
}
