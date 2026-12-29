import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SIDEBAR_COOKIE, sidebarCollapsed } from "../lib/preferences/sidebar.ts";
import { singularTitle } from "../lib/ui/record-title.ts";
import { formatDateTime } from "../lib/utils/format.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the sidebar is open unless this device chose the icon rail", () => {
  assert.equal(sidebarCollapsed(undefined), false);
  assert.equal(sidebarCollapsed("expanded"), false);
  assert.equal(sidebarCollapsed("collapsed"), true);
  assert.match(SIDEBAR_COOKIE, /^\w+$/);
  assert.match(read("components/layout/app-shell.tsx"), /sidebarCollapsed\(\(await cookies\(\)\)\.get\(SIDEBAR_COOKIE\)/);
});

test("the rail keeps a named button for every control it shrinks", () => {
  assert.match(read("components/layout/sidebar-frame.tsx"), /aria-expanded=\{!collapsed\} aria-controls="app-sidebar" aria-label=\{label\}/);
  assert.match(read("components/layout/app-shell.tsx"), /<aside id="app-sidebar"/);
  assert.match(read("components/layout/task-navigation.tsx"), /aria-label="More"/);
});

test("the scanner listener ignores autofill events that carry no key", () => {
  assert.match(read("components/ui/wedge-scanner.tsx"), /if \(!event\.key \|\|/);
});

test("record titles are singular and times use the factory's zone", () => {
  assert.deepEqual(["Orders", "Dies", "Packaging Purchases", "Dispatches", "Inventory", "Quality"].map(singularTitle),
    ["Order", "Die", "Packaging Purchase", "Dispatch", "Inventory", "Quality"]);
  assert.equal(formatDateTime("2026-12-22T08:36:35.644+00:00"), "22 Dec 2026, 2:06 pm");
  assert.equal(formatDateTime(null), "-");
});

test("portal pages carry a sign-out, and a refused dealer statement explains itself", () => {
  assert.match(read("app/portal/layout.tsx"), /<LogoutButton \/>/);
  assert.doesNotMatch(read("app/portal/dealer/account/page.tsx"), /notFound/);
  assert.match(read("app/portal/dashboard/page.tsx"), /<main className="mx-auto max-w-7xl p-4/);
});
