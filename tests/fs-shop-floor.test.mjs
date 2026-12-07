import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { DEPARTMENTS, FLOOR_OFFLINE_COMMANDS, FLOOR_READS, PERMIT_PRECAUTIONS, STATIONS, STATION_WORK, fitWithin, floorCommands, indianDate, indianDateTime, indianNumber,
  machineLabel, mediaExtension, mediaPath, minutesSince, parseFloorScan, permitWindowProblem, pinProblem } from "../lib/floor/shop-floor.ts";
import { FLOOR_MESSAGES, floorPair } from "../lib/i18n/floor.ts";
import { SHOP_FLOOR_EN, SHOP_FLOOR_HI } from "../lib/i18n/floor-shop.ts";
import { hasRouteAccess, isProtectedPath } from "../lib/auth/route-permissions.ts";
import { OFFLINE_COMMANDS, offlineCommands } from "../lib/autopilot-batch6/commands.ts";
import { languageCommands } from "../lib/autopilot-batch9/commands.ts";

// Shop floor operation and safety (FS-33, FS-34, FS-35, FS-59, FS-60, FS-87): the pure rules the screens apply, the
// parity between the screens' lists and the database gateway, routes, the installable app and the labels.
const code = file => readFileSync(file, "utf8").split(/\r?\n/).filter(line => !/^\s*\/\//.test(line)).join("\n");
const migration = readFileSync("supabase/migrations/20261128100000_fs_shop_floor_safety.sql", "utf8");
const gateway = migration.slice(migration.indexOf("create or replace function public.ap_floor"), migration.indexOf("revoke all on function public.ap_floor"));
const U = "0f5f0000-0000-4000-8000-000000000001";

test("FS-33 QR labels: a press label and an operator badge are told apart; anything else is refused", () => {
  assert.equal(machineLabel(U), `EOS-M:${U}`);
  assert.deepEqual(parseFloorScan(` EOS-M:${U.toUpperCase()} `), { kind: "machine", id: U });
  assert.deepEqual(parseFloorScan("op-ab12cd34ef"), { kind: "badge", code: "OP-AB12CD34EF" });
  for (const raw of ["EOS-M:not-a-uuid", "OP-SHORT", "B-2045-0007", "", "https://example.com"]) assert.deepEqual(parseFloorScan(raw), { kind: "unknown" }, raw);
});

test("FS-33 PIN rule matches the database: 4-6 digits, not one repeated digit, not a run", () => {
  for (const pin of ["4826", "583190", "90210"]) assert.equal(pinProblem(pin), null, pin);
  for (const pin of ["1111", "000000", "1234", "123456", "4321", "0123"]) assert.match(pinProblem(pin), /harder to guess/, pin);
  for (const pin of ["12", "1234567", "12a4", ""]) assert.match(pinProblem(pin), /4 to 6 digits/, pin);
  assert.match(gateway, /'1234', '12345', '123456', '4321', '54321', '654321', '0123', '01234', '012345'/);
  assert.match(gateway, /extensions\.crypt\(v_text, extensions\.gen_salt\('bf', 8\)\)/, "PINs are stored as bcrypt hashes");
});

test("FS-60 permit window: at most 12 hours, end after start, not starting in the past", () => {
  const now = new Date("2026-11-28T10:00:00+05:30");
  assert.equal(permitWindowProblem(new Date("2026-11-28T10:05:00+05:30"), new Date("2026-11-28T22:05:00+05:30"), now), null);
  assert.match(permitWindowProblem(new Date("2026-11-28T10:05:00+05:30"), new Date("2026-11-28T22:06:00+05:30"), now), /12 hours/);
  assert.match(permitWindowProblem(new Date("2026-11-28T10:05:00+05:30"), new Date("2026-11-28T10:05:00+05:30"), now), /after the start/);
  assert.match(permitWindowProblem(new Date("2026-11-28T08:30:00+05:30"), new Date("2026-11-28T12:00:00+05:30"), now), /past/);
  // The precaution lists are the database's own.
  for (const [type, keys] of Object.entries(PERMIT_PRECAUTIONS)) {
    assert.match(migration, new RegExp(`when '${type}' then array\\[${Object.keys(keys).map(k => `'${k}'`).join(", ")}\\]`), type);
  }
});

test("FS-87 photo sizing and storage paths", () => {
  assert.deepEqual(fitWithin(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(3000, 4000, 1600), { width: 1200, height: 1600 });
  assert.deepEqual(fitWithin(800, 600), { width: 800, height: 600 }, "never enlarged");
  assert.equal(mediaExtension("audio/webm;codecs=opus"), "webm");
  assert.equal(mediaExtension("audio/mp4"), "m4a");
  assert.equal(mediaExtension("application/pdf"), null);
  const path = mediaPath("11111111-1111-4111-8111-111111111111", "safety_incident", U, "22222222-2222-4222-8222-222222222222", "image/jpeg");
  assert.equal(path, `11111111-1111-4111-8111-111111111111/safety_incident/${U}/22222222-2222-4222-8222-222222222222.jpg`);
  assert.match(path, new RegExp(gateway.match(/v_path !~ '(\^\[0-9a-f-\]\{36\}\/\[a-z_\]\+[^']+)'/)[1].replace(/\\\./g, "\\.")), "the path matches the database's pattern");
});

test("FS-35 Indian formats: DD-MM-YYYY in India time and lakh grouping", () => {
  assert.equal(indianDate("2026-11-28"), "28-11-2026");
  assert.equal(indianDate("2026-11-27T20:00:00Z"), "28-11-2026", "after 18:30 UTC it is the next day in India");
  assert.equal(indianDateTime("2026-11-28T03:30:00Z"), "28-11-2026 09:00");
  assert.equal(indianNumber(1234567.5, 1), "12,34,567.5");
  assert.equal(indianNumber(null), "—");
  assert.equal(minutesSince("2026-11-28T10:00:00Z", Date.parse("2026-11-28T10:07:59Z")), 7);
  assert.equal(minutesSince("2026-11-28T10:10:00Z", Date.parse("2026-11-28T10:07:59Z")), 0);
});

test("FS-35 bilingual: every new label in both languages; 'Both' shows the other language under key buttons", () => {
  assert.deepEqual(Object.keys(SHOP_FLOOR_HI).sort(), Object.keys(SHOP_FLOOR_EN).sort());
  for (const [k, v] of Object.entries(SHOP_FLOOR_EN)) {
    assert.ok(FLOOR_MESSAGES.en[k] === v && FLOOR_MESSAGES.hi[k] === SHOP_FLOOR_HI[k], `${k} is in the floor catalogue`);
    assert.deepEqual((SHOP_FLOOR_HI[k].match(/\{\w+\}/g) ?? []).sort(), (v.match(/\{\w+\}/g) ?? []).sort(), `${k} placeholders`);
  }
  // Shop-floor words stay as the floor says them.
  for (const k of ["sf.stationHelp.press", "sf.dept.die_shop"]) assert.match(SHOP_FLOOR_HI[k], /billet|die/, k);
  assert.deepEqual(floorPair("hi", true)("sf.dept.maintenance"), { main: "मेंटेनेंस", other: "Maintenance" });
  assert.deepEqual(floorPair("en", true)("sf.called", { dept: "Quality", n: 2 }), { main: "Quality called. 2 notified.", other: "Quality को बुलाया। 2 को सूचना गई।" });
  assert.deepEqual(floorPair("hi", false)("sf.ack"), { main: "आ रहा हूँ", other: null });
  assert.deepEqual(floorPair("en", true)("sf.chk.ok"), { main: "OK", other: "ठीक" });
  assert.equal(languageCommands.set.safeParse({ language: "hi", bilingual: true }).success, true);
  assert.match(code("app/api/floor-language/route.ts"), /bilingual: z\.boolean\(\)\.optional\(\)/);
  assert.match(code("components/modules/autopilot-batch9/floor-language.tsx"), /"both"/);
});

test("FS-34 offline queue: the same three floor entries are allowed in the screens and in public.ap_offline", () => {
  for (const command of FLOOR_OFFLINE_COMMANDS) {
    assert.ok(OFFLINE_COMMANDS.some(([r, c]) => r === "ap_floor" && c === command), command);
    assert.match(migration, new RegExp(`\\('ap_floor', '${command}'\\)`), command);
  }
  const entry = { request_id: U, rpc: "ap_floor", command: "help_raise", payload: { request_id: U, department: "quality", station: "qc_bench" } };
  assert.equal(offlineCommands.submit.safeParse(entry).success, true);
  assert.equal(offlineCommands.submit.safeParse({ ...entry, command: "ppe_issue" }).success, false, "PPE and approvals are never queued");
  // The queued payload is validated as the command it carries.
  assert.equal(floorCommands.help_raise.safeParse(entry.payload).success, true);
  assert.equal(floorCommands.help_raise.safeParse({ ...entry.payload, department: "canteen" }).success, false);
});

test("FS-34 installable app: manifest, service worker that never caches data or writes, offline page, sign-out clears kept pages", () => {
  const manifest = code("app/manifest.ts");
  for (const s of ['display: "standalone"', 'start_url: "/floor"', "/icons/icon-192.png", "/icons/icon-512.png", 'purpose: "maskable"']) assert.ok(manifest.includes(s), s);
  for (const icon of ["icon-192.png", "icon-512.png", "icon-maskable-512.png"]) {
    const bytes = readFileSync(`public/icons/${icon}`);
    assert.equal(bytes.subarray(1, 4).toString(), "PNG", icon);
    assert.equal(bytes.readUInt32BE(16), Number(icon.match(/(\d+)\.png/)[1]), `${icon} width`);
  }
  const sw = readFileSync("public/sw.js", "utf8");
  assert.match(sw, /if \(request\.method !== "GET"\) return;/);
  assert.match(sw, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(sw, /response\.ok && !response\.redirected/, "a redirect to sign-in is never kept as a floor page");
  assert.match(sw, /"clear-pages"/);
  assert.ok(existsSync("public/offline.html"));
  assert.match(code("components/layout/logout-button.tsx"), /clearFloorDeviceData\(\)/);
  assert.match(code("components/modules/production/workstation.tsx"), /clearFloorDeviceData\(\)/);
});

test("FS-33 / FS-87: this site may use the camera and microphone; voice notes can play", () => {
  const config = code("next.config.ts");
  assert.match(config, /camera=\(self\), microphone=\(self\), geolocation=\(\)/);
  assert.doesNotMatch(config, /camera=\(\), microphone=\(\)/, "the old policy blocked QR scanning and dictation");
  assert.match(code("lib/security/content-security-policy.ts"), /media-src 'self' blob: https:\/\/\*\.supabase\.co/);
});

test("Routes: floor and safety pages exist, are protected and follow the gateway's roles", () => {
  for (const page of ["floor", "floor/[station]", "floor/help", "floor/help/database", "floor/pin", "floor/labels", "floor/sync", "safety", "safety/database", "safety/new", "safety/[id]",
    "safety/permits", "safety/permits/new", "safety/permits/[id]", "safety/checklists", "safety/checklists/database", "safety/ppe"]) assert.ok(existsSync(`app/(dashboard)/${page}/page.tsx`), page);
  for (const path of ["/floor", "/floor/press", "/safety", "/safety/new"]) assert.ok(isProtectedPath(path), path);
  assert.equal(hasRouteAccess("/floor/press", "production"), true);
  assert.equal(hasRouteAccess("/floor/help", "viewer"), true);
  assert.equal(hasRouteAccess("/safety/new", "viewer"), false, "viewers read but do not report");
  assert.equal(hasRouteAccess("/safety/new", "dispatch"), true);
  assert.equal(hasRouteAccess("/floor/sync", "production"), false);
  assert.equal(hasRouteAccess("/floor/sync", "factory_manager"), true);
  assert.equal(hasRouteAccess("/safety/ppe", "sales"), false);
  assert.equal(hasRouteAccess("/safety/ppe", "inventory_manager"), true);
  assert.equal(hasRouteAccess("/floor", "dealer_admin"), false);
  // Station links point at real pages.
  for (const s of STATIONS) { const w = STATION_WORK[s]; if (w) assert.ok(existsSync(`app/(dashboard)${w.href}/page.tsx`), `${s} → ${w.href}`); }
  assert.deepEqual([...DEPARTMENTS], ["maintenance", "die_shop", "quality", "material"]);
});

test("Gateway parity: every screen command exists in public.ap_floor and every read is a read", () => {
  for (const command of Object.keys(floorCommands)) assert.match(gateway, new RegExp(`'${command}'`), command);
  for (const read of FLOOR_READS) assert.ok(Object.hasOwn(floorCommands, read), read);
  assert.match(code("lib/actions/autopilot.ts"), /ap_floor: floorCommands/);
  // Tables are gateway-only: RLS on, no grants except the two live read policies.
  assert.match(migration, /execute format\('revoke all on public\.%I from public, anon, authenticated', t\)/);
  assert.match(migration, /grant select on public\.floor_help_calls, public\.safety_incidents to authenticated;/);
  assert.doesNotMatch(migration, /grant (insert|update|delete)/i);
  assert.doesNotMatch(migration, /drop table|drop column/i, "additive only");
});

test("Integration: wall turns amber on help calls, mobile hub links the floor, breakdowns take photos and voice", () => {
  const wall = code("components/modules/intelligence/wall.tsx");
  assert.match(wall, /floorCall<FloorWall>\("wall"\)/); assert.match(wall, /border-amber-500 bg-amber-50/); assert.match(wall, /"floor_help_calls", "safety_incidents"/);
  assert.match(code("app/(dashboard)/mobile/page.tsx"), /href="\/floor"/);
  assert.match(code("components/modules/maintenance/maintenance-workspace-client.tsx"), /<RecordMedia parentKind="breakdown"/);
  assert.match(code("lib/realtime/live.ts"), /"floor_help_calls", "safety_incidents"/);
  assert.match(code("lib/navigation/app-destinations.ts"), /href: "\/floor", label: "Shop floor"/);
  assert.match(code("lib/navigation/app-destinations.ts"), /href: "\/safety", label: "Safety"/);
});
