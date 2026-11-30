import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { chromium, expect as playwrightExpect } from "@playwright/test";

const app = new URL(process.env.EOS_FOUNDRY_BASE ?? "http://127.0.0.1:3163");
const dbUrl = new URL(process.env.EOS_FOUNDRY_SUPABASE ?? "http://127.0.0.1:41221");
for (const url of [app, dbUrl]) {
  assert(["127.0.0.1", "localhost"].includes(url.hostname), "Use the disposable local Foundry stack.");
}
const localKey = process.env.EOS_FOUNDRY_ANON_KEY;
assert(localKey, "Set the disposable stack's anonymous key as EOS_FOUNDRY_ANON_KEY.");
const id = number => `60000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const heat = id(12);
const password = "SyntheticFoundry2026!";
const evidence = "docs/evidence/FS_FOUNDRY";
const expect = playwrightExpect.configure({ timeout: 35000 });
mkdirSync(evidence, { recursive: true });
const browser = await chromium.launch({ headless: true });
const errors = [];
const timezoneId = "Asia/Kolkata";

async function open(page, path) {
  const response = await page.goto(new URL(path, app).href, { waitUntil: "load", timeout: 180000 });
  assert(response?.ok(), `Page ${path} returned ${response?.status()}`);
}

async function login(role, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, timezoneId });
  const sessionCookies = new Map();
  const session = createServerClient(dbUrl.href, localKey, {
    cookies: {
      getAll: () => [...sessionCookies.values()],
      setAll: updates => updates.forEach(cookie => sessionCookies.set(cookie.name, cookie))
    }
  });
  const signedIn = await session.auth.signInWithPassword({ email: `foundry-${role}@example.test`, password });
  assert.ifError(signedIn.error);
  await context.addCookies([...sessionCookies.values()].map(({ name, value }) => ({ name, value, url: app.origin })));
  const page = await context.newPage();
  page.setDefaultTimeout(35000);
  page.on("pageerror", error => errors.push(error.message));
  return page;
}

async function api(role) {
  const client = createClient(dbUrl.href, localKey, { auth: { persistSession: false } });
  const login = await client.auth.signInWithPassword({ email: `foundry-${role}@example.test`, password });
  assert.ifError(login.error);
  return client;
}

async function rpc(client, name, payload) {
  const result = await client.rpc(name, payload);
  assert.ifError(result.error);
  return result.data;
}

async function send(device, packet, subjectKind, subjectId, readings, measured = new Date().toISOString()) {
  const payload = { device_id: device.id, packet_id: packet, measured_at: measured, subject_kind: subjectKind, subject_id: subjectId, readings };
  const response = await fetch(new URL("/api/foundry/instruments", app), {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${device.token}` },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return { id: result.id, payload };
}

async function existingPacketTime(client, packet, subjectId) {
  const result = await client.from("foundry_instrument_events").select("measured_at").eq("packet_id", packet).eq("subject_id", subjectId).maybeSingle();
  assert.ifError(result.error);
  return result.data?.measured_at;
}

async function snap(page, file, target) {
  await page.evaluate(() => document.fonts.ready);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${file} overflows the viewport`);
  if (target) await target.screenshot({ path: `${evidence}/${file}.png`, animations: "disabled" });
  else await page.screenshot({ path: `${evidence}/${file}.png`, fullPage: true, animations: "disabled" });
  console.log(`Captured ${file}`);
}

const panel = (page, heading) => page.getByRole("heading", { name: heading, exact: true }).locator("xpath=..");
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
const type = (page, name, value) => page.getByLabel(name, { exact: true }).fill(String(value));
const choose = (page, name, value) => page.getByLabel(name, { exact: true }).selectOption(value);
const dateInIndia = date => new Intl.DateTimeFormat("en-CA", { timeZone: timezoneId, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const localTime = minute => new Date(Date.now() + minute * 60000).toLocaleString("sv-SE", { timeZone: timezoneId }).replace(" ", "T").slice(0, 16);

try {
  const ownerApi = await api("owner");
  const operatorApi = await api("operator");
  const salesApi = await api("sales");
  const owner = await login("owner");
  const operator = await login("operator");
  const quality = await login("quality");
  const step = process.env.EOS_FOUNDRY_STEP ?? "all";
  const heatPath = `/foundry/${heat}`;

  if (["all", "charge"].includes(step)) {
    await open(owner, "/foundry/specifications");
    if (!(await owner.getByText("Demo QC standard 6063", { exact: true }).count())) {
      await type(owner, "Alloy grade", "6063");
      await type(owner, "Omalco standard or procedure reference", "Demo QC standard 6063");
      await owner.locator("textarea[name=limits]").fill("Element,Min,Max,Review band\nSi,0.20,0.60,0.02\nMg,0.45,0.90,0.02");
      await press(owner, "Save draft specification");
      await expect(owner.getByText("Demo QC standard 6063", { exact: true })).toBeVisible();
    }
    await open(quality, "/foundry/specifications");
    if (await quality.getByRole("button", { name: "Approve specification revision" }).count()) {
      await press(quality, "Approve specification revision");
      await expect(quality.getByRole("heading", { name: /6063 · Revision 1 · approved/ })).toBeVisible();
    }
    await snap(quality, "01-alloy-specification", panel(quality, "Specification revisions"));

    const invalid = await operatorApi.rpc("foundry_charge_sheet", { p_heat: heat,
      p_lines: [{ kind: "scrap", lot_id: id(15), kg: 3, reference: "DEMO WRONG" }] });
    assert.equal(invalid.error?.code, "23514");
    assert.match(invalid.error.message, /unsuitable/);
    const denied = await salesApi.rpc("foundry_charge_sheet", { p_heat: heat, p_lines: [] });
    assert.equal(denied.error?.code, "42501");

    const device = await rpc(ownerApi, "configure_foundry_instrument",
      { p_code: "DEMO-SCALE-1", p_label: "Demo platform scale", p_kind: "platform_scale", p_machine: null, p_calibration: "2099-12-31" });
    const captured = await send(device, "charge-butt-030", "heat", heat, { weight_kg: 30, stable: true },
      await existingPacketTime(ownerApi, "charge-butt-030", heat));
    const replay = await send(device, "charge-butt-030", "heat", heat, captured.payload.readings, captured.payload.measured_at);
    assert.equal(replay.id, captured.id, "A packet replay must keep its original record.");
    const authFailure = await fetch(new URL("/api/foundry/instruments", app), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(captured.payload)
    });
    assert.equal(authFailure.status, 401);

    await open(operator, heatPath);
    await expect(operator.getByRole("heading", { name: "Weighed charge sheet" })).toBeVisible();
    await press(operator, "Add charge line");
    await press(operator, "Add charge line");
    for (const [index, number, kg] of [[1, 13, 30], [2, 14, 20], [3, 16, 30]]) {
      const row = operator.locator("fieldset").filter({ has: operator.locator("legend").getByText(`Charge line ${index}`, { exact: true }) });
      await choose(row, "Lot", id(number));
      if (index === 1) await choose(row, "Scale reading", captured.id);
      else {
        await type(row, "Weighed kg", kg);
        await type(row, "Weighing reference", `Demo scale slip C0${index}`);
      }
    }
    await press(operator, "Review weighed charge");
    await expect(operator.getByText("80 kg", { exact: true })).toBeVisible();
    await expect(operator.getByText("0.35%", { exact: true })).toBeVisible();
    await snap(operator, "02-reviewed-heat-charge", panel(operator, "Weighed charge sheet"));
    await press(operator, "Post charge and start melting");
    await expect(operator.getByRole("button", { name: "Mark casting complete" })).toBeVisible();
    const salesRead = await salesApi.from("foundry_charge_sheets").select("id").eq("heat_id", heat);
    assert.ifError(salesRead.error);
    assert.deepEqual(salesRead.data, []);
    console.log("Posted three lots, including a verified device reading. Sales access denied.");
  }

  if (["all", "cast"].includes(step)) {
    await open(operator, heatPath);
    if (await operator.getByRole("button", { name: "Mark casting complete" }).count()) {
      await choose(operator, "Treatment", "degassing");
      await type(operator, "Measured treatment value", 12);
      await type(operator, "Treatment reference", "Demo degassing log DG-02");
      await press(operator, "Log furnace treatment");
      await expect(operator.getByText("degassing · 12 minutes", { exact: true })).toBeVisible();
      await press(operator, "Mark casting complete");
      await expect(operator.getByRole("button", { name: "Post weighed cast result" })).toBeVisible();
      await type(operator, "Good billet count", 2);
      await type(operator, "Weighed good billets kg", 43.6);
      await type(operator, "Weighed rejects kg", 21);
      await type(operator, "Weighed dross kg", 4.4);
      await type(operator, "Documented melt loss kg", 15);
      await type(operator, "Cast weighing reference", "Demo cast slip C-80");
      await type(operator, "Reject reason", "Surface cracks on third billet");
      await press(operator, "Post weighed cast result");
      await expect(operator.getByRole("alert").filter({ hasText: /exceed the charge/i })).toBeVisible();
      await type(operator, "Documented melt loss kg", 11);
      await press(operator, "Post weighed cast result");
      await expect(operator.getByRole("link", { name: "Open dross bin" })).toBeVisible();
    }
    await open(quality, heatPath);
    const lab = panel(quality, "Chemistry and quality decision");
    if (!(await lab.getByText("FAIL", { exact: true }).count())) {
      const csv = "Element,Percent\nSi,0.80\nMg,0.62";
      await lab.locator("input[type=file]").setInputFiles({ name: "demo-spectrometer-fail.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
      await press(lab, "Evaluate and save sample");
      await expect(lab.getByText("FAIL", { exact: true })).toBeVisible();
    }
    await snap(quality, "03-failed-cast-chemistry", lab);
    const premature = await operatorApi.from("foundry_batches").update({ status: "ready" }).eq("id", heat).select();
    assert.equal(premature.error?.code, "23514");

    const spectro = await rpc(ownerApi, "configure_foundry_instrument",
      { p_code: "DEMO-SPEC-1", p_label: "Demo spectrometer", p_kind: "spectrometer", p_machine: null, p_calibration: "2099-12-31" });
    await send(spectro, "cast-retest-001", "heat", heat, { composition: { Si: 0.4, Mg: 0.63 } },
      await existingPacketTime(ownerApi, "cast-retest-001", heat));
    await open(operator, heatPath);
    const operatorLab = panel(operator, "Chemistry and quality decision");
    await operatorLab.getByText("Record chemistry sample", { exact: true }).click();
    await choose(operatorLab, "Sample stage", "retest");
    await operatorLab.getByLabel("Verified spectrometer packet").selectOption({ label: "DEMO-SPEC-1 · cast-retest-001" });
    await press(operatorLab, "Evaluate and save sample");
    await expect(operatorLab.getByText("PASS", { exact: true })).toBeVisible();
    await open(quality, heatPath);
    await press(quality, "Approve passing sample");
    await expect(panel(quality, "Chemistry and quality decision").getByText("Approved", { exact: true })).toBeVisible();
    await snap(quality, "04-approved-spectrometer-retest", panel(quality, "Chemistry and quality decision"));
  }

  if (["all", "oven"].includes(step)) {
    await open(operator, heatPath);
    const oven = panel(operator, "Homogenising furnace");
    if (await oven.getByRole("button", { name: "Load homogenising furnace" }).count()) {
      await choose(oven, "Approved homogenising recipe", id(11));
      await choose(oven, "Furnace", id(10));
      await type(oven, "Actual load time", localTime(-40));
      await type(oven, "Load batch reference", "Demo oven chart HT-043");
      await press(oven, "Load homogenising furnace");
      await expect(oven.getByRole("button", { name: "End furnace run" })).toBeVisible();
      const run = (await operatorApi.from("foundry_homogenising_runs").select("id").eq("heat_id", heat).eq("status", "running").single()).data;
      assert(run?.id);
      const controller = await rpc(ownerApi, "configure_foundry_instrument",
        { p_code: "DEMO-OVEN-1", p_label: "Demo oven controller", p_kind: "oven", p_machine: id(10), p_calibration: "2099-12-31" });
      await send(controller, "temperature-start-560", "homogenising", run.id, { temperature_c: 560 }, new Date(Date.now() - 37 * 60000).toISOString());
      await type(oven, "Observation time", localTime(-10));
      await type(oven, "Temperature °C", 564);
      await type(oven, "Temperature instrument reference", "Backup probe check");
      await press(oven, "Record manual temperature");
      await expect(oven.getByText(/564 °C · manual/)).toBeVisible();
      await type(oven, "Actual unload time", localTime(-5));
      await press(oven, "End furnace run");
      await expect(oven.getByText("ended", { exact: true })).toBeVisible();
    }
    await open(quality, heatPath);
    const qualityOven = panel(quality, "Homogenising furnace");
    if (await qualityOven.getByRole("button", { name: "Record furnace decision" }).count()) {
      await choose(qualityOven, "Quality decision", "release");
      await type(qualityOven, "Furnace decision evidence", "Oven chart and independent probe agree.");
      await press(qualityOven, "Record furnace decision");
    }
    await expect(qualityOven.getByText("released", { exact: true })).toBeVisible();
    await snap(quality, "05-homogenising-release", qualityOven);
    await open(operator, heatPath);
    if (await operator.getByRole("button", { name: "Release heat to billet stock" }).count()) await press(operator, "Release heat to billet stock");
    await expect(operator.getByText("Released", { exact: true })).toBeVisible();
    const billets = await operatorApi.from("foundry_billets").select("status,measured_weight_kg").eq("foundry_batch_id", heat);
    assert.ifError(billets.error);
    assert.equal(billets.data.filter(row => row.status === "scrap").length, 1);
    assert.equal(billets.data.reduce((sum, row) => sum + Number(row.measured_weight_kg), 0), 43.6);
    await snap(operator, "06-released-heat");
  }

  if (["all", "reports"].includes(step)) {
    await open(operator, `/foundry/scrap/${id(13)}`);
    const yard = panel(operator, "Scrap bin ledger");
    if (!(await yard.getByText(/Demo yard count slip/).count())) {
      await type(yard, "Bin label", "Yard A-03");
      await type(yard, "Physical weight kg", 10);
      await type(yard, "Manual count or slip reference", "Demo yard count slip Y-010");
      await press(yard, "Record bin weighing");
    }
    await expect(yard.getByRole("link", { name: "Open heat" })).toBeVisible();
    await expect(yard.getByText(/Demo yard count slip/)).toBeVisible();
    await snap(operator, "07-scrap-bin-ledger", yard);

    const checkDay = dateInIndia(new Date());
    const monthStart = `${checkDay.slice(0, 7)}-01`;
    const monthOpening = new Date(Date.parse(monthStart) - 86400000).toISOString().slice(0, 10);
    const dayOpening = new Date(Date.parse(checkDay) - 86400000).toISOString().slice(0, 10);
    const existingCounts = (await ownerApi.from("metal_count_sheets").select("close_date").eq("company_id", id(1))).data;
    for (const [day, weights, label] of [[monthOpening, [400, 350, 150, 50, 500, 50, 0], "Demo signed opening count"],
      [dayOpening, [400, 350, 150, 50, 500, 50, 0], "Demo signed daily opening"],
      [checkDay, [480, 394, 150, 50, 500, 71, 4], "Demo signed closing count"]]) {
      if (existingCounts.some(row => row.close_date === day)) continue;
      const record = await rpc(operatorApi, "record_metal_count_sheet", { p_day: day, p_kg: weights, p_reference: label });
      await rpc(ownerApi, "approve_metal_count_sheet", { p_sheet: record });
    }
    await open(owner, `/foundry/reconciliation?tab=plant&date=${checkDay}&period=month`);
    const statement = panel(owner, new RegExp(`^Plant statement · ${monthStart}`));
    await expect(statement.getByText("1,649 kg", { exact: true })).toBeVisible();
    await expect(statement.getByText("0 kg", { exact: true }).first()).toBeVisible();
    await snap(owner, "08-plant-metal-statement", statement);

    await open(owner, `/foundry/reconciliation?tab=melting&date=${checkDay}&period=day`);
    await expect(owner.getByText("Within tolerance", { exact: true })).toBeVisible();
    await snap(owner, "09-stage-melting-balance");
    await open(owner, `/foundry/reconciliation?tab=scrap&date=${checkDay}`);
    await expect(owner.getByText("6063 / dross", { exact: true })).toBeVisible();
    await expect(owner.getByText("6063 / butt end", { exact: true })).toBeVisible();
    await snap(owner, "10-monthly-scrap-bridge");
    await open(owner, "/foundry/instruments");
    await expect(owner.getByText(/charge-butt-030/)).toBeVisible();
    await expect(owner.getByText(/cast-retest-001/)).toBeVisible();
    await snap(owner, "11-instrument-packets", panel(owner, "Verified instrument readings"));

    const mobile = await login("operator", { width: 390, height: 840 });
    await open(mobile, heatPath);
    await expect(mobile.getByText("Released", { exact: true })).toBeVisible();
    await snap(mobile, "12-released-heat-mobile", panel(mobile, "Weighed charge sheet"));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
