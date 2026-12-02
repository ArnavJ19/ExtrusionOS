type Placement = readonly [area: string, slug: string, ...createActions: string[]];

const placements = {
  assurance: {
    drawings: ["profiles", "drawing-approvals", "drawing.register"],
    incoming: ["quality", "incoming-acceptance"],
    deliveries: ["dispatches", "delivery-exceptions"],
    revisions: ["orders", "change-impact", "change.propose"],
    capability: ["quality", "process-capability", "capability.assess", "capability.criteria"],
    instruments: ["quality", "instruments", "instrument.register", "instrument.bind", "instrument.policy"],
    capacity: ["maintenance", "capacity"],
    counts: ["inventory", "cycle-counts", "count.open"],
    packs: ["quality", "document-packs"],
    returns: ["dispatches", "return-resolution", "return.authorize"],
  },
  commercial: {
    pricing: ["quotes", "quantity-pricing", "pricing.define", "pricing.price"],
    claims: ["vendors", "supplier-claims", "claim.submit"],
    profitability: ["profitability", "job-profitability"],
    reliability: ["vendors", "supplier-reliability", "commitment.set"],
    outcomes: ["quotes", "outcomes", "outcome.record"],
    cohorts: ["quotes", "outcome-cohorts"],
    remnants: ["inventory", "reusable-remnants", "remnant.record"],
    transfers: ["invoices", "accounting-export", "mapping.define", "transfer.prepare"],
    runs: ["production", "compatible-runs"],
    scenarios: ["production", "planning-scenarios", "scenario.create"],
  },
  control: {
    ledger: ["orders", "fulfilment"],
    inheritance: ["production", "inherited-job-facts"],
    handoffs: ["orders", "handoff-reviews"],
    procurement: ["vendors", "billet-purchasing", "plan.generate", "policy.set", "supply.link"],
    wip: ["production", "work-in-progress"],
    custody: ["production", "finishing-custody"],
    authority: ["settings", "decision-authority", "authority.publish"],
    contracts: ["settings", "completion-criteria", "contract.publish"],
    rollouts: ["settings", "instruction-rollouts"],
  },
  coordination: {
    orders: ["orders", "order-coordination", "coordinator.propose", "priority.set"],
    collections: ["payments", "collections", "collection.create"],
    handoffs: ["orders", "handoff-contracts", "contract.publish"],
    coverage: ["dashboard", "backup-coverage", "coverage.propose", "coverage.reconcile"],
    sessions: ["dashboard", "daily-coordination", "session.start"],
    decisions: ["dashboard", "open-decisions"],
    requests: ["dashboard", "team-requests", "request.create"],
    stewards: ["settings", "data-stewards", "steward.assign"],
    corrections: ["profiles", "profile-corrections", "correction.report"],
  },
  execution: {
    appointments: ["dispatches", "delivery-appointments", "appointment.request"],
    gate_passes: ["inventory", "gate-passes", "gatepass.issue"],
    loads: ["dispatches", "vehicle-load-plans"],
    windows: ["production", "protected-schedule", "window.set", "window.request"],
    wip: ["production", "work-in-progress-limits", "wip.set_limit"],
    assignments: ["dashboard", "assignments"],
    rules: ["dashboard", "assignment-rules", "rule.set", "availability.record"],
    routes: ["orders", "workflow-routes", "route.define", "route.bind"],
    messages: ["communications", "customer-messages", "message.prepare"],
    queue: ["dashboard", "queue-updates"],
  },
  improvement: {
    problems: ["quality", "recurring-problems", "problem.open"],
    suggestions: ["dashboard", "improvement-suggestions", "suggestion.submit", "route.set"],
    outcomes: ["dashboard", "team-outcomes"],
    dies: ["dies", "operating-history"],
    thresholds: ["dies", "service-thresholds", "threshold.propose"],
  },
  lifecycle: {
    closure: ["orders", "closure"],
    samples: ["quality", "first-piece-samples", "sample.require"],
    templates: ["packaging", "templates", "template.create"],
    labels: ["packaging", "bundle-labels"],
    promises: ["orders", "delivery-promises", "promise.propose"],
    trace: ["quality", "trace-investigations", "trace.open", "trace.link"],
    bundles: ["inventory", "bundle-transformations", "bundle.split", "bundle.merge"],
    journeys: ["dispatches", "journey-reviews", "journey.open"],
  },
  specialist: {
    intake: ["orders", "purchase-order-intake", "intake.submit"],
    automation: ["automation", "rule-workbench", "automation.define"],
    lab: ["quality", "lab", "lab.request"],
    shades: ["quality", "finish-and-shade", "shade.define", "shade.bind"],
    agreements: ["quotes", "blanket-agreements", "agreement.define"],
    tooling: ["dies", "tooling-accounts", "tooling.define"],
    transfers: ["inventory", "warehouse-transfers", "transfer.request"],
    treatment: ["production", "heat-treatment", "recipe.define", "treat.create"],
    tolling: ["inventory", "customer-metal", "toll.define", "toll.receive"],
    weighing: ["dispatches", "weighbridge", "weigh.open"],
  },
} as const satisfies Record<string, Record<string, Placement>>;

export type BusinessHub = keyof typeof placements;

export const businessWorkflows = (Object.keys(placements) as BusinessHub[]).flatMap(hub =>
  Object.entries<Placement>(placements[hub]).map(([view, [area, slug, ...actions]]) => ({
    hub, view, area, actions, href: `/${area}/workflows/${slug}`,
  }))
);

export const businessAreas = [...new Set(businessWorkflows.map(workflow => workflow.area))];

export function businessWorkflowHref(hub: BusinessHub, view: string, recordId?: string) {
  const workflow = businessWorkflows.find(entry => entry.hub === hub && entry.view === view);
  return workflow ? `${workflow.href}${recordId ? `/${encodeURIComponent(recordId)}` : ""}` : null;
}

export function isBusinessWorkflowPath(pathname: string) {
  if (businessAreas.some(area => pathname === `/${area}/workflows`)) return true;
  return businessWorkflowForPath(pathname) !== undefined;
}

export function businessWorkflowForPath(pathname: string) {
  return businessWorkflows.find(workflow => pathname === workflow.href || pathname === `${workflow.href}/new`
    || pathname.startsWith(`${workflow.href}/`) && /^[0-9a-f-]{36}$/i.test(pathname.slice(workflow.href.length + 1)));
}

export function workflowRedirects() {
  const temporary = (source: string, destination: string) => ({ source, destination, permanent: false });
  const redirects = businessWorkflows.flatMap(({ hub, view, href, actions }) => [
    temporary(`/tasks/${hub}/${view}/:id`, `${href}/:id`),
    { ...temporary(`/tasks/${hub}/database`, href), has: [{ type: "query" as const, key: "view", value: view }] },
    ...actions.map(action => ({ ...temporary(`/tasks/${hub}/new`, `${href}/new`),
      has: [{ type: "query" as const, key: "action", value: action.replaceAll(".", "\\.") }] })),
  ]);
  return [...redirects, ...(Object.keys(placements) as BusinessHub[]).flatMap(hub => ["", "/database", "/new"].map(path =>
    temporary(`/tasks/${hub}${path}`, `/dashboard/workflows?hub=${hub}`)))];
}

export function workflowRewrites() {
  return [
    ...businessAreas.filter(area => area !== "dashboard").map(area => ({ source: `/${area}/workflows`, destination: `/dashboard/workflows?area=${area}` })),
    ...businessWorkflows.flatMap(({ hub, view, href, actions }) => [
      { source: href, destination: `/tasks/${hub}/database?view=${view}` },
      ...actions.map(action => ({ source: `${href}/new`, destination: `/tasks/${hub}/new?action=${action}`,
        has: [{ type: "query" as const, key: "action", value: action.replaceAll(".", "\\.") }] })),
      { source: `${href}/:id([0-9a-fA-F-]{36})`, destination: `/tasks/${hub}/${view}/:id` },
    ]),
  ];
}
