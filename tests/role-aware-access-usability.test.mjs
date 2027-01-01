import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canAccessMobileDestination,
  getDashboardExperience,
  getMobileDestinationKeys,
  getSearchResourceKeys,
} from "../lib/auth/role-experience.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";
import { manualNotificationSchema, manualTaskSchema } from "../lib/validations/enterprise-work.ts";

const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
const auth = readFileSync(new URL("../lib/auth.ts", import.meta.url), "utf8");
const suspendedPage = readFileSync(new URL("../app/(auth)/access-suspended/page.tsx", import.meta.url), "utf8");
const dashboardPage = readFileSync(new URL("../app/(dashboard)/dashboard/page.tsx", import.meta.url), "utf8");
const dashboardClient = readFileSync(new URL("../components/modules/dashboard-client.tsx", import.meta.url), "utf8");
const searchPage = readFileSync(new URL("../app/(dashboard)/search/page.tsx", import.meta.url), "utf8");
const searchSource = readFileSync(new URL("../lib/entities/search.ts", import.meta.url), "utf8");
const searchLinkSource = readFileSync(new URL("../lib/entities/search-record-link.ts", import.meta.url), "utf8");
const searchResults = readFileSync(new URL("../components/search/instant-find.tsx", import.meta.url), "utf8");
const mobileHome = readFileSync(new URL("../app/(dashboard)/mobile/page.tsx", import.meta.url), "utf8");
const mobileTasks = readFileSync(new URL("../app/(dashboard)/mobile/tasks/page.tsx", import.meta.url), "utf8");
const tasksPage = readFileSync(new URL("../app/(dashboard)/tasks/page.tsx", import.meta.url), "utf8");
const taskListScope = readFileSync(new URL("../lib/operations/task-list-scope.ts", import.meta.url), "utf8");
const notificationsPage = readFileSync(new URL("../app/(dashboard)/notifications/page.tsx", import.meta.url), "utf8");
const enterpriseClient = readFileSync(new URL("../components/modules/enterprise-foundation-client.tsx", import.meta.url), "utf8");
const shell = readFileSync(new URL("../components/layout/app-shell.tsx", import.meta.url), "utf8") + readFileSync(new URL("../lib/navigation/app-destinations.ts", import.meta.url), "utf8");

test("inactive users have a stable suspended destination and remain blocked from protected pages", () => {
  assert.match(proxy, /rpc\("get_staff_session_profile"\)/);
  assert.match(proxy, /!\["active", "no_staff"\]\.includes\(appUser\.status\)/);
  assert.match(proxy, /url\.pathname = appUser\.status === "inactive" \? "\/access-suspended"/);
  assert.match(auth, /appUser && !appUser\.is_active[\s\S]*redirect\("\/access-suspended"\)/);
  assert.doesNotMatch(auth, /eq\("is_active", true\)/);
  assert.match(suspendedPage, /Your access is suspended/);
  assert.match(suspendedPage, /<LogoutButton \/>/);
});

test("dashboard defaults operational roles to non-commercial operations views", () => {
  for (const role of ["production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "quality", "viewer"]) {
    const experience = getDashboardExperience(role);
    assert.deepEqual(experience.allowedViews, ["operations"]);
    assert.equal(experience.initialView, "operations");
    assert.equal(experience.canSeeCommercial, false);
  }

  assert.equal(getDashboardExperience("owner").initialView, "owner");
  assert.equal(getDashboardExperience("sales").initialView, "sales");
  assert.match(dashboardPage, /rpc\("get_dashboard_snapshot"/);
  assert.doesNotMatch(dashboardPage, /supabase\.from\("(?:orders|quotes)"\)/);
  assert.match(dashboardPage, /getBusinessDateBoundaries\(now\)/);
  assert.match(dashboardPage, /operationalResources=\{experience\.operationalResources\}/);
  assert.match(dashboardClient, /activeTab === "operations"/);
});

test("search resources are derived from read permissions and results open exact records", () => {
  assert.deepEqual(getSearchResourceKeys("dispatch"), ["orders", "dispatches"]);
  assert.deepEqual(getSearchResourceKeys("quality"), ["profiles", "dies", "orders"]);
  assert.deepEqual(getSearchResourceKeys("inventory_manager"), ["profiles", "orders", "dispatches"]);
  assert.equal(getSearchResourceKeys("production").includes("quotes"), false);
  assert.equal(getSearchResourceKeys("sales").includes("quality"), false);
  assert.deepEqual(getSearchResourceKeys("dealer_admin"), ["dealer_orders"]);
  assert.deepEqual(getSearchResourceKeys("dealer_staff"), ["dealer_orders"]);

  assert.match(searchPage, /searchIndexedRecords\(context, query/);
  assert.match(searchSource, /searchRecordLink\(row\.type_key, row\.record_id, context\.role\)/);
  assert.match(searchLinkSource, /entityLink\(entry\.type, id\)/);
  assert.match(searchLinkSource, /hasRouteAccess\(link\.href, role\)/);
  assert.match(searchResults, /href=\{item\.href\}/);
});

test("mobile shortcuts and direct subpages share the same module permissions", () => {
  assert.equal(canAccessMobileDestination("dispatch", "dispatch"), true);
  assert.equal(canAccessMobileDestination("dispatch", "jobs"), false);
  assert.equal(canAccessMobileDestination("production", "jobs"), true);
  assert.equal(canAccessMobileDestination("production", "quality"), false);
  assert.equal(canAccessMobileDestination("inventory_manager", "dispatch"), true);
  assert.equal(getMobileDestinationKeys("factory_manager").includes("jobs"), true);

  assert.equal(hasRouteAccess("/mobile/jobs", "dispatch"), false);
  assert.equal(hasRouteAccess("/mobile/dispatch", "dispatch"), true);
  assert.equal(hasRouteAccess("/mobile/quality", "production"), false);
  assert.equal(hasRouteAccess("/mobile", "inventory_manager"), true);
  assert.match(mobileHome, /visibleLinks = links\.filter/);
  assert.match(mobileHome, /allowedDestinations\.filter/);
});

test("notification and task badges match the records an operator can open", () => {
  assert.match(shell, /rpc\("get_unread_notification_count"\)/);
  assert.match(notificationsPage, /recipient_user_id\.eq\.\$\{context\.userId\},recipient_user_id\.is\.null/);
  assert.match(shell, /assigned_to\.eq\.\$\{context\.userId\},assigned_to\.is\.null/);
  assert.match(mobileHome, /assigned_to\.eq\.\$\{context\.userId\},assigned_to\.is\.null/);
  assert.match(mobileTasks, /assigned_to\.eq\.\$\{context\.userId\},assigned_to\.is\.null/);
  assert.match(tasksPage, /taskListVisibility\(context\)/);
  assert.match(taskListScope, /assigned_to\.eq\.\$\{context\.userId\},assigned_to\.is\.null/);
  assert.match(notificationsPage, /QueryErrorNotice/);
  // AP-095: the error text is in the floor catalogue; the page shows it through t("mt.error").
  assert.match(mobileTasks, /<ErrorState description=\{t\("mt\.error"\)\}/);
  assert.match(readFileSync(new URL("../lib/i18n/floor.ts", import.meta.url), "utf8"), /"mt\.error": "Could not load assigned mobile tasks/);
});

test("enterprise access changes use the audited settings workflow", () => {
  assert.match(enterpriseClient, /const canManageUsers = \["owner", "admin"\]\.includes\(context\.role\)/);
  assert.match(enterpriseClient, /href="\/settings\/access"/);
  assert.doesNotMatch(enterpriseClient, /from\("app_users"\)\.update/);
  assert.match(enterpriseClient, /Access changes require a reason/);
});

test("manual work accepts blank recipients and validates explicit recipients and due dates", () => {
  assert.equal(manualNotificationSchema.parse({ title: "Factory briefing", recipient_user_id: "" }).recipient_user_id, null);
  const task = manualTaskSchema.parse({ title: "Review stock", assigned_to: "", due_date: "" });
  assert.equal(task.assigned_to, null);
  assert.equal(task.due_date, null);
  assert.equal(manualTaskSchema.safeParse({ title: "Review stock", due_date: "2026-02-29" }).success, false);
  assert.equal(manualNotificationSchema.safeParse({ title: "Factory briefing", recipient_user_id: "other" }).success, false);
});

test("factory and inventory managers can discover their permitted operational modules", () => {
  assert.match(shell, /href: "\/dashboard"[\s\S]*"factory_manager"[\s\S]*"inventory_manager"/);
  assert.match(shell, /href: "\/production"[\s\S]*"factory_manager"/);
  assert.match(shell, /href: "\/inventory"[\s\S]*"inventory_manager"/);
  assert.match(shell, /href: "\/dispatches"[\s\S]*"factory_manager"[\s\S]*"inventory_manager"/);
  assert.match(shell, /href: "\/mobile"[\s\S]*"factory_manager"[\s\S]*"inventory_manager"/);
  assert.match(shell, /href: "\/scan"[\s\S]*"factory_manager"[\s\S]*"inventory_manager"/);
  assert.match(shell, /href: "\/invoices", label: "Invoices"[\s\S]*"accounts"[\s\S]*"viewer"/);
});
