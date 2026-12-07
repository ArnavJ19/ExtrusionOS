import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { LiveRefresh } from "@/components/modules/intelligence/live";
import { CommandForm } from "@/components/modules/orchestration/delivery-closure-forms";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { exceptionRegisterAction } from "@/lib/actions/orchestration";
import { formatWeight } from "@/lib/utils/format";
import { departmentLabel } from "@/lib/workflow/orchestration";
import { DEPARTMENTS, SEVERITIES, SEVERITY_STYLE, affectedText, exceptionBoardSchema, pickOf, type ExceptionRow } from "@/lib/workflow/exception-register";

const at = (value: string | null | undefined) => (value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—");
const SEVERITY_LABELS: Record<(typeof SEVERITIES)[number], string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

function Card({ row }: { row: ExceptionRow }) {
  const affected = affectedText(row, formatWeight);
  return (
    <li className={`rounded-xl border p-3 text-sm ${SEVERITY_STYLE[row.severity]}`}>
      <Link className="font-semibold underline [overflow-wrap:anywhere]" href={`/orders/exceptions/${row.id}`}>{row.exception_number} · {row.title}</Link>
      <p className="text-xs">{row.type} · owner {departmentLabel(row.owner_department)}{affected ? ` · ${affected}` : ""}</p>
      <p className="text-xs">{row.overdue ? "Overdue since " : "Due "}{at(row.due_at)}{row.escalation_level ? ` · escalated to level ${row.escalation_level}` : ""}
        {row.status === "acknowledged" ? ` · acknowledged by ${row.acknowledged_by_name ?? "staff"}` : " · not acknowledged"}{row.source_missing_at ? " · needs a check" : ""}</p>
      {row.order_number ? <p className="text-xs">Order {row.order_number}{row.job_number ? ` · job ${row.job_number}` : ""}{row.dispatch_number ? ` · dispatch ${row.dispatch_number}` : ""}</p> : null}
    </li>
  );
}

// Phase 8: the exception register (directive section 37) — what needs attention now, grouped by severity, 10 per group.
// Records open and close from the business records; the full list is on the database page.
export default async function ExceptionsOverviewPage({ searchParams }: { searchParams: Promise<{ department?: string }> }) {
  const [q, context] = await Promise.all([searchParams, getSessionContext()]);
  if (context.dealerId || !hasRouteAccess("/orders/exceptions", context.role)) redirect("/dashboard");
  const department = q.department && (DEPARTMENTS as readonly string[]).includes(q.department) ? pickOf(DEPARTMENTS, q.department, "sales") : undefined;
  const result = await exceptionRegisterAction({ command: "board", ...(department ? { department } : {}) });
  const parsed = result.success ? exceptionBoardSchema.safeParse(result.data) : null;
  const board = parsed?.success ? parsed.data : null;
  const counts = board?.counts;
  return (
    <div className="space-y-5">
      <PageHeader title="Exceptions" backHref="/orders/lifecycle" backLabel="Back to the command centre"
        description="Every abnormal situation from PO mismatch to short closure, with its owner, severity, affected records and quantities, action plan, due time, required approval and escalation. A record closes only when its own resolution is on record."
        actions={<div className="flex flex-wrap gap-2"><LiveRefresh name="exception-register" tables={["olo_exceptions"]} />
          <Link href="/orders/exceptions/database" className="rounded-xl bg-charcoal px-4 py-3 text-sm font-bold text-white">View database</Link></div>} />
      {!board ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{!result.success ? result.error : "The exception register could not be read."}</p> : <>
        <section aria-label="Counts" className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          {([["Open", counts!.open, "open"], ["Critical", counts!.critical, "open"], ["High", counts!.high, "open"], ["Overdue", counts!.overdue, "overdue"], ["Escalated", counts!.escalated, "escalated"],
            ["Not acknowledged", counts!.unacknowledged, "open"], ["Needs a check", counts!.needs_check, "needs_check"], ["Closed in 7 days", counts!.resolved_7d, "closed"]] as const).map(([label, n, view]) =>
            <Link key={label} href={`/orders/exceptions/database?view=${view}`} className="rounded-2xl border border-slate-200 bg-white p-3"><p className="text-xs font-bold uppercase text-slate-500">{label}</p><p className="text-2xl font-bold">{n}</p></Link>)}
        </section>
        <nav className="flex flex-wrap gap-2" aria-label="Owner department">
          <Link href="/orders/exceptions" aria-current={!department ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-xl px-4 text-sm font-bold ${!department ? "bg-charcoal text-white" : "border border-slate-300 bg-white"}`}>All departments</Link>
          {Object.entries(board.departments).sort((a, b) => b[1] - a[1]).map(([d, n]) => <Link key={d} href={`/orders/exceptions?department=${d}`} aria-current={department === d ? "page" : undefined}
            className={`inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-bold ${department === d ? "bg-charcoal text-white" : "border border-slate-300 bg-white"}`}>{departmentLabel(d)}<span className="rounded-full bg-slate-100 px-2 text-xs text-slate-800">{n}</span></Link>)}
        </nav>
        {counts!.open === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">No open exception{department ? ` for ${departmentLabel(department)}` : ""}.</p> : (
          <div className="grid gap-4 lg:grid-cols-2">
            {SEVERITIES.map(sev => board.groups[sev].length ? (
              <section key={sev} className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-bold">{SEVERITY_LABELS[sev]} · {counts![sev]}</h2>
                  {counts![sev] > board.groups[sev].length ? <Link className="text-sm font-bold underline" href={`/orders/exceptions/database?view=open&severity=${sev}`}>All {counts![sev]}</Link> : null}</div>
                <ul className="mt-2 space-y-2">{board.groups[sev].map(r => <Card key={r.id} row={r} />)}</ul>
              </section>) : null)}
          </div>)}
        {board.can_refresh ? <CommandForm area="exception" command="refresh" title="Re-check every exception now" submitLabel="Re-check now" collapsed fields={[]}
          help="The register is kept up to date as records change and every hour. Re-check reads every source again." done="Every exception was checked against its records." /> : null}
      </>}
    </div>
  );
}
