import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { kgPerMetre, readDxf } from "../lib/geometry/dxf.ts";
import { optimizeProfileCuts } from "../lib/systems-configurator/profile-optimization.ts";
import { FINDING_ACTIONS, INTEGRATION_KEYS, integrationCommandSchema } from "../lib/systems-configurator/integration.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

// Phase 14 (§45) unit layer: the integration catalogue mirrors the SQL, the pages exist, and the technical audit's
// geometry checks — cut optimization conservation and DXF section area — hold on tested inputs.
const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const sql = read("supabase/migrations/20261215800000_phase14_configurator_integration.sql");

test("P14 §45: the sixteen integrations and every finding code are the same in SQL and TypeScript", () => {
  const map = sql.slice(sql.indexOf("create function private.p14_integration_map"), sql.indexOf("create function private.p14_target"));
  const keys = [...map.matchAll(/(?:p14_target\('|'key', ')([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, [...INTEGRATION_KEYS]);
  const findings = sql.slice(sql.indexOf("create function private.p14_configuration_findings"), sql.indexOf("create function private.p14_integration_map"));
  const codes = new Set([...findings.matchAll(/'([a-z]+(?:_[a-z]+)+)', '(?:engineering|materials|manufacturing|commercial)'/g)].map((m) => m[1]));
  for (const m of findings.matchAll(/then '([a-z_]+)' else '([a-z_]+)' end, '(?:materials)'/g)) { codes.add(m[1]); codes.add(m[2]); }
  assert.deepEqual([...codes].sort(), Object.keys(FINDING_ACTIONS).sort());
  // Read only: the migration creates no table and writes nothing.
  assert.doesNotMatch(sql, /create table|insert into|update public\.|delete from/i);
  assert.match(sql, /revoke all on function public\.configurator_integration_command\(text, jsonb\) from public, anon;/);
});

test("P14 §45: the integrity pages exist, are reachable for configurator roles only, and the command schema is strict", () => {
  for (const page of ["app/(dashboard)/systems-configurator/integrity/page.tsx", "app/(dashboard)/systems-configurator/projects/[id]/integration/page.tsx"]) {
    assert.ok(existsSync(new URL(page, root)), page);
    assert.match(read(page), /getSystemsConfiguratorContext\("read"\)/);
    assert.match(read(page), /<PageHeader /);
  }
  assert.equal(hasRouteAccess("/systems-configurator/integrity", "sales"), true);
  assert.equal(hasRouteAccess("/systems-configurator/integrity", "quality"), false);
  assert.equal(integrationCommandSchema.safeParse({ command: "configuration", configuration_id: "not-a-uuid" }).success, false);
  assert.equal(integrationCommandSchema.safeParse({ command: "summary", company_id: "x" }).success, false, "company never comes from the client");
  assert.equal(integrationCommandSchema.safeParse({ command: "summary", area: "money" }).success, false);
  assert.match(read("lib/navigation/app-destinations.ts"), /\/systems-configurator\/integrity/);
});

// Deterministic pseudo-random cases (no flaky seeds).
function lcg(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

test("P14 audit: cut optimization conserves every cut and every millimetre, never overfills a bar, and leaves over-length cuts unplaced", () => {
  const rand = lcg(45);
  for (let run = 0; run < 150; run += 1) {
    const stockLengthMm = [5800, 6000, 6400][run % 3];
    const settings = { stockLengthMm, sawKerfMm: [0, 3, 4.5][run % 3], minimumReusableLeftoverMm: 500 };
    const cuts = Array.from({ length: 1 + Math.floor(rand() * 6) }, (_, k) => ({
      id: `c${run}-${k}`, profileCode: `P${k % 2}`, profileName: `Profile ${k % 2}`, componentRole: k % 2 ? "sash" : "frame",
      cutLengthMm: Math.round(200 + rand() * (k === 5 ? stockLengthMm + 500 : stockLengthMm - 300)), quantity: 1 + Math.floor(rand() * 8)
    }));
    const result = optimizeProfileCuts(cuts, settings);
    for (const profile of result.profiles) {
      const expected = cuts.filter((c) => c.profileCode === profile.profileCode).reduce((n, c) => n + c.quantity, 0);
      const placed = profile.bars.reduce((n, bar) => n + bar.cuts.length, 0);
      assert.equal(placed + profile.unplacedCuts.length, expected, `run ${run} ${profile.profileCode}: every cut is placed or reported`);
      for (const bar of profile.bars) {
        const material = bar.cuts.reduce((n, c) => n + c.cutLengthMm + c.kerfBeforeMm, 0);
        assert.ok(material <= bar.stockLengthMm + 1e-6, `run ${run}: bar ${bar.barNumber} is not overfilled`);
        // Audit finding P14-A2: a bar's usedLengthMm includes saw kerf and its wasteMm counts that kerf again, so
        // used + waste exceeds the bar by the kerf. The identity that holds (and that the run totals use) is
        // cut lengths + waste (kerf and short offcut) + reusable offcut = bar length.
        const cutsOnly = bar.cuts.reduce((n, c) => n + c.cutLengthMm, 0);
        assert.ok(Math.abs(cutsOnly + bar.wasteMm + bar.reusableLeftoverMm - bar.stockLengthMm) < 0.02, `run ${run}: cuts + waste + reusable offcut = stock length`);
        assert.ok(bar.reusableLeftoverMm === 0 || bar.reusableLeftoverMm >= settings.minimumReusableLeftoverMm);
        assert.ok(bar.cuts.every((c) => c.cutLengthMm <= bar.stockLengthMm));
      }
    }
    for (const cut of cuts.filter((c) => c.cutLengthMm > stockLengthMm)) {
      const profile = result.profiles.find((p) => p.profileCode === cut.profileCode);
      assert.ok(profile?.unplacedCuts.some((u) => u.cutLengthMm === cut.cutLengthMm), `run ${run}: a cut longer than the bar is never placed`);
    }
  }
});

const dxf = (entities, units = 4) => ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", String(units), "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", ...entities, "0", "ENDSEC", "0", "EOF"].join("\n");
const rect = (x, y, w, h) => ["0", "LWPOLYLINE", "90", "4", "70", "1", "10", String(x), "20", String(y), "10", String(x + w), "20", String(y), "10", String(x + w), "20", String(y + h), "10", String(x), "20", String(y + h)];

test("P14 audit: DXF section area, voids, arcs and units read exactly, and kg/m follows area × density", () => {
  const hollow = readDxf(dxf([...rect(0, 0, 100, 50), ...rect(10, 10, 80, 30)]));
  assert.ok(hollow.ok);
  assert.equal(hollow.geometry.net_area_mm2, 2600);
  assert.equal(hollow.geometry.void_count, 1);
  assert.equal(hollow.geometry.outer_perimeter_mm, 300);
  assert.equal(kgPerMetre(hollow.geometry.net_area_mm2, 2700), 7.02);

  const tube = readDxf(dxf(["0", "CIRCLE", "10", "0", "20", "0", "40", "25", "0", "CIRCLE", "10", "0", "20", "0", "40", "22"]));
  assert.ok(tube.ok);
  assert.ok(Math.abs(tube.geometry.net_area_mm2 - Math.PI * (25 ** 2 - 22 ** 2)) < 0.01, "circle areas are exact, not polygon approximations");

  const inches = readDxf(dxf(rect(0, 0, 2, 1), 1));
  assert.ok(inches.ok);
  assert.ok(Math.abs(inches.geometry.net_area_mm2 - 2 * 25.4 * 25.4) < 1e-6, "inch drawings are converted to mm");

  const open = readDxf(dxf(["0", "LINE", "10", "0", "20", "0", "11", "10", "21", "0"]));
  assert.equal(open.ok, false, "an outline that does not close gives no area rather than a guess");
  assert.equal(readDxf("binary\u0000junk").ok, false);
});
