import assert from "node:assert/strict";
import test from "node:test";
import { homeForHubNew } from "../lib/navigation/home-work.ts";
import { businessWorkflows } from "../lib/navigation/business-workflows.ts";
import { canUseHubAction } from "../lib/navigation/hub-permissions.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

const roles = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"];

test("a role that may do an action always reaches a page it may open", () => {
  let checked = 0;
  for (const { hub, href, actions } of businessWorkflows) for (const action of actions) for (const role of roles.filter(name => canUseHubAction(hub, name, action))) {
    checked += 1;
    assert.ok(hasRouteAccess(`${href}/new`, role), `${role} ${href}/new`);
    const home = homeForHubNew(hub, action, {}, role);
    if (home) assert.ok(hasRouteAccess(home.split("?")[0], role), `${role} ${hub}:${action} -> ${home}`);
  }
  assert.ok(checked > 200, `only ${checked} combinations were checked`);
});

test("quality fills in the laboratory and shade forms in place; other roles still start from the job or customer", () => {
  assert.equal(homeForHubNew("specialist", "lab.request", {}, "quality"), null);
  assert.equal(homeForHubNew("specialist", "shade.define", {}, "quality"), null);
  assert.equal(homeForHubNew("specialist", "lab.request", {}, "factory_manager"), "/production/database");
  assert.equal(homeForHubNew("specialist", "shade.define", {}, "sales_manager"), "/customers/database");
  assert.equal(homeForHubNew("assurance", "instrument.register", {}, "factory_manager"), null);
  assert.equal(homeForHubNew("assurance", "instrument.register", {}, "quality"), "/quality/work?action=assurance%3Ainstrument.register");
});

test("a laboratory request started from a billet lot keeps the lot", () => {
  const lot = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  for (const role of ["owner", "quality", "factory_manager"]) for (const key of ["canonical_foundry_batch_id", "canonical_outsourced_batch_id"])
    assert.equal(homeForHubNew("specialist", "lab.request", { [key]: lot }, role), null);
});
