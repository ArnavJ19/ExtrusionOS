import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Decide, DecideMany } from "@/components/modules/trade/doc-actions";
import { Fold } from "@/components/modules/trade/kit";
import { Empty, Pager, Problem, Status, Tabs, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { money, when, words } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeSay, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Approval queue" };
const STATES = ["pending", "approved", "rejected", "used", "expired", "cancelled"];
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText(), say = await tradeSay();
  await requireTrade("view"); const q = await searchParams, status = STATES.includes(one(q, "status")) ? one(q, "status") : "pending", page = pageOf(q), r = await tradeRead("approvals", { status, page });
  return <><PageHeader density="compact" title={t("Approval queue")} description={t("The person who asked can never decide, not even the owner.")} /><Tabs label={t("Status")} items={STATES.map(s => ({ href: `/ims/approvals?status=${s}`, label: t(words(s)), on: s === status }))} />
    {!r.ok ? <Problem text={r.error} /> : <>{r.data.rows.filter((a: any) => a.kind === "adjustment" && a.can_decide).length > 1 ? <DecideMany key={r.data.rows.map((a: any) => a.id).join()} rows={r.data.rows.filter((a: any) => a.kind === "adjustment" && a.can_decide)} /> : null}{r.data.rows.length ? <ul className="grid gap-3 lg:grid-cols-2">{r.data.rows.map((a: any) => <li key={a.id} className={`${panel} text-sm`}><div className="flex items-start justify-between gap-3"><h2 className="font-bold [overflow-wrap:anywhere]">{say(a.subject)}</h2><Status value={a.status} /></div><p className="mt-1 text-slate-700">{t(words(a.kind))}{a.site ? ` · ${a.site}` : ""} · {a.requested_by}, {when(a.requested_at)}</p>{a.reason ? <p className="mt-2 [overflow-wrap:anywhere]">{say(a.reason, true)}</p> : null}{a.amount !== null ? <p className="mt-2 text-lg font-bold">{money(a.amount)}</p> : null}{a.expires_at && a.status === "pending" ? <p className="mt-1">{t("Expires {a}", { a: when(a.expires_at) })}</p> : null}{a.decided_by ? <p className="mt-2">{a.decided_by}{a.note ? `: ${a.note}` : ""}</p> : null}{a.doc_id ? <Link className="mt-1 inline-flex min-h-11 items-center font-bold underline" href={`/ims/documents/${a.doc_id}`}>{t("Open the document")}</Link> : null}{a.can_decide ? <div className="mt-2"><Fold title="Decide"><Decide a={a} /></Fold></div> : a.status === "pending" ? <p className="mt-2 font-semibold">{a.mine ? t("You asked for this. Another person decides.") : t("Your role does not decide this.")}</p> : null}</li>)}</ul> : <Empty>{status === "pending" ? t("Nothing is waiting for approval.") : t("None.")}</Empty>}<Pager path="/ims/approvals" query={q} page={page} size={10} total={r.data.total} /></>}</>;
}
