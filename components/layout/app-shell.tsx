import Image from "next/image";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Bell } from "lucide-react";
import { GlobalFind } from "@/components/search/global-find";
import { DensityControl } from "./density-control";
import { SuggestImprovementLink } from "@/components/layout/suggest-improvement";
import { canUseImprovementAction } from "@/lib/workflow/improvement";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { LogoutButton } from "./logout-button";
import { ModuleNavigator } from "./module-navigator";
import { SidebarFrame, SidebarShortcuts, SidebarToggle } from "./sidebar-frame";
import { SIDEBAR_COOKIE, sidebarCollapsed } from "@/lib/preferences/sidebar";
import { TaskNavigation } from "./task-navigation";
import { WorkspaceShortcuts } from "./workspace-shortcuts";
import { canOpenDestination } from "@/lib/auth/module-access";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { can, type Resource } from "@/lib/auth/permissions";
import { buildTaskNavigation } from "@/lib/navigation/task-navigation";
import { APP_DESTINATIONS } from "@/lib/navigation/app-destinations";
import { accessibleBusinessWorkflows } from "@/lib/navigation/hub-permissions";
import { NavVisitBeacon } from "./nav-visit-beacon";
import { RecentScopeProvider } from "@/components/ui/recent-scope";
import { WedgeScanner } from "@/components/ui/wedge-scanner";

const createShortcuts = [
  { href: "/orders/new", label: "Create order", resource: "orders" },
  { href: "/quotes/new", label: "Create quotation", resource: "quotes" },
  { href: "/customers/new", label: "Add customer", resource: "customers" },
  { href: "/production/new", label: "Plan production job", resource: "production" },
  { href: "/dispatches/new", label: "Prepare dispatch", resource: "dispatches" },
  { href: "/quality/new", label: "Record inspection", resource: "quality" },
] satisfies { href: string; label: string; resource: Resource }[];

export async function AppShell({ children }: { children: React.ReactNode }) {
  const context = await getSessionContext();
  if (!context.companyId) redirect("/onboarding");
  const supabase = await createClient();
  const [notificationResult, taskResult, featureFlags, layoutResult] = await Promise.all([
    supabase.rpc("get_unread_notification_count"),
    supabase.from("tasks").select("id", { count: "exact", head: true }).eq("company_id", context.companyId).in("status", ["open", "in_progress"]).or(`assigned_to.eq.${context.userId},assigned_to.is.null`),
    getFeatureFlagsForCompany(supabase, context.companyId),
    // AP-042: the role navigation an admin approved; without one (or before the upgrade) the standard list is used.
    supabase.rpc("ap_navigation", { p_command: "layout", p_payload: {} })
  ]);
  const approvedItems = Array.isArray(layoutResult.data?.items) ? (layoutResult.data.items as unknown[]).filter((item): item is string => typeof item === "string") : null;
  const notificationCount = Number(notificationResult.data ?? 0);
  const taskCount = taskResult.count ?? 0;
  const navigation = buildTaskNavigation({
    items: [...APP_DESTINATIONS],
    role: context.role,
    featureFlags,
    // The page itself must let the person in too, or the entry only leads back to the Dashboard.
    hasRouteAccess: canOpenDestination,
    isFeatureEnabled,
    primaryLimit: 4,
    approvedItems
  });
  const visibleDestinations = [...navigation.primary, ...navigation.more.flatMap((group) => group.items)];
  const moduleNavigation = visibleDestinations.map(({ href, label, aliases }) => ({ href, label, aliases }));
  const shortcuts = createShortcuts.filter(item => hasRouteAccess(item.href, context.role) && can(context.role, "create", item.resource));
  const workflowAreas = [...new Set(accessibleBusinessWorkflows(context.role).map(workflow => workflow.area))];

  const collapsed = sidebarCollapsed((await cookies()).get(SIDEBAR_COOKIE)?.value);

  return (
    <SidebarFrame initialCollapsed={collapsed}>
      <aside id="app-sidebar" className="fixed bottom-0 left-0 right-0 z-30 border-t border-neutral-200 bg-[#f3f3f4]/95 px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] backdrop-blur-xl lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:border-r lg:border-t-0 lg:px-3 lg:py-4">
        <Link href="/dashboard" aria-label="Omalco Extrusion home" className="hidden items-center justify-center rounded-3xl border border-black/[0.04] bg-white/70 px-5 py-5 shadow-sm lg:flex lg:group-data-[sidebar=collapsed]/shell:rounded-2xl lg:group-data-[sidebar=collapsed]/shell:p-1.5">
          <Image src="/brand/omalco-logo.png" alt="Omalco" width={1000} height={226} priority className="h-auto w-full max-w-[190px] lg:group-data-[sidebar=collapsed]/shell:hidden" />
          {/* The rail shows only the letter with the orange dot, cropped from the same logo. */}
          <Image src="/brand/omalco-logo.png" alt="Omalco" width={1000} height={226} className="hidden h-10 w-[34px] max-w-none object-cover object-[46.2%_50%] lg:group-data-[sidebar=collapsed]/shell:block" />
        </Link>
        <div className="hidden shrink-0 items-center justify-between pb-2 pl-4 pr-1 pt-5 lg:flex lg:group-data-[sidebar=collapsed]/shell:justify-center lg:group-data-[sidebar=collapsed]/shell:px-0">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-neutral-600 lg:group-data-[sidebar=collapsed]/shell:hidden">Workspace</p>
          <SidebarToggle />
        </div>
        <div className="flex min-w-0 flex-1 gap-1 lg:min-h-0 lg:px-1 lg:flex-col lg:gap-6 lg:overflow-y-auto lg:overflow-x-hidden lg:overscroll-contain lg:pb-6">
          <TaskNavigation
            model={navigation}
            desktopShortcuts={<SidebarShortcuts><WorkspaceShortcuts context={context} placement="full" allowedRoutes={visibleDestinations.flatMap(({ href, aliases }) => [href, ...(aliases ?? [])])} /></SidebarShortcuts>}
            mobileShortcuts={<WorkspaceShortcuts context={context} placement="compact" allowedRoutes={visibleDestinations.flatMap(({ href, aliases }) => [href, ...(aliases ?? [])])} />}
          />
        </div>
      </aside>
      <main className="min-w-0 pb-24 lg:pb-0">
        <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-neutral-200/70 bg-[#fafafa]/85 px-4 py-2 backdrop-blur-xl sm:py-3 lg:px-8">
          <Link href="/dashboard" aria-label="Omalco Extrusion home" className="flex min-h-11 shrink-0 items-center lg:hidden">
            <Image src="/brand/omalco-logo.png" alt="" width={1000} height={226} className="h-auto w-24 sm:w-28" />
          </Link>
          <div className="flex flex-1 items-center justify-end gap-1.5 sm:gap-2">
            <GlobalFind placeholder="Search by record number, tag, or name" shortcuts={shortcuts} />
            <DensityControl inHeader scope={{ companyId: context.companyId, userId: context.userId }} />
            {!context.dealerId && canUseImprovementAction(context.role, "suggestion.submit") ? <SuggestImprovementLink /> : null}
            <Link href="/notifications" aria-label="Notifications" className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-neutral-200 bg-white text-neutral-600 shadow-sm transition hover:border-neutral-300 hover:text-neutral-950">
              <Bell className="h-4 w-4" aria-hidden="true" />
              {notificationCount + taskCount > 0 ? <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#f43f5e] ring-2 ring-white" /> : null}
            </Link>
            <div className="hidden items-center gap-3 rounded-2xl border border-neutral-200 bg-white px-3 py-2 shadow-sm sm:flex">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-neutral-950 text-xs font-bold text-white">{(context.fullName || context.email || "U").slice(0, 1).toUpperCase()}</div>
              <div className="hidden lg:block">
                <p className="max-w-32 truncate text-xs font-bold text-neutral-950">{context.fullName || context.email}</p>
                <p className="text-xs font-medium capitalize text-neutral-600">{context.role.replaceAll("_", " ")}</p>
              </div>
            </div>
            <LogoutButton />
          </div>
        </header>
        <div className="page-body min-h-[calc(100vh-73px)] bg-[#f7f7f8] p-4 lg:p-8">
          <ModuleNavigator items={moduleNavigation} workflowAreas={workflowAreas} />
          <NavVisitBeacon destinations={moduleNavigation} />
          <WedgeScanner />
          <RecentScopeProvider scope={`${context.companyId}:${context.userId}`}>{children}</RecentScopeProvider>
        </div>
      </main>
    </SidebarFrame>
  );
}
