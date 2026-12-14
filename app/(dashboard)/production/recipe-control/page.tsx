import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { RecipeDeviationView, RecipeScopeForm } from "@/components/modules/production/mes";
import { getSessionContext } from "@/lib/auth";
import { mesAction } from "@/lib/actions/mes";
import { analyseDeviations, deviationDataSchema } from "@/lib/production/recipe-deviation";
import { createClient } from "@/lib/supabase/server";

const READERS = ["owner", "admin", "factory_manager", "production_manager", "production", "quality", "inventory_manager", "maintenance"];
const MANAGERS = ["owner", "admin", "factory_manager", "production_manager"];

export default async function RecipeControlPage({ searchParams }: { searchParams: Promise<{ profile?: string; machine?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !READERS.includes(context.role)) redirect("/production");
  const sp = await searchParams;
  const profile = z.string().guid().safeParse(sp.profile).data;
  const machine = z.string().guid().safeParse(sp.machine).data;
  const db = await createClient();
  const [profiles, machines] = await Promise.all([
    db.from("aluminium_profiles").select("id,profile_code,profile_name").eq("company_id", context.companyId).order("profile_code").limit(500),
    db.from("machines").select("id,machine_name").eq("company_id", context.companyId).eq("is_active", true).order("machine_name").limit(100),
  ]);
  const read = profile && machine ? await mesAction({ command: "recipe.deviations", profile_id: profile, machine_id: machine }) : null;
  const data = read?.success ? deviationDataSchema.safeParse(read.data).data : undefined;
  const draft = data?.revisions.find((r) => r.status === "draft");
  return <div className="space-y-5">
    <PageHeader title="Recipe control" description="Recipe scope, approved limits and how actual runs deviate from them." backHref="/production" backLabel="Production" />
    <form className="flex flex-wrap items-end gap-3">
      <label className="min-w-56 text-sm"><span className="form-label">Profile</span><select name="profile" className="form-input" defaultValue={profile ?? ""}>
        <option value="">Choose a profile</option>{(profiles.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.profile_code} {p.profile_name}</option>)}</select></label>
      <label className="min-w-44 text-sm"><span className="form-label">Press</span><select name="machine" className="form-input" defaultValue={machine ?? ""}>
        <option value="">Choose a press</option>{(machines.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.machine_name}</option>)}</select></label>
      <button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Show recipe</button>
    </form>
    {profiles.error || machines.error ? <p role="alert">Profiles or presses could not be loaded.</p> : null}
    {read && !read.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{read.error}</p> : null}
    {data ? <RecipeDeviationView analysis={analyseDeviations(data)} /> : null}
    {draft && MANAGERS.includes(context.role) ? <RecipeScopeForm revisionId={draft.id} settings={draft.settings} /> : null}
    {data && !draft ? <p className="text-sm text-slate-600">To set a scope or limits, draft a new revision from the press planning recipe card; approved revisions keep theirs.</p> : null}
  </div>;
}
