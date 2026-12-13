import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { AssignArea } from "@/components/modules/tasks/sop-coverage";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { sopCoverageAction } from "@/lib/actions/sop-coverage";
import { COVERAGE_STATUS_LABEL } from "@/lib/workflow/sop-coverage";

const TONE: Record<string, string> = { covered: "border-emerald-200 bg-emerald-50", instructions_only: "border-amber-200 bg-amber-50", draft: "border-slate-200 bg-slate-50", missing: "border-red-200 bg-red-50" };
const ORDER = ["missing", "draft", "instructions_only", "covered"] as const;

export default async function ProcedureCoveragePage() {
  const context = await getSessionContext();
  if (context.dealerId || !can(context.role, "read", "tasks")) redirect("/tasks");
  const result = await sopCoverageAction({ command: "coverage.list" });
  if (!result.success) return <div className="space-y-4"><PageHeader title="Procedure coverage" /><p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p></div>;
  const data = result.data;
  const counts = Object.fromEntries(ORDER.map(s => [s, data.areas.filter(a => a.status === s).length]));
  return (
    <div className="space-y-5">
      <PageHeader title="Procedure coverage" description="Which of the 36 factory departments have an approved, executable procedure. A missing procedure is written and approved by its business owner; none is invented here."
        actions={<Link className="text-sm font-bold underline" href="/tasks/procedures">Procedures</Link>} />
      <p className="text-sm text-slate-700">{counts.covered} covered · {counts.instructions_only} instructions only · {counts.draft} draft · {counts.missing} missing</p>
      {ORDER.map(status => {
        const areas = data.areas.filter(a => a.status === status);
        if (!areas.length) return null;
        return (
          <section key={status} className={`space-y-2 rounded-2xl border p-4 ${TONE[status]}`}>
            <h2 className="font-bold">{COVERAGE_STATUS_LABEL[status]} <span className="text-sm font-normal">({areas.length})</span></h2>
            <ul className="grid gap-2 text-sm sm:grid-cols-2">
              {areas.map(a => <li key={a.code} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                <p className="font-semibold">{a.label}</p>
                {a.procedures.length ? <ul className="mt-1 space-y-0.5">{a.procedures.map(p => <li key={p.id}><Link className="underline" href={`/tasks/procedures/${p.id}/versions`}>{p.title}</Link>
                  {" "}· {p.owner_name ?? "no owner"}{p.execution_plan ? "" : p.released ? " · needs execution rules" : " · not released"}{p.review_overdue ? " · review overdue" : ""}</li>)}</ul>
                  : <p className="text-xs text-slate-600">No procedure yet.</p>}
              </li>)}
            </ul>
          </section>
        );
      })}
      <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="font-bold">Procedures without a department ({data.unassigned.length})</h2>
        <AssignArea procedures={data.unassigned} areas={data.areas} />
      </section>
    </div>
  );
}
