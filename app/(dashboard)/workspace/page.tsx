import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { workspaceAction } from "@/lib/actions/workspaces";
import { defaultWorkspace, mineSchema, workspacesForRole } from "@/lib/workspaces/catalog";

// Phase 13 §41: "My workspace" opens the workspace the owner assigned to this person, else the role's default.
export default async function MyWorkspacePage() {
  const context = await getSessionContext();
  if (context.dealerId || context.role === "dealer_admin" || context.role === "dealer_staff") redirect("/portal/dashboard");
  const mine = await workspaceAction({ command: "mine" });
  const data = mine.success ? mineSchema.safeParse(mine.data).data : undefined;
  const target = data?.default ?? defaultWorkspace(context.role)?.key ?? null;
  if (target) redirect(`/workspace/${target}`);
  const open = workspacesForRole(context.role);
  return <div className="space-y-5">
    <PageHeader title="My workspace" description="No workspace is set for your role yet. Choose one below, or ask the owner to assign one to you." />
    {open.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No workspace is open to your role. Your work is listed on the <Link href="/dashboard" className="font-bold underline">dashboard</Link>.</p>
      : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{open.map((w) => <li key={w.key}><Link href={`/workspace/${w.key}`} className="block min-w-0 rounded-2xl border border-slate-200 bg-white p-4 hover:border-orange/60">
        <p className="font-black">{w.label}</p><p className="mt-1 text-sm text-slate-600">{w.purpose}</p></Link></li>)}</ul>}
  </div>;
}
