import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { BOARDS } from "@/lib/trade/bi/boards";
import { can } from "@/lib/trade/model";
import { requireTrade, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Analytics" };
export default async function Page() { const ctx = await requireTrade("view"), t = await tradeText(); return <><PageHeader density="compact" title={t("Dashboards")} description={t("Every figure opens the report behind it.")} /><ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{BOARDS.filter(b => can(ctx, ...b.caps)).map(b => <li key={b.id}><Link href={`/ims/analytics/${b.id}`} className="block h-full rounded-2xl border border-slate-200 bg-white p-4 hover:bg-slate-50"><span className="block font-bold">{t(b.title)}</span><span className="text-sm text-slate-600">{t(b.about)}</span></Link></li>)}</ul></>; }
