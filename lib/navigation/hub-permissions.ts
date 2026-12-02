// AP-041: one place that asks each hub's own permission mirror whether a role may start a hub action or read a view.
import { ASSURANCE_VIEWS, canReadAssurance, canUseAssuranceAction, type AssuranceAction } from "../workflow/assurance.ts";
import { COMMERCIAL_VIEWS, canReadCommercial, canUseCommercialAction, type CommercialAction } from "../workflow/commercial.ts";
import { COORDINATION_VIEWS, canReadCoordination, canUseCoordinationAction, type CoordinationAction } from "../workflow/coordination.ts";
import { EXECUTION_VIEWS, canReadExecution, canUseExecutionAction, type ExecutionAction } from "../workflow/execution.ts";
import { IMPROVEMENT_VIEWS, canReadImprovement, canUseImprovementAction, type ImprovementAction } from "../workflow/improvement.ts";
import { LIFECYCLE_VIEWS, canReadLifecycle, canUseLifecycleAction, type LifecycleAction } from "../workflow/lifecycle.ts";
import { CONTROL_VIEWS, canReadControl, canUseControlAction, type ControlAction } from "../workflow/operations-control.ts";
import { SPECIALIST_VIEWS, canReadSpecialist, canUseSpecialistAction, type SpecialistAction } from "../workflow/specialist.ts";
import { businessWorkflows, type BusinessHub } from "./business-workflows.ts";
import type { Hub } from "./home-work.ts";

function workflowViewReader<T extends string>(views: Record<T, string>, canRead: (role: string, view: NoInfer<T>) => boolean) {
  return { labels: views as Record<string, string>, canRead: (role: string, view: string) => Object.hasOwn(views, view) && canRead(role, view as T) };
}

const viewReaders = {
  assurance: workflowViewReader(ASSURANCE_VIEWS, canReadAssurance),
  commercial: workflowViewReader(COMMERCIAL_VIEWS, canReadCommercial),
  coordination: workflowViewReader(COORDINATION_VIEWS, canReadCoordination),
  execution: workflowViewReader(EXECUTION_VIEWS, canReadExecution),
  improvement: workflowViewReader(IMPROVEMENT_VIEWS, canReadImprovement),
  lifecycle: workflowViewReader(LIFECYCLE_VIEWS, canReadLifecycle),
  control: workflowViewReader(CONTROL_VIEWS, canReadControl),
  specialist: workflowViewReader(SPECIALIST_VIEWS, canReadSpecialist),
};

export function canReadHubView(hub: BusinessHub, role: string, view: string) {
  return viewReaders[hub].canRead(role, view);
}

export function accessibleBusinessWorkflows(role: string) {
  return businessWorkflows.filter(({ hub, view }) => canReadHubView(hub, role, view))
    .map(workflow => ({ ...workflow, label: viewReaders[workflow.hub].labels[workflow.view] }));
}

export function canUseHubAction(hub: Hub, role: string, action: string): boolean {
  try {
    switch (hub) {
      case "assurance": return canReadAssurance(role) && canUseAssuranceAction(role, action as AssuranceAction);
      case "coordination": return canReadCoordination(role) && canUseCoordinationAction(role, action as CoordinationAction);
      case "lifecycle": return canReadLifecycle(role) && canUseLifecycleAction(role, action as LifecycleAction);
      case "improvement": return canReadImprovement(role) && canUseImprovementAction(role, action as ImprovementAction);
      case "execution": return canReadExecution(role) && canUseExecutionAction(role, action as ExecutionAction);
      case "commercial": return canReadCommercial(role) && canUseCommercialAction(role, action as CommercialAction);
      case "specialist": return canReadSpecialist(role) && canUseSpecialistAction(role, action as SpecialistAction);
      case "control": return canReadControl(role) && canUseControlAction(role, action as ControlAction);
    }
  } catch { return false; }
  return false;
}
