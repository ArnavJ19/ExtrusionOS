"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowRight, LayoutDashboard } from "lucide-react";
import {
  getCurrentModule,
  getIntraModuleNeighbors,
  getModulePageLabel,
  updateIntraModuleHistory,
  type IntraModuleHistory,
  type ModuleNavigationItem,
} from "@/lib/navigation/module-navigation";

export function ModuleNavigator({ items, workflowAreas = [] }: { items: ModuleNavigationItem[]; workflowAreas?: string[] }) {
  const pathname = usePathname();
  const currentModule = getCurrentModule(pathname, items);
  const [histories, setHistories] = useState<Record<string, IntraModuleHistory>>({});

  if (!currentModule) return null;

  const moduleHref = currentModule.item.href;
  let history = histories[moduleHref];
  if (!history || history.entries[history.currentIndex] !== pathname) {
    history = updateIntraModuleHistory(history, moduleHref, pathname);
    setHistories({ ...histories, [moduleHref]: history });
  }

  const navigation = getIntraModuleNeighbors(history);
  const pageLabel = getModulePageLabel(pathname, currentModule);
  const area = pathname.split("/")[1];
  const workflowDirectory = workflowAreas.includes(area) ? `/${area}/workflows` : null;

  return (
    <nav aria-label={`${currentModule.item.label} page navigation`} className="mb-4 flex items-center gap-1 lg:mb-5 lg:flex-wrap lg:gap-2 lg:rounded-2xl lg:border lg:border-neutral-200 lg:bg-white/80 lg:p-1.5 lg:shadow-sm lg:backdrop-blur">
      <Link href={currentModule.item.href} aria-label={`${currentModule.item.label} overview`} className="mr-auto flex min-h-11 min-w-0 items-center gap-2 rounded-xl pr-2 text-sm transition hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange lg:gap-2.5 lg:px-3">
        <LayoutDashboard aria-hidden="true" className="h-4 w-4 shrink-0 text-neutral-600" />
        <span className="block min-w-0 truncate lg:flex lg:flex-wrap lg:items-baseline lg:gap-x-2">
          <span className="font-bold text-neutral-950">{currentModule.item.label}</span>
          <span className="font-medium text-neutral-600"><span aria-hidden="true"> / </span>{pageLabel}</span>
        </span>
      </Link>
      {workflowDirectory && pathname !== workflowDirectory ? <Link href={workflowDirectory}
        className="inline-flex min-h-11 shrink-0 items-center rounded-xl px-2 text-sm font-semibold text-neutral-700 underline decoration-neutral-300 underline-offset-4 transition lg:px-3 lg:no-underline hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange">
        <span className="lg:hidden">Workflows</span>
        <span className="hidden lg:inline">{area === "dashboard" ? "Business workflows" : `${currentModule.item.label} workflows`}</span>
      </Link> : null}
      <HistoryLink direction="previous" href={navigation.previous} moduleLabel={currentModule.item.label} />
      <HistoryLink direction="next" href={navigation.next} moduleLabel={currentModule.item.label} />
    </nav>
  );
}

function HistoryLink({ direction, href, moduleLabel }: { direction: "previous" | "next"; href: string | null; moduleLabel: string }) {
  const isPrevious = direction === "previous";
  const label = isPrevious ? `Previous in ${moduleLabel}` : `Next in ${moduleLabel}`;
  const alignment = isPrevious ? "justify-center text-left lg:justify-start" : "justify-center text-right lg:justify-end";

  if (!href) return null;

  return (
    <Link href={href} title={label} className={`group flex min-h-11 min-w-11 max-w-full shrink-0 items-center gap-2.5 rounded-xl px-3 py-1 transition lg:min-w-0 lg:shrink hover:bg-neutral-950 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange ${alignment}`}>
      {isPrevious ? <ArrowLeft className="h-4 w-4 shrink-0 transition group-hover:-translate-x-0.5" /> : null}
      <span className="sr-only lg:not-sr-only lg:min-w-0">
        <span className="block text-xs font-medium text-neutral-600 group-hover:text-neutral-300">{label}</span>
        <span className="block truncate text-sm font-bold">{shortPath(href)}</span>
      </span>
      {!isPrevious ? <ArrowRight className="h-4 w-4 shrink-0 transition group-hover:translate-x-0.5" /> : null}
    </Link>
  );
}

function shortPath(href: string) {
  const segment = href.split("/").filter(Boolean).at(-1) ?? "Overview";
  if (segment.length > 18 || /\d/.test(segment)) return "Previous page";
  return segment.replaceAll("-", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}
