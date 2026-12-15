import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { AttentionPanel } from "@/components/modules/workspaces/attention-panel";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { workspaceAction } from "@/lib/actions/workspaces";
import { WORKSPACE_BY_KEY, WORKSPACE_KEYS, attentionSchema, mineSchema, workspacesForRole, type WorkspaceKey } from "@/lib/workspaces/catalog";
import { STATIONS } from "@/lib/floor/shop-floor";

const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";

// Phase 13 §40–41: one workspace — the next action, the six questions, and only the tools this work needs.
// Destinations are filtered by route access; the database rechecks the role for every count.
export default async function WorkspacePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!(WORKSPACE_KEYS as readonly string[]).includes(key)) notFound();
  const workspace = WORKSPACE_BY_KEY[key as WorkspaceKey];
  const context = await getSessionContext();
  if (workspace.surface === "portal") redirect(workspace.destinations[0].href);
  if (context.dealerId || !workspace.roles.includes(context.role)) redirect("/workspace");
  const [result, mine] = await Promise.all([workspaceAction({ command: "attention", workspace: workspace.key }), workspaceAction({ command: "mine" })]);
  const data = result.success ? attentionSchema.safeParse(result.data).data : undefined;
  const assigned = mine.success ? mineSchema.safeParse(mine.data).data?.assigned ?? [] : [];
  const others = workspacesForRole(context.role).filter((w) => w.key !== workspace.key && (assigned.includes(w.key) || w.defaultFor.includes(context.role) || ["owner", "admin"].includes(context.role)));
  const tools = workspace.destinations.filter((d) => hasRouteAccess(d.href.split("?")[0], context.role));
  const station = workspace.station && (STATIONS as readonly string[]).includes(workspace.station) ? workspace.station : null;
  return <div className="space-y-5">
    <PageHeader title={`${workspace.label} workspace`} description={workspace.purpose}
      actions={others.length ? <details className="relative"><summary className="cursor-pointer rounded-xl border bg-white px-3 py-2 text-sm font-semibold">Switch workspace</summary>
        <ul className="absolute right-0 z-10 mt-1 max-h-80 w-64 overflow-auto rounded-xl border bg-white p-1 shadow-lg">{others.map((w) => <li key={w.key}>
          <Link className="block rounded-lg px-3 py-2 text-sm hover:bg-slate-100" href={`/workspace/${w.key}`}>{w.label}</Link></li>)}</ul></details> : null} />
    {station ? <Link href={`/floor/${station}`} className="flex min-h-14 items-center justify-center rounded-2xl bg-orange px-4 text-lg font-black text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Open the {station.replace("_", " ")} station</Link> : null}
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>This workspace could not be read. Refresh and retry.</p> : <AttentionPanel data={data} />}
    {tools.length ? <section aria-labelledby="ws-tools" className="space-y-2">
      <h2 id="ws-tools" className="text-lg font-bold">Tools for this work</h2>
      <ul className="flex flex-wrap gap-2">{tools.map((d) => <li key={d.href}><Link href={d.href} className="inline-flex min-h-11 items-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold hover:border-orange/60">{d.label}</Link></li>)}</ul>
      <p className="text-xs text-slate-500">Everything else stays in the menu and in search.</p>
    </section> : null}
  </div>;
}
