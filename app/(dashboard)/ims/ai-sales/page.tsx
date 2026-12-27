import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { HeldMessage, SalesRules, StopAi } from "@/components/modules/trade/inbox-forms";
import { SalesSteps } from "@/components/modules/trade/inbox-parts";
import { Fold } from "@/components/modules/trade/kit";
import { Empty, Facts, Pager, Problem, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { sharePercent } from "@/lib/calculations/share";
import { whatsAppConfig } from "@/lib/communications/whatsapp-cloud";
import { providerStatus } from "@/lib/communications/delivery-server";
import { aiConfig } from "@/lib/trade/ai";
import { ocrFrom } from "@/lib/trade/inbox-files";
import { SALES_STATES } from "@/lib/trade/message-text";
import { money, qty, when } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "AI sales" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  await requireTrade("ai", "ai_send"); const q = await searchParams, t = await tradeText(), page = pageOf(q), held = Math.max(1, Math.trunc(Number(one(q, "held")) || 1)), r = await tradeRead("ai.sales", { page, held });
  if (!r.ok) return <><PageHeader density="compact" title={t("AI sales")} /><Problem text={r.error} /></>;
  const d = r.data, m = d.month, n = d.now, set = (x: unknown) => t(x ? "Set up on this server" : "Not set up on this server"), works = ["simulation", "supervised", "autonomous"].includes(d.state), decided = Number(m.runs) ? `${qty((1 - Number(m.failed) / Number(m.runs)) * 100, "%", 0)}` : null;
  return <><PageHeader density="compact" title={t("AI sales")} description={t("The AI reads messages, asks, prepares the proforma and follows up. It never decides a price.")} />
    <section className={`${panel} mb-4`}><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold">{t(SALES_STATES[d.state])}</h2><p className="text-sm">{d.state === "stopped" ? t("Stopped by {a}, {b}. Nothing of the AI leaves.", { a: d.rules.stopped_by ?? "—", b: when(d.rules.stopped_at) }) : d.state === "not_allowed" ? t("AI reading is off in the module settings, or Omalco has not allowed external AI.") : d.state === "off" ? t("Messages wait for a person.") : !d.channel ? t("This dealer has no number or address of its own yet, so nothing arrives.") : t("What is unclear goes to a person.")}</p></div><StopAi state={d.state} can={d.can_stop} start={d.can_set} /></div></section>
    <section className={`${panel} mb-4`}><h2 className="mb-3 font-bold">{t("Now")}</h2><Facts items={[["Conversations today", qty(n.today)], ["Being worked on", qty(n.working)], ["Waiting for the customer's answer", qty(n.asked)], ["Waiting for a price", <Link key="r" className="underline" href="/ims/approvals">{qty(n.price)}</Link>], ["Waiting for a person", <Link key="p" className="underline" href="/ims/inbox?status=person">{qty(n.person)}</Link>], ["Waiting for approval", qty(n.held)], ["Not certain whether it arrived", <Link key="u" className="underline" href="/ims/messages?status=unsure">{qty(n.unsure)}</Link>]]} /></section>
    <section className={`${panel} mb-4`}><h2 className="mb-3 font-bold">{t("Waiting for approval")}</h2>{d.held.rows.length ? <ul className="space-y-3">{d.held.rows.map((x: any) => <li key={x.id} className="rounded-2xl border border-slate-200 p-4"><p className="mb-3 text-sm"><Link className="font-bold underline" href={`/ims/inbox/${x.conversation_id}`}>{x.to}</Link> · {when(x.at)}</p><HeldMessage r={x} can={d.can_send} stopped={d.state === "stopped"} /></li>)}</ul> : <Empty>{t("No message waits.")}</Empty>}<Pager path="/ims/ai-sales" query={q} page={held} size={10} total={d.held.total} param="held" /></section>
    <section className={`${panel} mb-4`}><h2 className="mb-3 font-bold">{t("Last 30 days")}</h2><Facts items={[["Enquiries by message", qty(m.enquiries)], ["Proformas made by the AI", qty(m.papers)], ["Of these sent", qty(n.sent)], ["Of these delivered", qty(n.delivered)], ["Accepted", qty(m.accepted)], ["Orders made by the AI", qty(m.orders)], ["Value still open", money(m.open_value)], ["Value accepted", money(m.accepted_value)], ["Messages read by the AI", qty(m.runs)], ["Read without a fault", decided], ["Conversations a person had to take", Number(n.talks) ? t("{a} of {b}", { a: `${qty(n.by_person)} (${qty(sharePercent(n.by_person, n.talks), "%", 0)})`, b: qty(n.talks) }) : null]]} /></section>
    <section className={`${panel} mb-4`}><h2 className="mb-3 font-bold">{t("What the AI did")}</h2>{d.steps.rows.length ? <SalesSteps rows={d.steps.rows} talk /> : <Empty>{t("Nothing yet.")}</Empty>}<Pager path="/ims/ai-sales" query={q} page={page} size={d.steps.size} total={d.steps.total} /></section>
    {d.can_set ? <div className="mb-4"><Fold title="How the AI works" open={!works}><SalesRules r={d.rules} /></Fold></div> : null}
    <section className={panel}><h2 className="mb-3 font-bold">{t("Services")}</h2><Facts items={[["AI service", set(aiConfig())], ["WhatsApp", set(whatsAppConfig())], ["Incoming email", set(process.env.INBOUND_EMAIL_SECRET)], ["Outgoing email", set(providerStatus().email)], ["Reading of pictures", set(ocrFrom())]]} /></section></>;
}
