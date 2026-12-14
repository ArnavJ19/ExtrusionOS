import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ReleaseDecision, RequestPaymentRelease } from "@/components/modules/finance/commercial-control";
import { getSessionContext } from "@/lib/auth";
import { commercialControlAction } from "@/lib/actions/commercial-control";
import { EMERGENCY_ROLES, FINANCE_ROLES, RELEASE_LABEL, RELEASE_STATUSES, candidatesSchema, inr, releaseActions, releasePageSchema } from "@/lib/finance/commercial-control";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";

// Phase 11 §35/§36: a supplier payment needs an approved, unexpired release from someone other than the requester once
// the owner publishes a payment rule. Emergency releases are allowed to the owner and admin and reviewed afterwards.
export default async function PaymentReleasesPage({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(FINANCE_ROLES as readonly string[]).includes(context.role)) redirect("/vendors");
  const params = await searchParams;
  const statusFilter = (RELEASE_STATUSES as readonly string[]).includes(params.status ?? "") ? params.status : undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const [listResult, candResult] = await Promise.all([
    commercialControlAction({ command: "payment.list", status: statusFilter, page }), commercialControlAction({ command: "payment.candidates" }),
  ]);
  const list = listResult.success ? releasePageSchema.safeParse(listResult.data).data : undefined;
  const candidates = candResult.success ? candidatesSchema.safeParse(candResult.data).data ?? [] : [];
  const pages = list ? Math.max(1, Math.ceil(list.total / 10)) : 1;
  const href = (next: { status?: string; page?: number }) => {
    const q = new URLSearchParams(); const s = "status" in next ? next.status : statusFilter; const p = next.page ?? 1;
    if (s) q.set("status", s); if (p > 1) q.set("page", String(p));
    return `/vendors/payment-releases${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Payment releases" description="Approval before a supplier payment: requested by one person, approved by another within the payment rule's band, valid for a set number of days, used once."
      actions={<><Link href="/settings/authority/coverage" className="text-sm font-bold underline">Authority coverage</Link> <Link href="/vendors" className="text-sm font-bold underline">Vendors</Link></>} />
    {!listResult.success ? <p role="alert" className={alert}>{listResult.error}</p> : !list ? <p role="alert" className={alert}>The releases could not be read. Refresh and retry.</p> : <>
      {!list.rule_configured ? <p className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">No payment rule is published, so supplier payments are recorded without a release.
        The owner sets one under <Link className="font-semibold underline" href="/settings/authority">Approval authority</Link>.</p> : null}
      <section className={`${box} space-y-3`} aria-labelledby="request-heading">
        <h2 id="request-heading" className="font-bold">Request a release</h2>
        <RequestPaymentRelease candidates={candidates} canEmergency={(EMERGENCY_ROLES as readonly string[]).includes(context.role)} />
      </section>
      <section className={`${box} space-y-3`} aria-labelledby="list-heading">
        <h2 id="list-heading" className="font-bold">Releases</h2>
        <nav aria-label="Filter by status" className="flex flex-wrap gap-2 text-sm">
          <Link className={`rounded-full border px-3 py-1 ${!statusFilter ? "bg-slate-900 text-white" : "bg-white"}`} href={href({ status: undefined })}>All</Link>
          {RELEASE_STATUSES.map((s) => <Link key={s} className={`rounded-full border px-3 py-1 ${statusFilter === s ? "bg-slate-900 text-white" : "bg-white"}`} href={href({ status: s })}>{RELEASE_LABEL[s]}</Link>)}
        </nav>
        {list.rows.length === 0 ? <p className="text-sm text-slate-600">No payment release matches.</p> : <ul className="divide-y">
          {list.rows.map((r) => <li key={r.id} className="grid gap-3 py-3 md:grid-cols-[1fr_20rem]">
            <div className="text-sm">
              <p className="font-semibold">{r.expense_number ?? "Expense"} · {r.supplier ?? "Supplier"} · {inr(r.amount)}
                <span className="ml-2 rounded-full bg-slate-100 px-2 text-xs font-bold">{r.emergency ? "Emergency · " : ""}{RELEASE_LABEL[r.status]}</span></p>
              <p className="text-slate-600">{r.reason}</p>
              <p className="text-xs text-slate-500">Requested by {r.requested_by ?? "—"} {when(r.requested_at)}
                {r.first_approval && r.status === "requested" ? ` · first approval by ${r.first_approval.by}, waiting for a second person` : ""}
                {r.decided_by ? ` · ${r.status === "rejected" ? "rejected" : "decided"} by ${r.decided_by} ${when(r.decided_at)}` : ""}
                {r.decision_note ? `: ${r.decision_note}` : ""}{r.expires_at && r.status === "approved" ? ` · valid until ${when(r.expires_at)}` : ""}
                {r.reviewed_by ? ` · reviewed by ${r.reviewed_by}: ${r.review_note}` : ""}</p>
            </div>
            <ReleaseDecision id={r.id} actions={releaseActions(r, context.role, context.fullName ?? "")} />
          </li>)}
        </ul>}
        {list.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm"><span>Page {page} of {pages} · {list.total} releases</span>
          <span className="flex gap-2">{page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
            {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}</span></nav> : null}
      </section>
    </>}
  </div>;
}
