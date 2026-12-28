import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { LiveRefresh } from "@/components/modules/intelligence/live";
import { CommandForm } from "@/components/modules/orchestration/delivery-closure-forms";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { exceptionRegisterAction } from "@/lib/actions/orchestration";
import { formatWeight } from "@/lib/utils/format";
import { departmentLabel } from "@/lib/workflow/orchestration";
import { EVENT_LABELS, SEVERITY_STYLE, affectedText, exceptionDetailSchema } from "@/lib/workflow/exception-register";
import { RecordHistory } from "@/components/modules/shared/record-history";

const at = (value: string | null | undefined) => (value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—");

// Phase 8: one exception record — what happened, who owns it, what has to be done and approved, by when, how it
// escalates and everything recorded on it. It closes from its source records; people acknowledge and record actions.
export default async function ExceptionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, context] = await Promise.all([params, getSessionContext()]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  if (context.dealerId || !hasRouteAccess("/orders/exceptions", context.role)) redirect("/dashboard");
  const result = await exceptionRegisterAction({ command: "get", id });
  const parsed = result.success ? exceptionDetailSchema.safeParse(result.data) : null;
  if (!result.success || !parsed?.success) {
    return <div className="space-y-4"><PageHeader title="Exception" backHref="/orders/exceptions" backLabel="Back to exceptions" />
      <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{!result.success ? result.error : "The exception could not be read."}</p></div>;
  }
  const e = parsed.data;
  const open = e.status === "open" || e.status === "acknowledged";
  const affected = affectedText(e, formatWeight);
  return (
    <div className="space-y-5">
      <PageHeader title={`${e.exception_number} · ${e.title}`} backHref="/orders/exceptions" backLabel="Back to exceptions"
        description={`${e.type} · ${e.severity} severity · owner ${departmentLabel(e.owner_department)} · ${e.status}${e.cycle > 1 ? ` · occurrence ${e.cycle}` : ""}`}
        actions={<div className="flex flex-wrap gap-2"><LiveRefresh name="exception-detail" tables={["olo_exceptions"]} />
          {e.source_link ? <Link href={e.source_link} className="rounded-xl bg-charcoal px-4 py-3 text-sm font-bold text-white">Open the source record</Link> : null}
          {e.order_id ? <Link href={`/orders/${e.order_id}/lifecycle`} className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">Order lifecycle</Link> : null}</div>} />
      <section className={`rounded-2xl border p-4 ${SEVERITY_STYLE[e.severity]}`}>
        <p className="font-semibold [overflow-wrap:anywhere]">{e.summary}</p>
        {e.source_missing_at && open ? <p className="mt-2 text-sm font-bold">The source record no longer shows this exception (since {at(e.source_missing_at)}), but no resolution was recorded. Check the record; factory management closes it with a reason if it is truly resolved.</p> : null}
        {!open ? <p className="mt-2 text-sm font-bold [overflow-wrap:anywhere]">{e.status === "withdrawn" ? "Withdrawn" : "Resolved"} {at(e.resolved_at)}: {e.resolution}{e.resolved_by_name ? ` (${e.resolved_by_name})` : ""}</p> : null}
      </section>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[["Affected", affected || "—", [e.order_number ? `Order ${e.order_number}` : null, e.job_number ? `job ${e.job_number}` : null, e.dispatch_number ? `dispatch ${e.dispatch_number}` : null].filter(Boolean).join(" · ")],
          ["Due", at(e.due_at), e.overdue ? "Overdue" : `Opened ${at(e.opened_at)}`],
          ["Approval", e.approval_status.replace(/_/g, " "), e.approval],
          ["Escalation", e.escalation_level ? `Level ${e.escalation_level}` : "Not escalated", e.catalogue.escalation]].map(([k, v, sub]) =>
          <div key={k} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3"><p className="text-xs font-bold uppercase text-slate-500">{k}</p><p className="font-bold [overflow-wrap:anywhere]">{v}</p>
            {sub ? <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">{sub}</p> : null}</div>)}
      </section>
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-bold">Action plan</h2>
          <p className="mt-1 text-sm [overflow-wrap:anywhere]">{e.action_plan}</p>
          <h3 className="mt-3 text-sm font-bold uppercase tracking-wide text-slate-500">Closes when</h3>
          <p className="text-sm [overflow-wrap:anywhere]">{e.catalogue.resolution}</p>
          <h3 className="mt-3 text-sm font-bold uppercase tracking-wide text-slate-500">Also told</h3>
          <p className="text-sm">{e.catalogue.inform_departments.length ? e.catalogue.inform_departments.map(d => departmentLabel(d)).join(", ") : "—"}</p>
          {e.task_id ? <p className="mt-3 text-sm">Carried by a workflow task: <Link className="font-semibold underline" href="/tasks/orchestration?view=all">open the task inbox</Link>.</p> : null}
        </div>
        <div className="space-y-3">
          {e.can_acknowledge ? <CommandForm area="exception" command="acknowledge" fixed={{ id }} title="Acknowledge" submitLabel="Acknowledge" done="Acknowledged."
            help="Tells the others your department has taken it up. It does not close the exception."
            fields={[{ name: "note", label: "Note", type: "textarea", minLength: 5, maxLength: 1000 }]} /> : null}
          {e.can_note ? <CommandForm area="exception" command="note" fixed={{ id }} title="Record an action" submitLabel="Record" collapsed done="Recorded."
            fields={[{ name: "note", label: "What was done", type: "textarea", required: true, minLength: 5, maxLength: 1000 }]} /> : null}
          {e.can_close_unverified ? <CommandForm area="exception" command="close_unverified" fixed={{ id }} title="Close after a check" submitLabel="Close the exception" collapsed danger done="Closed."
            help="Only for a record whose source no longer shows it. Write what you checked and why it is resolved."
            fields={[{ name: "note", label: "What was checked", type: "textarea", required: true, minLength: 20, maxLength: 1000 }]} /> : null}
          {open && !e.can_note ? <p className="rounded-2xl border border-slate-200 bg-white p-3 text-sm">The owning department, its supervisor and factory management act on this exception.</p> : null}
        </div>
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-bold">History</h2>
        <ol className="mt-2 space-y-2 border-l border-slate-200 pl-4 text-sm">{e.events.map((ev, n) => <li key={`${ev.created_at}-${n}`}>
          <p className="font-semibold">{EVENT_LABELS[ev.action] ?? ev.action}</p>{ev.note ? <p className="[overflow-wrap:anywhere]">{ev.note}</p> : null}
          <p className="text-xs text-slate-500">{at(ev.created_at)} · {ev.actor_name}</p></li>)}</ol>
        {e.history.length ? <p className="mt-3 text-sm">Earlier occurrences: {e.history.map((h, n) => <span key={h.id}>{n ? ", " : ""}<Link className="underline" href={`/orders/exceptions/${h.id}`}>{h.exception_number}</Link> ({h.status})</span>)}</p> : null}
      </section>
      <RecordHistory type="order_exception" id={id} />
    </div>
  );
}
