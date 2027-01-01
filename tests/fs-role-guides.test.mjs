import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { roleGuideFor, roleGuides } from "../lib/training/role-guides.ts";

test("every staff and dealer role opens a guide with an existing workflow", () => {
  const roles = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager",
    "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer", "dealer_admin", "dealer_staff"];
  for (const role of roles) {
    const { guide } = roleGuideFor(role);
    assert.equal(guide.steps.length, guide === roleGuides.management ? 2 : 3);
    const candidates = [`../app/(dashboard)${guide.href}/page.tsx`, `../app${guide.href}/page.tsx`];
    assert.ok(candidates.some(path => existsSync(new URL(path, import.meta.url))), `The ${role} guide must lead to a real workflow`);
  }
});

test("privileged reviewers can choose a guide and operators keep their own guide", () => {
  assert.equal(roleGuideFor("owner", "stores").guide, roleGuides.stores);
  assert.equal(roleGuideFor("admin", "__proto__").guide, roleGuides.management);
  assert.equal(roleGuideFor("production", "management").guide, roleGuides.press);
  assert.equal(roleGuideFor("dealer_staff", "accounts").guide, roleGuides.dealer);
});
