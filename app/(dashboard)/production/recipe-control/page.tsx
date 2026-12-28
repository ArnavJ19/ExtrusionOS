import { RecordPicker } from "@/components/ui/record-picker";
import { machineIdentities } from "@/lib/data/record-reads";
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
  const machines = await machineIdentities(db, context.companyId).eq("is_active", true).order("machine_name").limit(100);
  const read = profile && machine ? await mesAction({ command: "recipe.deviations", profile_id: profile, machine_id: machine }) : null;
  const data = read?.success ? deviationDataSchema.safeParse(read.data).data : undefined;
  const draft = data?.revisions.find((r) => r.status === "draft");
  return <div className="space-y-5">
    <PageHeader title="Recipe control" description="Recipe scope, approved limits and how actual runs deviate from them." backHref="/production" backLabel="Production" />
    <form className="flex flex-wrap items-end gap-3">
      <div className="min-w-64 text-sm"><span className="form-label">Profile</span><RecordPicker kind="profile" label="Profile" name="profile" defaultValue={profile} /></div>
      <label className="min-w-44 text-sm"><span className="form-label">Press</span><select name="machine" className="form-input" defaultValue={machine ?? ""}>
        <option value="">Choose a press</option>{(machines.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.machine_name}</option>)}</select></label>
      <button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Show recipe</button>
    </form>
    {machines.error ? <p role="alert">Presses could not be loaded.</p> : null}
    {read && !read.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{read.error}</p> : null}
    {data ? <RecipeDeviationView analysis={analyseDeviations(data)} /> : null}
    {draft && MANAGERS.includes(context.role) ? <RecipeScopeForm revisionId={draft.id} settings={draft.settings} /> : null}
    {data && !draft ? <p className="text-sm text-slate-600">To set a scope or limits, draft a new revision from the press planning recipe card; approved revisions keep theirs.</p> : null}
  </div>;
}
