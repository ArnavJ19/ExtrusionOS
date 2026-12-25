import { PageHeader } from "@/components/layout/page-header";
import { Fold } from "@/components/modules/trade/kit";
import { SopEditor } from "@/components/modules/trade/master-forms";
import { Facts, Problem, Status, panel } from "@/components/modules/trade/parts";
import { sopText } from "@/lib/trade/db-text";
import { can, qty } from "@/lib/trade/model";
import { requireTrade, tradeLanguage, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "SOPs" };
// data-record marks text the dealer may have rewritten; the Hindi check skips only these parts. What was not rewritten has Hindi.
export default async function Page() {
  const t = await tradeText();
  const ctx = await requireTrade("view"), admin = can(ctx, "*"), [r, p, lang] = await Promise.all([tradeRead("sops"), admin ? tradeRead("procedures") : null, tradeLanguage()]);
  return <><PageHeader density="compact" title={t("Standard operating procedures")} description={t("An enforced checklist stops the work in the database until it is done.")} />{!r.ok ? <Problem text={r.error} /> : <ul className="grid gap-3 lg:grid-cols-2">{r.data.map((s: any) => <li key={s.id} className={panel}><div className="mb-3 flex items-start justify-between gap-2"><h2 className="font-bold" data-record>{lang === "hi" && s.title_hi ? s.title_hi : s.title}</h2><Status value={s.enforced ? "enforced" : "guidance"} /></div><ul className="mb-3 list-disc pl-5 text-sm">{s.checklist.map((c: any) => <li key={c.k} data-record>{sopText(lang, c.label)}</li>)}</ul><p className="mb-3 text-sm">{t("Done {a} times in 30 days. Revision {b}.{c}", { a: qty(s.done_30d), b: s.revision, c: s.procedure ? t(" Written procedure: {a}.", { a: s.procedure }) : "" })}</p><Fold title={lang === "hi" ? "पूरी विधि" : "Full procedure"}><Facts items={([["When", s.trigger_text], ["Who", s.responsible], ["Needs", s.inputs], ["Evidence", s.evidence], ["Approval", s.approval_authority], ["Allowed", s.permitted], ["Not allowed", s.prohibited], ["Escalate to", s.escalation], ["Exceptions", s.exceptions], ["Finished when", s.completion], ["Record kept", s.records]] as [string, string | null][]).map(([k, v]) => [k, v ? <span key={k} data-record>{sopText(lang, v)}</span> : null])} /></Fold>{admin ? <div className="mt-2"><Fold title="Change"><SopEditor key={s.revision} s={s} procedures={p?.ok ? p.data : []} /></Fold></div> : null}</li>)}</ul>}</>;
}
