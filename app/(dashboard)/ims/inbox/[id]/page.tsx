import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ChatActions, ChatCustomer, ChatReply, HeldMessage } from "@/components/modules/trade/inbox-forms";
import { MessageFiles, SalesSteps } from "@/components/modules/trade/inbox-parts";
import { Facts, Pager, Problem, UUID, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { MessageButtons } from "@/components/modules/trade/service-forms";
import { MESSAGE_STATES, SALES_STATES } from "@/lib/trade/message-text";
import { when, words } from "@/lib/trade/model";
import { openDealer, requireTrade, tradeRead, tradeSay, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Conversation" };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const t = await tradeText(), say = await tradeSay(), { id } = await params, q = await searchParams, page = pageOf(q); if (!UUID.test(id)) notFound(); const ctx = await requireTrade("quote"), r = await tradeRead("chat.get", { id, page });
  if (!r.ok) return <><PageHeader title={t("Conversation")} backHref="/ims/inbox" backLabel={t("Customer messages")} /><Problem text={r.error} /></>;
  const v = r.data; if (v.unit_id !== ctx.unit.id) redirect(openDealer(v.unit_id, `/ims/inbox/${id}`));
  const contact = v.channel === "whatsapp" ? `+${v.contact}` : v.contact, works = ["simulation", "supervised", "autonomous"].includes(v.ai), held = v.messages.filter((m: any) => m.status === "held");
  return <><PageHeader density="compact" title={v.customer?.name ?? v.name ?? contact} description={`${t(v.channel === "email" ? "Email" : "WhatsApp")} · ${contact} · ${v.site}`} backHref="/ims/inbox" backLabel={t("Customer messages")} />
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]"><div className="min-w-0 space-y-4">
      <section className={panel}><h2 className="mb-3 font-bold">{t("Messages")}</h2><ol className="space-y-2">{v.messages.filter((m: any) => m.status !== "held").map((m: any) => <li key={m.id} className={`w-fit max-w-[92%] rounded-2xl p-3 text-sm ${m.direction === "in" ? "bg-slate-100" : "ml-auto bg-sky-50"}`}><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body ?? t("Sent from an approved template")}</p><MessageFiles files={m.files} />
        <p className="mt-1 text-xs text-slate-700">{m.direction === "in" ? v.customer?.name ?? v.name ?? contact : m.by_ai ? t("AI") : m.sender ?? t("Automatic")}{m.decided && m.by_ai ? ` · ${t("approved by {a}", { a: m.decided })}` : ""} · {when(m.at)}{m.doc_id && m.direction === "out" ? <> · <Link className="underline" href={`/ims/documents/${m.doc_id}`}>{m.doc_no}</Link></> : null}{m.status ? <> · <b>{t(MESSAGE_STATES[m.status])}</b></> : null}</p>
        {m.error ? <p className="mt-1 text-xs font-semibold text-amber-950">{say(m.error)}</p> : null}{m.verified === false ? <p className="mt-1 text-xs font-semibold text-amber-950">{t("The sender of this email is not proven.")}</p> : null}{["unsure", "failed"].includes(m.status) ? <div className="mt-2"><MessageButtons r={m} /></div> : null}</li>)}</ol><Pager path={`/ims/inbox/${id}`} query={q} page={v.page} size={v.size} total={v.total} /></section>
      {held.map((m: any) => <section key={m.id} className={panel}><h2 className="mb-3 font-bold">{t("The AI wrote this. Shall it be sent?")}</h2><HeldMessage r={m} can={v.can_send} stopped={v.ai === "stopped"} /></section>)}
      <section className={panel}><h2 className="mb-3 font-bold">{t("Answer")}</h2><ChatReply v={v} /></section></div>
    <div className="min-w-0 space-y-4"><section className={panel}><Facts items={[["Answers", v.handler === "person" ? v.taken_by ?? t("A person") : works ? t("AI") : t("Nobody yet")], ["AI", t(SALES_STATES[v.ai] ?? "Off")], ["Enquiry", v.enquiry ? <Link key="e" className="underline" href={`/ims/documents/${v.enquiry.id}`}>{v.enquiry.doc_no}</Link> : null], ["Enquiry status", v.enquiry ? t(words(v.enquiry.status)) : null], ["Came to", v.number]]} />{v.reason ? <p className="my-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-950">{say(v.reason)}</p> : null}<div className="mt-3"><ChatActions v={v} /></div></section>
      <ChatCustomer v={v} />
      {v.steps.length ? <section className={panel}><h2 className="mb-3 font-bold">{t("What the AI did")}</h2><SalesSteps rows={v.steps} /></section> : null}</div></div></>;
}
