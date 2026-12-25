import { PageHeader } from "@/components/layout/page-header";
import { Fold } from "@/components/modules/trade/kit";
import { AlertRule } from "@/components/modules/trade/master-forms";
import { LoginForm } from "@/components/modules/trade/dealer-forms";
import { ChannelForms } from "@/components/modules/trade/inbox-forms";
import { DeviceForms, LoginList, MessageRules } from "@/components/modules/trade/service-forms";
import { whatsAppConfig } from "@/lib/communications/whatsapp-cloud";
import { pinDevice } from "@/lib/trade/device-server";
import { Facts, Problem, panel } from "@/components/modules/trade/parts";
import { BankAccounts, BusinessForm } from "@/components/modules/trade/onboarding";
import { EntityForm, RuleSettings, SiteForms, StaffForms } from "@/components/modules/trade/settings-forms";
import { aiConfig } from "@/lib/trade/ai";
import { qty } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Settings" };
export default async function Page() {
  const t = await tradeText();
  const ctx = await requireTrade("*"), [staff, alerts, ai, logins, devices, messages, here, business, channels] = await Promise.all([tradeRead("staff"), tradeRead("alert.rules"), tradeRead("ai.usage"), ctx.super ? tradeRead("logins") : null, ctx.super ? tradeRead("devices") : null, tradeRead("message.rules"), pinDevice(), ctx.super ? tradeRead("onboarding") : null, ctx.super ? tradeRead("channels") : null]), s = ctx.unit.settings as Record<string, any>, config = aiConfig(), box = `${panel} mb-4`;
  return <><PageHeader density="compact" title={t("Module settings")} /><section className={box}><h2 className="mb-3 font-bold">{t("Legal entity and valuation")}</h2><EntityForm unit={ctx.unit} owner={ctx.app_role === "owner"} /></section>{business ? business.ok ? <><section className={box}><h2 className="mb-3 font-bold">{t("Business details")}</h2><Fold title="Change the business details" open={!ctx.unit.onboarded}><BusinessForm business={business.data.business} /></Fold></section><section className={box}><h2 className="mb-3 font-bold">{t("Bank accounts")}</h2><BankAccounts rows={business.data.accounts} /></section></> : <Problem text={business.error} /> : null}<section className={box}><h2 className="mb-3 font-bold">{t("Sites")}</h2>{staff.ok ? <SiteForms sites={ctx.sites} branches={staff.data.branches ?? []} /> : <Problem text={staff.error} />}</section><section className={box}><h2 className="mb-1 font-bold">{t("People and roles")}</h2><p className="mb-3 text-sm">{t("A person may hold several roles. The dealer's administrators can do everything, except approve what they asked for.")}</p>{staff.ok ? <><StaffForms rows={staff.data.rows} people={staff.data.people} sites={ctx.all_sites} />{ctx.super ? <div className="mt-4"><Fold title="Create a login for a new person"><LoginForm unit={ctx.unit.id} admin={ctx.hq} /></Fold></div> : null}</> : null}</section>
    {logins ? <section className={box}><h2 className="mb-3 font-bold">{t("Logins and passwords")}</h2>{logins.ok ? <LoginList rows={logins.data.rows} hq={ctx.hq} /> : <Problem text={logins.error} />}</section> : null}
    {devices ? <section className={box}><h2 className="mb-3 font-bold">{t("Shared counter computers")}</h2>{devices.ok ? <DeviceForms rows={devices.data.rows} shared={here.device?.unit_id === ctx.unit.id} /> : <Problem text={devices.error} />}</section> : null}
    {ctx.super ? <section className={box}><h2 className="mb-3 font-bold">{t("WhatsApp messages to customers")}</h2>{messages.ok ? <MessageRules rows={messages.data.rows} hq={ctx.hq} ready={Boolean(whatsAppConfig())} /> : <Problem text={messages.error} />}</section> : null}
    {channels ? <section id="channels" className={box}><h2 className="mb-3 font-bold">{t("Messages from customers")}</h2>{channels.ok ? <ChannelForms rows={channels.data.rows} hq={ctx.hq} /> : <Problem text={channels.error} />}</section> : null}
    <section className={box}><h2 className="mb-3 font-bold">{t("Business rules")}</h2><RuleSettings settings={s} /></section>
    <section className={box}><h2 className="mb-3 font-bold">{t("Alerts")}</h2>{alerts.ok ? <div className="space-y-2">{alerts.data.map((r: any) => <Fold key={r.id} title={`${t(r.label)}${r.enabled ? "" : ` (${t("off")})`}`}><AlertRule r={r} /></Fold>)}</div> : <Problem text={alerts.error} />}</section>
    <section className={box}><h2 className="mb-3 font-bold">{t("AI reading, last 30 days")}</h2><Facts items={[["Allowed by Omalco", ctx.ai_company ? t("Yes") : t("No: external AI is off in the company settings")], ["Service", config ? t("Configured on this server") : t("Not configured on this server")], ["Model", config?.model ?? null], ...(ai.ok ? [["Messages read", qty(ai.data.runs)], ["Failed", qty(ai.data.failed)], ["Tokens in", qty(ai.data.prompt_tokens)], ["Tokens out", qty(ai.data.completion_tokens)], ["Average time", ai.data.avg_ms ? `${qty(Number(ai.data.avg_ms) / 1000, "s", 1)}` : null]] as [string, string | null][] : [])]} /></section></>;
}
