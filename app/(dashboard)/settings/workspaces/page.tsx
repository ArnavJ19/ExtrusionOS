import { labelize } from "@/types/app";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { WorkspaceAssignForm } from "@/components/modules/workspaces/assign-form";
import { getSessionContext } from "@/lib/auth";
import { workspaceAction } from "@/lib/actions/workspaces";
import { WORKSPACE_ADMINS, WORKSPACE_BY_KEY, WORKSPACES, assignmentsSchema, defaultWorkspace } from "@/lib/workspaces/catalog";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";

// Phase 13 §41: the owner or admin gives a person the workspace of the work they actually do (furnace, saw, tool room...),
// so a broad role does not show every screen of its department. Assignment adds no permission and is audited.
export default async function WorkspaceAssignmentsPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(WORKSPACE_ADMINS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const search = (params.q ?? "").slice(0, 80);
  const result = await workspaceAction({ command: "assignments", page, search: search || undefined });
  const data = result.success ? assignmentsSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (p: number) => `/settings/workspaces?${new URLSearchParams({ ...(search ? { q: search } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
  return <div className="space-y-5">
    <PageHeader title="Workspaces" description="Give each person the workspace of the work they do. Their menu and every permission stay as their role allows."
      backHref="/settings" backLabel="Settings" density="compact" />
    <form className="flex flex-wrap gap-2" role="search"><label className="sr-only" htmlFor="ws-q">Search people</label>
      <input id="ws-q" name="q" defaultValue={search} placeholder="Name or role" className="min-h-11 w-64 max-w-full rounded-xl border px-3" />
      <button className="min-h-11 rounded-xl border bg-white px-4 font-semibold">Search</button></form>
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>People could not be read. Refresh and retry.</p> : data.rows.length === 0
      ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No active person matches.</p>
      : <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"><table className="table-cards w-full min-w-[640px] text-sm">
        <thead className="bg-slate-50 text-left"><tr><th scope="col" className="p-3">Person</th><th scope="col" className="p-3">Role</th><th scope="col" className="p-3">Workspace</th><th scope="col" className="p-3">Change</th></tr></thead>
        <tbody>{data.rows.map((r) => {
          const fallback = defaultWorkspace(r.role);
          const options = WORKSPACES.filter((w) => w.surface === "app" && w.roles.includes(r.role)).map((w) => ({ key: w.key, label: w.label }));
          return <tr key={r.user_id} className="border-t align-top">
            <td className="p-3 font-semibold">{r.full_name ?? "Employee"}{r.department ? <span className="block text-xs font-normal text-slate-500">{r.department.replace(/_/g, " ")}</span> : null}</td>
            <td className="p-3"><span className="block text-xs font-normal text-slate-500 sm:hidden">Role</span>{labelize(r.role)}</td>
            <td className="p-3"><span className="block text-xs font-normal text-slate-500 sm:hidden">Workspace</span>{r.workspaces.length ? r.workspaces.map((k) => WORKSPACE_BY_KEY[k].label).join(", ") : <span className="text-slate-500">{fallback ? `${fallback.label} (role default)` : "None"}</span>}</td>
            <td className="p-3"><WorkspaceAssignForm userId={r.user_id} assigned={r.workspaces} options={options} /></td>
          </tr>;
        })}</tbody></table></div>}
    {data && data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm"><span>Page {page} of {pages}</span>
      <span className="flex gap-2">{page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href(page - 1)}>Previous</Link> : null}
        {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href(page + 1)}>Next</Link> : null}</span></nav> : null}
  </div>;
}
