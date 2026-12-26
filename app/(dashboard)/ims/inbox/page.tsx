import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Empty, Filters, Pager, Problem, Search, Table, Tabs, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { when, words } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeSay, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Customer messages" };
const TABS = [["", "All"], ["waiting", "Needs an answer"], ["person", "With a person"], ["held", "Needs a decision"]] as const;
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  await requireTrade("quote"); const q = await searchParams, t = await tradeText(), say = await tradeSay(), status = TABS.some(x => x[0] === one(q, "status")) ? one(q, "status") : "", page = pageOf(q), search = one(q, "search"), r = await tradeRead("chats", { page, search, status });
  return <><PageHeader density="compact" title={t("Customer messages")} description={t("Everything a customer wrote and every answer, in one place.")} />{!r.ok ? <Problem text={r.error} /> : <>
    {r.data.open ? null : <p className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-950">{t("This dealer has no WhatsApp number or email address of its own yet, so no message arrives here. Omalco records it in the settings.")}</p>}
    <Tabs label={t("Status")} items={TABS.map(([k, l]) => ({ href: k ? `/ims/inbox?status=${k}` : "/ims/inbox", label: `${t(l)}${k && r.data.counts[k] ? ` (${r.data.counts[k]})` : ""}`, on: k === status }))} />
    <section className={panel}><Filters path="/ims/inbox" keep={{ status }}><Search value={search} label={t("Customer, number or text")} /></Filters>{r.data.rows.length ? <Table caption={t("Customer messages")} rows={r.data.rows} cols={[
      { label: t("Customer"), cell: x => <><Link className="font-bold underline" href={`/ims/inbox/${x.id}`}>{x.name ?? (x.channel === "whatsapp" ? `+${x.contact}` : x.contact)}</Link><span className="block text-xs text-slate-600 [overflow-wrap:anywhere]">{t(x.channel === "email" ? "Email" : "WhatsApp")} · {x.channel === "whatsapp" ? `+${x.contact}` : x.contact}</span></> },
      { label: t("Last message"), cell: x => <span className="line-clamp-2 max-w-md [overflow-wrap:anywhere]">{x.text}</span> },
      { label: t("Enquiry"), cell: x => x.enquiry ? <><Link className="underline" href={`/ims/documents/${x.enquiry.id}`}>{x.enquiry.doc_no}</Link><span className="block text-xs">{t(words(x.enquiry.status))}</span></> : "—" },
      { label: t("Status"), cell: x => <><b>{t(x.waiting ? "Needs an answer" : "Answered")}</b>{x.held ? <span className="block text-xs font-semibold text-amber-900">{t("Needs a decision")}</span> : null}{x.handler === "person" ? <span className="block text-xs">{x.by ? t("With {a}", { a: x.by }) : x.reason ? say(x.reason) : t("With a person")}</span> : null}{x.stopped ? <span className="block text-xs">{t("Wants no messages")}</span> : null}</> },
      { label: t("When"), cell: x => when(x.at) }]} /> : <Empty>{t("No message here.")}</Empty>}<Pager path="/ims/inbox" query={q} page={page} size={r.data.size} total={r.data.total} /></section></>}</>;
}
