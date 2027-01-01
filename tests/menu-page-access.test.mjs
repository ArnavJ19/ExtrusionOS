import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { canOpenDestination } from "../lib/auth/module-access.ts";
import { can } from "../lib/auth/permissions.ts";
import { APP_DESTINATIONS } from "../lib/navigation/app-destinations.ts";
import { canCreateManualTask, manualTaskStatuses } from "../lib/workflow/manual-task.ts";

const STAFF = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"];
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("no menu entry leads to a page that sends the same person back", () => {
  let checked = 0;
  for (const { href, roles } of APP_DESTINATIONS) {
    const file = `app/(dashboard)${href}/page.tsx`;
    if (!existsSync(new URL(`../${file}`, import.meta.url))) continue;
    // The page's own rule, read from its source: if (!can(context.role, "read", "x")) redirect(...)
    const guards = [...read(file).matchAll(/if \(!can\(\w+(?:\.\w+)*, "(\w+)", "(\w+)"\)\) redirect\(/g)];
    for (const [, action, resource] of guards) for (const role of STAFF.filter((name) => roles.includes(name) && canOpenDestination(href, name))) {
      checked += 1;
      assert.ok(can(role, action, resource), `${role} sees ${href} in the menu, but the page refuses "${action} ${resource}"`);
    }
  }
  assert.ok(checked > 80, `only ${checked} combinations were checked`);
});

test("sales, production and quality open profiles, quality opens dies, and nobody gains a finance or supplier page", () => {
  for (const role of ["sales", "sales_manager", "production", "quality"]) {
    assert.ok(canOpenDestination("/profiles", role), role);
    assert.equal(can(role, "update", "profiles"), false, role);
  }
  assert.ok(canOpenDestination("/dies", "quality"));
  assert.equal(can("quality", "update", "dies"), false);
  for (const href of ["/invoices", "/payments", "/expenses", "/vendors"]) assert.equal(canOpenDestination(href, "viewer"), false, href);
  assert.equal(canOpenDestination("/customers", "dispatch_manager"), false);
  assert.match(read("app/(dashboard)/profiles/[id]/page.tsx"), /\{seesProfileCosts \? <Card>\s*<CardHeader><h2 className="section-title">Costing/);
});

test("a person may move only the tasks assigned to them, and only owner, admin and dealer people create tasks", () => {
  const task = (over = {}) => ({ status: "open", assigned_to: "me", dealership_id: null, ...over });
  for (const role of STAFF) {
    const mine = manualTaskStatuses({ role, userId: "me" }, task()), other = manualTaskStatuses({ role, userId: "me" }, task({ assigned_to: "someone" }));
    const boss = role === "owner" || role === "admin";
    assert.equal(mine.includes("completed"), role !== "viewer", role);
    assert.equal(mine.includes("cancelled"), boss || ["sales_manager", "factory_manager"].includes(role), role);
    assert.equal(other.length > 0, boss, role);
    assert.equal(canCreateManualTask({ role }), boss, role);
    assert.equal(can(role, "create", "tasks"), boss, role);
    assert.equal(can(role, "update", "tasks"), role !== "viewer", role);
  }
  assert.deepEqual(manualTaskStatuses({ role: "sales", userId: "me" }, task({ status: "cancelled" })), []);
  assert.deepEqual(manualTaskStatuses({ role: "dealer_staff", userId: "me", dealerId: "d1" }, task({ dealership_id: "d2" })), []);
  assert.equal(manualTaskStatuses({ role: "dealer_admin", userId: "me", dealerId: "d1" }, task({ dealership_id: "d1", assigned_to: null })).length, 4);
});

test("the order page reads the order link that its line report asks for", () => {
  const select = read("app/(dashboard)/orders/[id]/page.tsx").match(/from\("order_items_authorized"\)\s*\.select\("([^"]+)"\)/)[1].split(", ");
  for (const column of ["order_id", "profile_id", "section_code", "quantity_pieces", "order_quantity", "net_rate"]) assert.ok(select.includes(column), column);
});
