import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { OvenWorkspace } from "@/components/modules/intelligence/die-oven";
import { RecipeWorkspace } from "@/components/modules/intelligence/press-recipes";
import { ToolingWorkspace } from "@/components/modules/intelligence/press-tooling";
import { getSessionContext } from "@/lib/auth";
import { loadOptions } from "@/lib/intelligence/options";
import { OVEN_OPERATORS, PRESS_PLANNING_MANAGERS, PRESS_PLANNING_ROLES } from "@/lib/intelligence/press-planning";

const tabs = { recipes: "Process recipes", tools: "Press tooling", oven: "Die oven" } as const;
type Tab = keyof typeof tabs;

export default async function PressPlanningPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(PRESS_PLANNING_ROLES as readonly string[]).includes(context.role)) redirect("/dashboard");
  const requested = (await searchParams).tab;
  const tab: Tab = requested === "tools" || requested === "oven" ? requested : "recipes";
  const canManage = (PRESS_PLANNING_MANAGERS as readonly string[]).includes(context.role);
  const canScan = (OVEN_OPERATORS as readonly string[]).includes(context.role);
  const lists = tab === "oven" ? null : await loadOptions(tab === "recipes" ? ["profiles", "presses"] : ["presses"]);
  return <div className="space-y-5">
    <PageHeader title="Press planning" actions={<Link href="/production/schedule" className="text-sm font-bold underline">Production schedule</Link>} />
    <nav aria-label="Press planning" className="flex flex-wrap gap-2">
      {Object.entries(tabs).map(([key, label]) => <Link key={key} href={`/production/press-planning?tab=${key}`}
        aria-current={tab === key ? "page" : undefined}
        className={`rounded-xl border px-3 py-2 text-sm font-bold ${tab === key ? "border-neutral-900 bg-neutral-900 text-white" : "bg-white"}`}>{label}</Link>)}
    </nav>
    {tab === "recipes" && lists && <RecipeWorkspace profiles={lists.profiles} presses={lists.presses} canManage={canManage} />}
    {tab === "tools" && lists && <ToolingWorkspace presses={lists.presses} canManage={canManage} />}
    {tab === "oven" && <OvenWorkspace canScan={canScan} canManage={canManage} />}
  </div>;
}
