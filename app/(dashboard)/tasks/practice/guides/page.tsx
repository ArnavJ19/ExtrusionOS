import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { ROLE_GUIDES_PATH, roleGuideFor, roleGuides } from "@/lib/training/role-guides";
import { GuidePrint } from "./guide-print";
import styles from "./guide.module.css";

export default async function RoleGuidesPage({ searchParams }: { searchParams: Promise<{ guide?: string }> }) {
  const context = await getSessionContext();
  const { guide: requested } = await searchParams;
  const { key, choices, guide } = roleGuideFor(context.role, requested);
  const canOpenWorkflow = hasRouteAccess(guide.href, context.role) && (key !== "dealer" || Boolean(context.dealerId));

  return <div className="mx-auto max-w-3xl space-y-4">
    <div className="print:hidden"><PageHeader title="Role quick guides" backHref="/tasks/practice" backLabel="Practice workspace"
      actions={<GuidePrint />} /></div>
    {choices.length > 1 ? <nav aria-label="Choose a role guide" className="flex flex-wrap gap-2 print:hidden">
      {choices.map(choice => <Link key={choice} href={`${ROLE_GUIDES_PATH}?guide=${choice}`} aria-current={key === choice ? "page" : undefined}
        className="inline-flex min-h-10 items-center rounded-lg border border-slate-300 px-3 text-sm font-semibold aria-[current=page]:border-orange aria-[current=page]:bg-orange/10">
        {roleGuides[choice].title}
      </Link>)}
    </nav> : null}
    <article className={`${styles.sheet} space-y-5 rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 sm:p-7`}>
      <h2 className="text-xl font-bold">{guide.title}</h2>
      <ol className="list-decimal space-y-3 pl-6 leading-relaxed">
        {guide.steps.map(step => <li key={step} className="pl-1">{step}</li>)}
      </ol>
      <p className="border-t border-slate-200 pt-4 font-semibold">{guide.check}</p>
    </article>
    {canOpenWorkflow ? <Link href={guide.href} className="inline-flex min-h-10 items-center text-sm font-semibold text-orange hover:underline print:hidden">Open workflow</Link> : null}
  </div>;
}
