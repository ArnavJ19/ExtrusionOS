import { RegisterTools } from "@/components/data/register-tools";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { SortHeader } from "@/components/modules/orchestration/list-controls";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { exceptionRegisterAction } from "@/lib/actions/orchestration";
import { floorText } from "@/lib/i18n/floor";
import { formatWeight } from "@/lib/utils/format";
import { departmentLabel } from "@/lib/workflow/orchestration";
import { DEPARTMENTS, EXCEPTION_CODES, EXCEPTION_SORTS, EXCEPTION_TITLES, EXCEPTION_VIEWS, EXCEPTION_VIEW_LABELS, SEVERITIES, affectedText, exceptionListSchema, isExceptionCode, pickOf
} from "@/lib/workflow/exception-register";

const at = (value: string | null | undefined) => (value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—");
const select = "mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const UUID = /^[0-9a-f-]{36}$/i;

// Phase 8: every exception record, 10 per page — server-side search, filters (state, type, severity, department,
// order) and sorting.
export default async function ExceptionsDatabasePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [q, context] = await Promise.all([searchParams, getSessionContext()]);
  if (context.dealerId || !hasRouteAccess("/orders/exceptions", context.role)) redirect("/dashboard");
  const t = floorText("en");
  const view = pickOf(EXCEPTION_VIEWS, q.view, "open");
  const page = Math.min(Math.max(Number.parseInt(q.page ?? "1", 10) || 1, 1), 100000);
  const search = (q.q ?? "").trim().slice(0, 80);
  const sort = pickOf(EXCEPTION_SORTS, q.sort, "opened_at");
  const direction = q.dir === "asc" || q.dir === "desc" ? q.dir : sort === "exception_number" || sort === "due_at" ? "asc" : "desc";
  const code = isExceptionCode(q.code) ? q.code : undefined;
  const severity = q.severity && (SEVERITIES as readonly string[]).includes(q.severity) ? pickOf(SEVERITIES, q.severity, "high") : undefined;
  const department = q.department && (DEPARTMENTS as readonly string[]).includes(q.department) ? pickOf(DEPARTMENTS, q.department, "sales") : undefined;
  const orderId = q.order_id && UUID.test(q.order_id) ? q.order_id : undefined;
  const result = await exceptionRegisterAction({ command: "list", view, page, sort, direction, ...(search ? { search } : {}), ...(code ? { code } : {}), ...(severity ? { severity } : {}),
    ...(department ? { department } : {}), ...(orderId ? { order_id: orderId } : {}) });
  const parsed = result.success ? exceptionListSchema.safeParse(result.data) : null;
  const list = parsed?.success ? parsed.data : null;
  const href = (next: { view?: string; page?: number; sort?: string; dir?: string }) => {
    const p = new URLSearchParams({ view: next.view ?? view });
    if (search) p.set("q", search);
    if (code) p.set("code", code);
    if (severity) p.set("severity", severity);
    if (department) p.set("department", department);
    if (orderId) p.set("order_id", orderId);
    p.set("sort", next.sort ?? sort); p.set("dir", next.dir ?? direction);
    if (next.page && next.page > 1) p.set("page", String(next.page));
    return `?${p.toString()}`;
  };
  return (
    <div className="space-y-5">
      <PageHeader title="Exceptions database" backHref="/orders/exceptions" backLabel="Back to exceptions"
        description="Every exception record with its owner, severity, affected quantity and due time. Closed records keep how they were resolved." />
      <nav className="flex flex-wrap gap-2" aria-label="Exception states">
        {EXCEPTION_VIEWS.map(v => <Link key={v} href={href({ view: v })} aria-current={view === v ? "page" : undefined}
          className={`inline-flex min-h-11 items-center rounded-xl px-4 text-sm font-bold ${view === v ? "bg-charcoal text-white" : "border border-slate-300 bg-white"}`}>{EXCEPTION_VIEW_LABELS[v]}</Link>)}
      </nav>
      <form method="get" className="grid gap-2 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
        <input type="hidden" name="view" value={view} /><input type="hidden" name="sort" value={sort} /><input type="hidden" name="dir" value={direction} />
        {orderId ? <input type="hidden" name="order_id" value={orderId} /> : null}
        <label className="text-sm font-semibold lg:col-span-2">Search<input type="search" name="q" maxLength={80} defaultValue={search} placeholder="Number, title, order" className={select} /></label>
        <label className="text-sm font-semibold">Type<select name="code" defaultValue={code ?? ""} className={select}><option value="">All types</option>
          {EXCEPTION_CODES.map(c => <option key={c} value={c}>{EXCEPTION_TITLES[c]}</option>)}</select></label>
        <label className="text-sm font-semibold">Severity<select name="severity" defaultValue={severity ?? ""} className={select}><option value="">All</option>
          {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}</select></label>
        <label className="text-sm font-semibold">Owner<select name="department" defaultValue={department ?? ""} className={select}><option value="">All departments</option>
          {DEPARTMENTS.map(d => <option key={d} value={d}>{departmentLabel(d)}</option>)}</select></label>
        <button type="submit" className="min-h-11 rounded-xl bg-charcoal px-4 text-sm font-bold text-white lg:col-start-5">Apply</button>
      </form>
      {!list ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{!result.success ? result.error : "The exception list could not be read."}</p>
        : list.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">No exception matches.</p> : (
        <RegisterTools><div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50"><tr>
              <SortHeader t={t} label="Exception" field="exception_number" sort={sort} direction={direction} href={(f, d) => href({ sort: f, dir: d })} />
              <SortHeader t={t} label="Severity" field="severity" sort={sort} direction={direction} href={(f, d) => href({ sort: f, dir: d })} />
              <th scope="col" className="px-3 py-2 font-bold">Owner · state</th>
              <SortHeader t={t} label="Affected" field="affected_kg" sort={sort} direction={direction} href={(f, d) => href({ sort: f, dir: d })} />
              <SortHeader t={t} label="Due" field="due_at" sort={sort} direction={direction} href={(f, d) => href({ sort: f, dir: d })} />
              <SortHeader t={t} label="Opened" field="opened_at" sort={sort} direction={direction} href={(f, d) => href({ sort: f, dir: d })} />
            </tr></thead>
            <tbody>{list.rows.map(r => (
              <tr key={r.id} className="border-t align-top">
                <td className="max-w-sm px-3 py-2"><Link className="font-semibold underline [overflow-wrap:anywhere]" href={`/orders/exceptions/${r.id}`}>{r.exception_number} · {r.title}</Link>
                  <div className="text-xs">{r.type}{r.order_number ? ` · order ${r.order_number}` : ""}</div></td>
                <td className="px-3 py-2">{r.severity}{r.escalation_level ? <div className="text-xs">level {r.escalation_level}</div> : null}</td>
                <td className="px-3 py-2">{departmentLabel(r.owner_department)}<div className="text-xs">{r.status}{r.source_missing_at ? " · needs a check" : ""}{r.approval_status !== "not_required" ? ` · approval ${r.approval_status.replace(/_/g, " ")}` : ""}</div></td>
                <td className="px-3 py-2">{affectedText(r, formatWeight) || "—"}</td>
                <td className={`px-3 py-2 ${r.overdue ? "font-bold text-red-800" : ""}`}>{at(r.due_at)}</td>
                <td className="px-3 py-2">{at(r.opened_at)}{r.resolved_at ? <div className="text-xs">closed {at(r.resolved_at)}</div> : null}</td>
              </tr>))}</tbody>
          </table>
        </div></RegisterTools>
      )}
      {list && list.total > list.page_size ? <nav className="flex justify-between text-sm font-semibold" aria-label="Pages">
        {page > 1 ? <Link href={href({ page: page - 1 })}>Previous</Link> : <span />}<span>Page {page} of {Math.ceil(list.total / list.page_size)}</span>
        {page * list.page_size < list.total ? <Link href={href({ page: page + 1 })}>Next</Link> : <span />}</nav> : null}
    </div>
  );
}
