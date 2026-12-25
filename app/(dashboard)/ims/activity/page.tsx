import { PageHeader } from "@/components/layout/page-header";
import { Empty, Filters, Pager, Problem, Search, Table, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { when, words } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Audit trail" };
const HIDE = ["updated_at", "created_at", "id", "company_id", "unit_id"], text = (v: unknown) => v === null || v === undefined ? "empty" : typeof v === "object" ? JSON.stringify(v).slice(0, 160) : String(v).slice(0, 160);
const changes = (a: Record<string, unknown> | null, b: Record<string, unknown> | null) => Object.keys({ ...a, ...b }).filter(k => !HIDE.includes(k) && JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])).slice(0, 8);
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  await requireTrade("audit"); const q = await searchParams, page = pageOf(q), search = one(q, "search"), r = await tradeRead("activity", { page, search });
  return <><PageHeader density="compact" title={t("Audit trail")} description={t("Written by the database. Nobody can edit or delete it.")} /><section className={panel}><Filters path="/ims/activity"><Search value={search} label="Person or action" /></Filters>{!r.ok ? <Problem text={r.error} /> : <>{r.data.rows.length ? <Table caption="Activity" id={(x, i) => `${x.at}-${i}`} rows={r.data.rows} cols={[{ label: "Action", cell: x => <b>{t(words(x.action))}</b> }, { label: "When", cell: x => when(x.at) }, { label: "By", cell: x => <>{x.by ?? t("System")}<span className="block text-xs text-slate-600">{x.role ? t(words(x.role)) : ""}</span></> }, { label: "Record", cell: x => t(words(x.entity)) }, { label: "Changed", cell: x => { const c = changes(x.before, x.after); return c.length ? <ul className="text-xs">{c.map(k => <li key={k} className="[overflow-wrap:anywhere]"><b>{t(words(k))}</b>: {x.before && k in x.before ? t("{a} to ", { a: text(x.before[k]) }) : ""}{text(x.after?.[k])}</li>)}</ul> : "—"; } }]} /> : <Empty>{t("No activity matches.")}</Empty>}<Pager path="/ims/activity" query={q} page={page} size={10} total={r.data.total} /></>}</section></>;
}
