import type {ReactNode} from "react";
import {getSessionContext} from "@/lib/auth";
import {OperationalWorkLinks} from "@/components/modules/shared/operational-work-links";
import Link from "next/link";
import {canReadCoordination} from "@/lib/workflow/coordination";
import {canReadControl} from "@/lib/workflow/operations-control";
import {canReadAssurance} from "@/lib/workflow/assurance";
import {canReadLifecycle} from "@/lib/workflow/lifecycle";
import {canReadImprovement} from "@/lib/workflow/improvement";
import {canReadExecution} from "@/lib/workflow/execution";
import {canReadCommercial} from "@/lib/workflow/commercial";
import {canReadSpecialist} from "@/lib/workflow/specialist";
const areas = [
  { href: "/tasks/coordination", label: "Daily coordination and responsibility", allowed: canReadCoordination },
  { href: "/tasks/control", label: "Operational controls", allowed: canReadControl },
  { href: "/tasks/assurance", label: "Assurance", allowed: canReadAssurance },
  { href: "/tasks/lifecycle", label: "Order lifecycle", allowed: canReadLifecycle },
  { href: "/tasks/improvement", label: "Continuous improvement", allowed: canReadImprovement },
  { href: "/tasks/execution", label: "Execution planning", allowed: canReadExecution },
  { href: "/tasks/commercial", label: "Commercial and planning", allowed: canReadCommercial },
  { href: "/tasks/specialist", label: "Specialist workflows", allowed: canReadSpecialist }
] as const;

export default async function TasksLayout({ children }: { children: ReactNode }) {
  const context = await getSessionContext();
  const links = context.dealerId ? [] : areas.filter((area) => area.allowed(context.role));
  return <>
    {links.length ? <nav aria-label="Task areas" className="mb-3 flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
      {links.map((area) => <Link key={area.href} href={area.href} className="inline-flex min-h-10 shrink-0 items-center rounded-xl border border-neutral-200 bg-white px-3 text-sm font-semibold text-neutral-800 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange">{area.label}</Link>)}
    </nav> : null}
    {children}
    <div className="mt-6"><OperationalWorkLinks area="tasks" role={context.role} dealer={!!context.dealerId} /></div>
  </>;
}
