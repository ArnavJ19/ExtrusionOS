// Evidence for the shop floor operation and safety workstream (FS-33/34/35/59/60/87): seeds a replayed local database
// with synthetic records, drives each flow in Chromium (operator PIN, help call, acknowledge and resolve, wall, incident
// report with a photo, daily check, offline queue and sync, safety office screens) and writes screenshots to
// docs/evidence/FS_SHOP_FLOOR. Synthetic data only; no hosted database is involved.
// Usage: node --no-warnings --experimental-strip-types scripts/fs-shop-floor-capture.mjs
import { mkdirSync } from "node:fs";
import sharp from "sharp";
import { chromium } from "playwright";
import { createShopFloorBrowserFixture } from "./lib/fs-shop-floor-browser-fixture.mjs";
import { seedShopFloor, shopFloorScreens } from "./lib/fs-shop-floor-seed.mjs";

const OUT = "docs/evidence/FS_SHOP_FLOOR";
mkdirSync(OUT, { recursive: true });
const fx = await createShopFloorBrowserFixture();
await fx.start();
const data = await fx.run(() => seedShopFloor(fx));
const s = shopFloorScreens(fx, data);
const browser = await chromium.launch();
const shots = [];
const errors = [];

async function page(width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: width < 600 });
  const p = await context.newPage();
  p.on("pageerror", e => errors.push(`${p.url()}: ${e.message}`));
  p.on("console", m => { if (m.type() === "error") errors.push(`${p.url()}: ${m.text()}`); });
  return p;
}
async function open(p, url, ready) { await p.goto(url); await p.getByText(ready, { exact: false }).first().waitFor({ timeout: 20000 }); await p.waitForTimeout(400); }
async function shot(p, name, fullPage = true) { const path = `${OUT}/${name}.png`; await p.screenshot({ path, fullPage }); shots.push(path); }

// 1. Floor hub (tablet and phone).
let p = await page(1280); await open(p, s.hub, "Pick your station"); await shot(p, "01-floor-hub-1280");
p = await page(390, 844); await open(p, s.hub, "Pick your station"); await shot(p, "01-floor-hub-390");

// 2. Press station in "Both" (Hindi first, English underneath), phone width.
p = await page(390, 844); await open(p, s.stationHi, "मदद बुलाएँ"); await shot(p, "02-press-station-hindi-english-390");

// 3. Shared tablet: operator steps up with a PIN (one wrong try first), chooses Press 1 by name, calls Material.
p = await page(1024, 900); await open(p, s.hub.replace("screen=hub", "screen=station&station=press"), "Call for help");
await p.getByRole("button", { name: /Switch operator/ }).click();
await p.getByLabel("Find name").fill("Suresh"); await p.getByRole("button", { name: /^Suresh Kumar/ }).click();
for (const d of "1357") await p.getByRole("button", { name: d, exact: true }).click();
await p.getByRole("button", { name: /^Done/ }).click(); await p.getByText("Wrong PIN").waitFor();
await shot(p, "03-operator-pin-wrong-try", false);
for (const d of "4826") await p.getByRole("button", { name: d, exact: true }).click();
await p.getByRole("button", { name: /^Done/ }).click(); await p.getByText("Operator: Suresh Kumar").waitFor();
await p.getByLabel("Choose press").selectOption({ label: "Press 1 (1460 T)" });
await p.getByRole("button", { name: /^Maintenance/ }).click(); await p.getByText("already called").waitFor();
await p.getByRole("button", { name: /^Material/ }).click(); await p.getByText("Material called").waitFor();
await shot(p, "04-press-station-operator-help-called");

// 4. Help board: the factory manager acknowledges and resolves the Press 1 maintenance call.
p = await page(1280); await open(p, s.help, "Calls waiting by department");
await shot(p, "05-help-board-live");
const maint = p.locator("section", { has: p.getByRole("heading", { name: "Maintenance" }) });
await maint.getByRole("button", { name: /On my way/ }).click(); await maint.getByText("on the way").waitFor();
await maint.getByRole("button", { name: /^Resolved/ }).click(); await maint.getByLabel("What was done").fill("Container seal replaced, press restarted");
await maint.getByRole("button", { name: /^Done/ }).click(); await maint.getByText("No one is waiting").waitFor();
await shot(p, "06-help-board-after-resolve");

// 5. Wall screen: amber where a team is called, red where the press is stopped, days without a recordable incident.
p = await page(1440); await open(p, s.wall, "days without a recordable incident"); await p.getByText("Material called").waitFor(); await shot(p, "07-wall-help-calls-and-safety");

// 6. Incident report from a phone, Hindi + English, then a photo (5 MB camera shot compressed on the phone).
p = await page(390, 844); await open(p, s.incidentNew, "क्या हुआ?");
await p.getByRole("button", { name: /Near-miss/ }).click(); await p.getByRole("button", { name: /^मध्यम/ }).click();
await p.getByLabel("कहाँ?").fill("Saw station, cutting table");
await p.getByLabel("क्या हुआ? बोलें या लिखें").fill("6 m profile slipped off the saw run-out table and nearly hit the helper's foot.");
await shot(p, "08-incident-report-filled-390");
await p.getByRole("button", { name: /रिपोर्ट भेजें/ }).click(); await p.getByText(/SAF-\d{4}-\d{4}/).first().waitFor();
const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 120, g: 113, b: 108 } } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000"><rect x="600" y="1200" width="2800" height="320" fill="#f59e0b"/><text x="400" y="2400" font-size="180" font-family="Arial" fill="#fff">Synthetic camera photo: saw run-out table</text></svg>`) }]).png().toBuffer();
await p.locator("input[type=file][capture]").setInputFiles({ name: "camera.png", mimeType: "image/png", buffer: big });
await p.getByText("सेव हुआ").waitFor(); await p.locator("figure img").first().waitFor();
await shot(p, "09-incident-sent-photo-saved-390");

// 7. Daily check at packing: one point not OK raises a task for the supervisor.
p = await page(1024, 900); await open(p, s.hub.replace("screen=hub", "screen=station&station=packing"), "Daily safety check");
await p.getByRole("button", { name: /Area daily safety check/ }).click(); await p.getByText("Check each point").waitFor();
const items = p.locator("ol > li");
for (let n = 0; n < await items.count(); n++) await items.nth(n).getByRole("button", { name: /^OK/ }).click();
await items.nth(1).getByRole("button", { name: /^Not OK/ }).click(); await items.nth(1).getByLabel("What is wrong?").fill("Forklift horn not working");
await shot(p, "10-daily-check-filling");
await p.getByRole("button", { name: /Submit check/ }).click(); await p.getByText("a task was raised").waitFor();
await shot(p, "11-daily-check-failed-task-raised", false);

// 8. Offline: a help call made with no signal is kept on the phone, then sent once when the signal returns.
p = await page(390, 844); await open(p, s.hub.replace("screen=hub", "screen=station&station=gate"), "Call for help");
await p.context().setOffline(true);
await p.getByRole("button", { name: /^Quality/ }).click(); await p.getByText("No signal. The call is saved").waitFor(); await p.getByText("1 waiting to sync").waitFor();
await shot(p, "12-offline-call-kept-on-phone-390");
await p.context().setOffline(false); await p.evaluate(() => window.dispatchEvent(new Event("online")));
await p.getByText("1 waiting to sync").waitFor({ state: "detached", timeout: 20000 });
await shot(p, "13-offline-call-synced-390");

// 9. Safety office screens.
for (const [name, url, ready] of [["14-safety-overview", s.safety, "Days without a recordable incident"], ["15-incident-database", s.incidents, "SAF-"],
  ["16-incident-detail-investigation-action-photo", s.incident, "Corrective actions"], ["17-permit-waiting-for-issue", s.permitIssue, "Precautions"],
  ["18-permit-active-signed-on", s.permitActive, "Signed on at site"], ["19-permits-list", s.permits, "PTW-"], ["20-daily-checks-database", s.checkDb, "Furnace daily safety check"],
  ["21-ppe-register", s.ppe, "Issue PPE"], ["22-help-response-times", s.helpDb, "Response time by department"], ["23-refused-offline-entries-supervisor", s.sync, "Why refused"],
  ["24-press-qr-labels", s.labels, "Press QR labels"], ["25-my-pin-and-badges", s.pin, "Operator badges"], ["26-breakdown-photo-voice", s.breakdown, "Photos and voice notes"]]) {
  p = await page(1280); await open(p, url, ready); await shot(p, name);
}

// 10. Bright-light theme on a station (phone).
p = await page(390, 844); await open(p, s.hub.replace("screen=hub", "screen=station&station=furnace"), "Call for help");
await p.getByRole("button", { name: /Bright light/ }).click(); await p.waitForTimeout(300); await shot(p, "27-bright-light-furnace-390");

await browser.close();
await fx.close();
console.log(JSON.stringify({ shots, errors }, null, 2));
