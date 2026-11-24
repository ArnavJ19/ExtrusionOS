import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { allowedKpis, canUseKpiWorkspace, reportingPeriod } from "@/lib/analytics/kpi-workspace";
import { getKpiWorkspaceAction } from "@/lib/actions/kpi-workspace";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { KpiWorkspace } from "@/components/modules/analytics/kpi-workspace";

export default async function KpiWorkspacePage() {
  const context = await getSessionContext();
  if (context.dealerId || !canUseKpiWorkspace(context.role)) redirect("/dashboard");
  const today = getBusinessDateBoundaries(new Date()).today;
  const period = reportingPeriod("mtd", today);
  const result = await getKpiWorkspaceAction(period);
  const drilldowns = Object.fromEntries(allowedKpis(context.role).filter(kpi => hasRouteAccess(kpi.href, context.role)).map(kpi => [kpi.id, kpi.href]));
  return <KpiWorkspace key={`${context.companyId}:${context.userId}`} companyId={context.companyId} userId={context.userId}
    role={context.role} today={today} initialPeriod={period} initialSnapshot={result.success ? result.data : null}
    initialError={result.success ? null : result.error} drilldowns={drilldowns} />;
}
