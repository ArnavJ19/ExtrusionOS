// Cost, KPIs and management reporting screens on the Insights page, who may open each. Route permissions
// (lib/auth/route-permissions) and the database gateways enforce the same roles; this list only decides which links show.
import { COST_ROLES, MIS_ROLES } from "./commands.ts";

export type ReportingDestination = { href: string; label: string; description: string; roles: readonly string[] };

export const REPORTING_DESTINATIONS: ReportingDestination[] = [
  { href: "/insights/costing", label: "Actual job cost", description: "What each job, order, profile and die really cost and made, and what is missing to cost the rest.", roles: COST_ROLES },
  { href: "/insights/costing/variance", label: "Estimate vs actual", description: "Quoted recovery, scrap and cost against each job; standard recovery to review after ten runs.", roles: COST_ROLES },
  { href: "/insights/costing/energy", label: "Energy into cost", description: "Each energy reading's production kg from jobs, and its cost shared between the jobs pressed.", roles: COST_ROLES },
  { href: "/insights/mis", label: "Monthly MIS pack", description: "Production, yield, cost, sales, OTIF, quality, receivables, stock and metal against budget and last year.", roles: MIS_ROLES },
  { href: "/insights/mis/budget", label: "Budget", description: "Monthly targets for tonnes, recovery, conversion cost, net invoicing and collections.", roles: MIS_ROLES }
];

export function reportingDestinationsFor(role: string) {
  return REPORTING_DESTINATIONS.filter(d => d.roles.includes(role));
}
