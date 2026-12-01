import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, expect } from "@playwright/test";

const base = new URL(process.env.EOS_PRESS_BASE ?? "http://localhost:36571");
assert.match(base.hostname, /^(127\.0\.0\.1|localhost)$/, "Use the local synthetic evidence application.");
const workday = process.env.EOS_PRESS_DAY;
assert.match(workday ?? "", /^\d{4}-\d{2}-\d{2}$/, "Set EOS_PRESS_DAY to the day before the local fixture was loaded.");
const output = "docs/evidence/FS_PRESS_ASSETS";
const id = n => `87000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const errors = [];
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const verify = expect.configure({ timeout: 45000 });

async function open(page, path) {
  const response = await page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded", timeout: 180000 });
  if (response) assert(response.ok(), `${path} returned ${response.status()}`);
  await page.waitForURL(url => url.pathname === new URL(path, base).pathname);
  await page.waitForLoadState("networkidle");
}

async function signIn(role, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: "Asia/Kolkata", locale: "en-IN" });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on("pageerror", error => errors.push(error.message));
  await open(page, "/login");
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => {
    const form = document.querySelector('form:has(input[name="password"])');
    return form && Object.keys(form).some(key => key.startsWith("__reactProps"));
  });
  await page.getByLabel("Email", { exact: true }).fill(`press-${role}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("PressSynthetic2026!");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await page.waitForURL(/\/(?:dashboard|mobile|my-work)(?:[/?].*)?$/, { waitUntil: "domcontentloaded", timeout: 180000 });
  return page;
}

async function shot(page, name, section) {
  await verify(section).toBeVisible();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return document.fonts.ready.then(() => undefined);
  });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} overflows its viewport`);
  await section.screenshot({
    path: `${output}/${name}.png`, animations: "disabled", caret: "initial",
    style: "header.sticky, aside.fixed, nextjs-portal { visibility: hidden !important; }",
  });
  console.log(`Captured ${name}`);
}

async function captureOperations(owner) {
  await open(owner, "/production/floor");
  const report = owner.locator("#shift-oee");
  await verify(report.getByText("Loading shift performance…")).toHaveCount(0);
  await owner.getByLabel("Shift day").fill(workday);
  await verify(report.getByText("76%", { exact: true })).toBeVisible();
  await verify(report.getByText("Mechanical breakdown", { exact: true })).toHaveCount(0);
  await verify(report.getByText("Hydraulic breakdown 15 min")).toBeVisible();
  await shot(owner, "02-oee-desktop", report);

  await open(owner, "/production/handover/" + id(80));
  await verify(owner.getByText("Demo Incoming Supervisor", { exact: false }).first()).toBeVisible();
  const handover = owner.getByRole("heading", { name: "Press shift evidence" }).locator("xpath=ancestor::section[1]");
  await verify(handover.getByText("76%", { exact: true })).toBeVisible();
  await shot(owner, "03-handover-desktop", handover);

  await open(owner, "/energy/press-meters");
  const energy = owner.locator("#asset-energy");
  await verify(energy.getByText("Loading meter readings…", { exact: true })).toHaveCount(0);
  await owner.getByLabel("Meter day").fill(workday);
  await verify(energy.getByText("750 kWh/t", { exact: true })).toBeVisible();
  await verify(energy.getByText("166.67 Sm3/t", { exact: true })).toBeVisible();
  await verify(energy.getByText("336.6 kg/t", { exact: true })).toBeVisible();
  await shot(owner, "06-energy-desktop", energy);

  await open(owner, "/production/" + id(22));
  const stages = owner.locator("#post-press-stages");
  await verify(stages.getByText("13.5 HW / 12 HW minimum", { exact: false })).toBeVisible();
  await verify(stages.getByText("420 kg good · 20 kg loss · 440 kg in", { exact: true })).toBeVisible();
  await shot(owner, "07-post-press-desktop", stages);

  await open(owner, "/foundry/" + id(37));
  const charge = owner.getByRole("region", { name: "Recycled content" });
  await verify(charge.getByText("40%", { exact: true })).toBeVisible();
  await shot(owner, "08-recycled-content-desktop", charge);

  await open(owner, "/production/maintenance");
  await owner.getByLabel("Press", { exact: true }).selectOption(id(12));
  await owner.getByLabel("Asset", { exact: true }).selectOption("press");
  await owner.getByLabel("Task", { exact: true }).fill("Inspect hydraulic return filter");
  await owner.getByLabel("Counted in", { exact: true }).selectOption("calendar_days");
  await owner.getByLabel("Interval", { exact: false }).fill("7");
  await owner.getByLabel("Checklist items, one per line").fill("Check differential pressure\nInspect seal and return line");
  await owner.getByRole("button", { name: "Save plan", exact: true }).click();
  await verify(owner.getByText("Plan saved. Its counter starts now.")).toBeVisible();

  const operator = await signIn("operator", 390);
  await open(operator, "/production/maintenance");
  const task = operator.getByRole("listitem").filter({ hasText: "Inspect hydraulic return filter" });
  await task.getByRole("button", { name: "Record completion" }).click();
  await task.getByLabel("What was done").fill("Verified both checks during the weekday service");
  const completion = task.getByRole("button", { name: "Save", exact: true });
  await verify(completion).toBeDisabled();
  // Keyboard and label associations are exercised on the same controls used by the operator.
  const firstCheck = task.getByRole("checkbox", { name: "Check differential pressure" });
  await firstCheck.focus();
  await operator.keyboard.press("Space");
  await verify(firstCheck).toBeChecked();
  await task.getByLabel("Inspect seal and return line").check();
  await verify(completion).toBeEnabled();
  await shot(operator, "04-pm-checklist-phone", task);
  await completion.click();
  await verify(operator.getByText("Completion recorded; the counter restarts.")).toBeVisible();

  await open(operator, "/production/workstation");
  await operator.getByLabel("Station press", { exact: true }).selectOption(id(12));
  await operator.getByRole("button", { name: "Identify operator and open station" }).click();
  const running = operator.getByRole("region", { name: "Running job" });
  await verify(running.getByText("JOB-PRESS-411", { exact: true })).toBeVisible();
  const push = running.getByRole("button", { name: /Billet loaded/ });
  await push.click();
  await running.getByRole("button", { name: "Measure push 1" }).click();
  await running.getByLabel("Breakthrough pressure (bar)").fill("164");
  await running.getByLabel("Ram speed (mm/s)").fill("2.3");
  await running.getByLabel("Runout length (m)").fill("23.75");
  await running.getByLabel("Butt weight (kg)").fill("5");
  await running.getByLabel("Total output (kg)").fill("40");
  await running.getByLabel("Good output (kg)").fill("38");
  await running.getByRole("button", { name: "Save billet measurements" }).click();
  await verify(running.getByText("Billet measurements saved.", { exact: true })).toBeVisible();
  await verify(running.getByText("38 kg good / 40 kg total", { exact: false })).toBeVisible();
  await verify(running.getByText(/B-6063-041/)).toBeVisible();
  await verify(running.getByRole("button", { name: /Finish job/ })).toBeEnabled();
  await shot(operator, "01-workstation-phone", running);

  await running.getByRole("button", { name: "Die change", exact: true }).click();
  await running.getByRole("button", { name: "Start stoppage", exact: true }).click();
  await verify(push).toBeDisabled();
  await running.getByRole("button", { name: "Resume press", exact: true }).click();
  await verify(push).toBeEnabled();

  await running.getByRole("button", { name: "Stoppage", exact: true }).click();
  await running.getByLabel("Stoppage reason").selectOption("hydraulic");
  await running.getByLabel("Stoppage details").fill("Hydraulic pressure fell during the run");
  await running.getByRole("button", { name: "Start stoppage", exact: true }).click();
  await verify(operator.getByRole("link", { name: "Open held job" })).toBeVisible();
  const station = operator.getByRole("region", { name: "Station work queue" });
  await verify(station.getByText("on hold / 480 kg", { exact: true })).toBeVisible({ timeout: 8000 });
  await shot(operator, "05-breakdown-phone", station);

  await open(owner, "/machines/" + id(12));
  const machine = owner.locator("#asset-performance");
  await verify(machine.getByText(/Hydraulic pressure fell during the run/)).toBeVisible();
  await verify(machine.getByRole("link", { name: "JOB-PRESS-411" }).first()).toBeVisible();
  await verify(machine.getByText("Reorder", { exact: true })).toBeVisible();
  await shot(owner, "09-machine-desktop", machine);
}

try {
  const owner = await signIn("owner", 1440);
  if (!process.argv.includes("--dies-only")) await captureOperations(owner);
  await open(owner, "/dies/" + id(16));
  const health = owner.locator("#die-health");
  await verify(health.getByText("520 kg", { exact: true })).toBeVisible();
  await verify(health.getByText("Billets since new", { exact: true })).toBeVisible();
  await shot(owner, "10-die-health-desktop", health);
  await open(owner, "/dies/life");
  await verify(owner.getByRole("link", { name: "D-181", exact: true }).first()).toBeVisible();
  const life = owner.getByRole("heading", { name: "Die life", exact: true }).last().locator("xpath=ancestor::section[1]");
  const dieRow = life.getByRole("listitem").filter({ has: owner.getByRole("link", { name: "D-181", exact: true }) });
  await verify(dieRow.getByText("Order a replacement", { exact: true })).toBeVisible();
  await shot(owner, "11-die-life-desktop", life);

  assert.deepEqual(errors, []);
  console.log("PASS signed-in Chromium press, maintenance, energy, foundry, ageing, handover and die evidence.");
} finally {
  await browser.close();
}
