import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hideInternal, isInternalScreen, SHOW_INTERNAL_SCREENS } from "../lib/internal-screens.ts";

const page = (path) => readFileSync(new URL(`../app/(dashboard)/settings/${path}/page.tsx`, import.meta.url), "utf8");

test("release, go-live and recovery screens are hidden, and every other link stays", () => {
  assert.equal(SHOW_INTERNAL_SCREENS, false);
  for (const href of ["/settings/about", "/settings/go-live", "/settings/go-live/gates/backup", "/settings/continuity", "/settings/continuity/drills?kind=offline_outage"])
    assert.equal(isInternalScreen(href), true, href);
  for (const href of ["/settings", "/settings/access", "/settings/system-health", "/settings/about-us"]) assert.equal(isInternalScreen(href), false, href);
  assert.deepEqual(hideInternal([{ href: "/settings/about" }, { href: "/settings/access" }]), [{ href: "/settings/access" }]);
});

test("backup alerts still open: the weekly copy stays, and the backup register leads to it", () => {
  assert.equal(isInternalScreen("/settings/continuity/weekly?manual=1"), false);
  assert.match(page("continuity/backups"), /if \(!SHOW_INTERNAL_SCREENS\) redirect\("\/settings\/continuity\/weekly"\)/);
  assert.doesNotMatch(page("continuity/weekly"), /notFound\(\)/);
});

test("each hidden page refuses to open", () => {
  for (const path of ["about", "go-live", "go-live/gates/[key]", "continuity", "continuity/drills"])
    assert.match(page(path), /if \(!SHOW_INTERNAL_SCREENS\) notFound\(\);/, path);
});
