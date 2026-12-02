// Evidence for the events and communication workstream (FS-13/36/48/78/86/127): seeds a replayed local database with
// synthetic records, runs the real tick, delivery runner and signed webhook calls, drives the screens in Chromium and
// writes screenshots to docs/evidence/FS_EVENTS_COMMUNICATION. Synthetic data only; no hosted database is involved.
// Usage: node --no-warnings --experimental-strip-types scripts/fs-events-communication-capture.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createCommsBrowserFixture } from "./lib/fs-events-communication-browser-fixture.mjs";
import { commsScreens, seedComms } from "./lib/fs-events-communication-seed.mjs";

const OUT = "docs/evidence/FS_EVENTS_COMMUNICATION";
mkdirSync(OUT, { recursive: true });
const fx = await createCommsBrowserFixture();
await fx.start();
const data = await fx.run(() => seedComms(fx));
const s = commsScreens(fx, data);
const browser = await chromium.launch();
const shots = [], errors = [], checks = [];

async function page(width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: width < 600 });
  const p = await context.newPage();
  p.on("pageerror", e => errors.push(`${p.url()}: ${e.message}`));
  p.on("console", m => { if (m.type() === "error") errors.push(`${p.url()}: ${m.text()}`); });
  return p;
}
async function open(p, url, ready) { await p.goto(url); await p.getByText(ready, { exact: false }).first().waitFor({ timeout: 30000 }); await p.waitForTimeout(500); }
async function shot(p, name, fullPage = true) { const path = `${OUT}/${name}.png`; await p.screenshot({ path, fullPage }); shots.push(path); }
const check = (ok, what) => { checks.push(`${ok ? "ok" : "FAIL"} - ${what}`); if (!ok) errors.push(`check failed: ${what}`); };
async function noHorizontalScroll(p, name) { const wide = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); check(wide <= 1, `${name}: no sideways scroll at phone width (${wide}px)`); }

// 1. Event console: subscribers, a failure with Retry, events by type, latest events.
let p = await page(1280); await open(p, s.events, "Latest events"); await shot(p, "01-event-console-1280");
check(await p.getByText("Failures and retries").isVisible(), "the failed analytics delivery is listed with Retry");
p = await page(390, 844); await open(p, s.eventsFm, "Latest events"); await shot(p, "01-event-console-factory-manager-390"); await noHorizontalScroll(p, "event console");
check(!(await p.getByRole("button", { name: "Retry" }).count()), "a factory manager sees failures but cannot retry");

// 2. The breakdown: a task, act-now alerts, the re-plan task listing the job at risk, the analytics count.
p = await page(1280); await open(p, s.event, "Subscribers"); await shot(p, "02-breakdown-event-detail");
check(await p.getByText("Jobs on the press").isVisible(), "the schedule subscriber reports the jobs on the stopped press");

// 3. Event database, filtered and paged by the database.
p = await page(1280); await open(p, s.eventsDb, "Event database");
await p.getByLabel("Event type").selectOption("machine.breakdown"); await p.getByText("1 record").waitFor(); await shot(p, "03-event-database-filtered");
await p.getByLabel("Event type").selectOption(""); await p.getByLabel("A delivery that is").selectOption("failed"); await p.locator("td", { hasText: "Invoice issued" }).first().waitFor();
await shot(p, "03b-event-database-failed-deliveries");

// 4. Notifications inbox: urgency levels; "I'm on it" acknowledges an act-now alert; the escalation reached the supervisor.
p = await page(1280); await open(p, s.inboxFm, "Notifications"); await shot(p, "04-inbox-act-now-before-ack");
await p.getByRole("button", { name: "I'm on it" }).first().click(); await p.getByText("Acknowledged").first().waitFor(); await shot(p, "04b-inbox-acknowledged");
p = await page(390, 844); await open(p, s.inboxPm, "Not acknowledged"); await shot(p, "04c-escalation-to-production-manager-390"); await noHorizontalScroll(p, "inbox");

// 5. Alert settings: channels per level with the role's required push locked, quiet hours, digest, WhatsApp, push.
p = await page(1280); await open(p, s.prefs, "How each level reaches you"); await shot(p, "05-alert-settings-1280");
check(await p.getByText("(required for your role)").first().isVisible(), "push is locked on for the factory manager's act-now alerts");
await p.getByLabel("Send my digest at").selectOption("19"); await p.getByRole("button", { name: "Save my settings" }).click(); await p.getByText("Saved. New alerts follow").waitFor();
await shot(p, "05b-alert-settings-saved", false);
p = await page(390, 844); await open(p, s.prefs, "How each level reaches you"); await shot(p, "05c-alert-settings-390"); await noHorizontalScroll(p, "alert settings");

// 6. Monthly review: open rate per type, digest only / off, escalation minutes, act-now rules per role.
p = await page(1280); await open(p, s.review, "Which alerts are opened"); await shot(p, "06-notification-review");

// 7. Delivery outbox: push, email, WhatsApp, held for quiet hours, skipped with the reason.
p = await page(1280); await open(p, s.deliveries, "Alert deliveries"); await p.locator("td").first().waitFor(); await shot(p, "07-alert-deliveries");
await p.getByLabel("Channel").selectOption("push"); await p.locator("td", { hasText: "Phone / browser push" }).first().waitFor(); await shot(p, "07b-alert-deliveries-push");

// 8. WhatsApp Business: provider, message types with approved templates and switches.
p = await page(1280); await open(p, s.business, "Message types"); await shot(p, "08-whatsapp-business-console");
p = await page(390, 844); await open(p, s.business, "Message types"); await shot(p, "08b-whatsapp-business-console-390"); await noHorizontalScroll(p, "WhatsApp console");

// 9. Outbox with delivered and read ticks from the signed webhook; replies with the approval button decision.
p = await page(1280); await open(p, s.outbox, "WhatsApp outbox"); await p.locator("span", { hasText: /^delivered$/ }).first().waitFor(); await shot(p, "09-whatsapp-outbox");
await p.getByLabel("Type").selectOption("dispatch_notice"); await p.locator("span", { hasText: /^read$/ }).first().waitFor(); await shot(p, "09b-whatsapp-outbox-dispatch-notice-read");
p = await page(1280); await open(p, s.replies, "WhatsApp replies"); await p.getByText("Approved by button").waitFor(); await shot(p, "10-whatsapp-replies-and-approval-button");

// 11. Customer record: consent with how they agreed, and the conversation.
p = await page(1280); await open(p, s.customer, "Conversation"); await shot(p, "11-customer-whatsapp-panel");
p = await page(390, 844); await open(p, s.customer, "Conversation"); await shot(p, "11b-customer-whatsapp-panel-390"); await noHorizontalScroll(p, "customer panel");

// 12. Scheduled reports: the list, a new one from a list view, and the detail with sent and skipped runs.
p = await page(1280); await open(p, s.schedules, "Open invoices for follow-up"); await shot(p, "12-scheduled-reports");
p = await page(1280); await open(p, s.scheduleNew, "Recipients (1 to 20)"); await p.getByText("First send").waitFor(); await shot(p, "12b-schedule-this-view");
p = await page(1280); await open(p, s.schedule, "Recent sends"); await p.getByText("The recipient cannot open this list").waitFor(); await shot(p, "12c-schedule-runs-sent-and-skipped");
p = await page(1280); await open(p, s.scheduleWa, "Recent sends"); await shot(p, "12d-whatsapp-report-schedule");

// 13. The Excel files: the emailed attachment and the WhatsApp download link, opened from the generated .xlsx.
p = await page(1280, 600); await open(p, s.excelEmail, "opened from the generated .xlsx"); await shot(p, "13-excel-emailed-report-opened");
const waLink = fx.outbox.whatsapp.find(m => m.template?.name === "exos_scheduled_report")?.template.components[0].parameters[3].text;
if (waLink) { p = await page(1280, 600); await open(p, waLink, "opened from the generated .xlsx"); await shot(p, "13b-excel-whatsapp-link-opened"); }
p = await page(1280, 600); await open(p, s.exportAccounts, "opened from the generated .xlsx"); await shot(p, "13c-export-to-excel-accounts");
const email = fx.outbox.emails.find(e => e.attachments?.length);
if (email) writeFileSync(`${OUT}/open-invoices-sample.xlsx`, Buffer.from(email.attachments[0].content, "base64"));

check(fx.outbox.pushes.length > 0, `push sent (${fx.outbox.pushes.length})`);
check(fx.outbox.whatsapp.length > 0, `WhatsApp messages sent to the mock Cloud API (${fx.outbox.whatsapp.length})`);
check(fx.outbox.emails.length > 0, `emails sent (${fx.outbox.emails.length})`);
await browser.close();
await fx.rollback(); await fx.close();
writeFileSync(`${OUT}/capture-log.txt`, [`delivery: ${JSON.stringify(data.delivered)}`, ...checks, ...shots.map(x => `shot ${x}`), ...errors.map(e => `error ${e}`)].join("\n") + "\n");
console.log(checks.join("\n")); console.log(`${shots.length} screenshots in ${OUT}`);
if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
