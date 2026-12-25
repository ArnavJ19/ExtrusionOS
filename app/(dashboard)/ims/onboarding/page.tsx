import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { BankAccounts, BusinessForm, ConfirmOnboarding } from "@/components/modules/trade/onboarding";
import { SiteForms } from "@/components/modules/trade/settings-forms";
import { Facts, Problem, linkBtn, mainBtn, one, panel, type Query } from "@/components/modules/trade/parts";
import { ACCOUNT_KINDS, BUSINESS_TYPES, ONBOARDING_FIELDS, stateName } from "@/lib/trade/model";
import { tradeContext, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Set up your business" };
const STEPS = [["business", "Business details"], ["bank", "Bank accounts"], ["stores", "Warehouses and stores"], ["confirm", "Check and finish"]] as const;
type Step = (typeof STEPS)[number][0];
/** The first day of a dealer. Nothing else opens until every step is done and confirmed. */
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const [t, ctx, q] = await Promise.all([tradeText(), tradeContext(), searchParams]);
  if (!ctx.ok || !ctx.data.unit || ctx.data.unit.onboarded) redirect("/ims");
  const r = await tradeRead("onboarding");
  if (!r.ok) return <><PageHeader title={t("Set up your business")} /><Problem text={r.error} /></>;
  if (!r.data.allowed) return <><PageHeader title={ctx.data.unit.name} /><section role="status" className={panel}><h2 className="font-bold">{t("Not open yet")}</h2><p className="mt-1 text-sm">{t("The owner of this business is still entering its details. You can start as soon as that is finished.")}</p></section></>;
  const d = r.data, missing: string[] = d.missing, need: Record<Step, string[]> = { business: missing.filter(x => x !== "bank" && x !== "site"), bank: missing.filter(x => x === "bank"), stores: missing.filter(x => x === "site"), confirm: [] }, first = STEPS.find(([k]) => need[k].length)?.[0] ?? "confirm", asked = STEPS.find(([k]) => k === one(q, "step"))?.[0], step: Step = asked && !(asked === "confirm" && missing.length) ? asked : first, at = STEPS.findIndex(([k]) => k === step), after = STEPS[at + 1]?.[0], b = d.business ?? {};
  const staff = step === "stores" ? await tradeRead("staff") : null, kind = (list: readonly (readonly [string, string])[], k: string) => t(list.find(([x]) => x === k)?.[1] ?? "");
  return <><PageHeader density="compact" title={t("Set up your business")} description={t("Complete these four steps. Stock, billing and everything else open after that.")} />
    <ol className="mb-4 grid gap-2 sm:grid-cols-4">{STEPS.map(([k, label], i) => { const done = k !== "confirm" && !need[k].length, locked = k === "confirm" && missing.length > 0, body = <><span className="text-xs font-semibold">{t("Step {n}", { n: i + 1 })}{done ? ` · ${t("Done")}` : ""}</span><span className="block font-bold">{t(label)}</span></>, look = `block min-h-14 rounded-2xl border px-4 py-3 text-sm ${k === step ? "border-slate-950 bg-slate-950 text-white" : done ? "border-emerald-300 bg-emerald-50 text-emerald-950" : "border-slate-200 bg-white"}`; return <li key={k}>{locked ? <span className={`${look} text-slate-600`} aria-disabled="true">{body}</span> : <Link className={look} href={`/ims/onboarding?step=${k}`} aria-current={k === step ? "step" : undefined}>{body}</Link>}</li>; })}</ol>
    <section className={panel}><h2 className="mb-3 font-bold">{t(STEPS[at][1])}</h2>
      {step === "business" ? <BusinessForm business={d.business} next="/ims/onboarding?step=bank" /> : null}
      {step === "bank" ? <><p className="mb-3 text-sm">{t("Add every account your customers may pay into. The main account prints first on your bills.")}</p><BankAccounts rows={d.accounts} /></> : null}
      {step === "stores" ? <><p className="mb-3 text-sm">{t("Rename the first store if you like, and add your other warehouses. Racks and employees come after this.")}</p><SiteForms sites={ctx.data.sites} branches={staff?.ok ? staff.data.branches ?? [] : []} /></> : null}
      {step === "confirm" ? <><Facts items={[["Legal name", b.legal_name], ["Trade name", b.trade_name], ["Type of business", kind(BUSINESS_TYPES, b.business_type)], ["GSTIN", b.gstin ?? t("Not registered for GST")], ["PAN", b.pan], ["Udyam number", b.udyam_no], ["Contact person", b.contact_person], ["Phone", b.phone], ["Email", b.email], ["Address", [b.address, b.city, stateName(b.state_code), b.pincode].filter(Boolean).join(", ")], ["Warehouses and stores", ctx.data.sites.filter(s => s.is_active).map(s => s.name).join(", ")]]} />
        <h3 className="mb-1 mt-4 text-sm font-bold">{t("Bank accounts")}</h3><ul className="mb-4 space-y-1 text-sm">{d.accounts.map((a: any) => <li key={a.id} className="[overflow-wrap:anywhere]"><b>{a.bank_name}</b>{a.is_primary ? ` (${t("Main account")})` : ""}: {a.account_name}, {a.account_no}, {a.ifsc}, {kind(ACCOUNT_KINDS, a.account_type)}</li>)}</ul><ConfirmOnboarding /></> : null}
    </section>
    {step === "business" && d.business && need.business.length ? <p className="mt-3 text-sm font-semibold text-amber-900">{t("Still needed: {list}", { list: need.business.map(k => t(ONBOARDING_FIELDS[k] ?? k)).join(", ") })}</p> : null}
    {after && step !== "business" ? <div className="mt-4">{need[step].length ? <p className="text-sm font-semibold text-amber-900">{step === "bank" ? t("Add at least one bank account to continue.") : t("Add at least one warehouse or store to continue.")}</p> : <Link className={mainBtn} href={`/ims/onboarding?step=${after}`}>{t("Continue")}</Link>}</div> : null}
    {ctx.data.hq ? <p className="mt-4 text-sm"><Link className={linkBtn} href="/dealers">{t("All dealers")}</Link></p> : null}</>;
}
