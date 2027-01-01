import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { chromium } from "@playwright/test";
import { sessionCookie } from "../scripts/lib/local-supabase.mjs";

// Drives the real application (proxy, server actions, PDF route) on a replayed local database. Synthetic data only.
// DOCUMENTS_PREVIEW may hold the JSON line of a preview that is already running.
let app, browser, p, i, s; const contexts = new Map();
test.before(async () => {
  if (process.env.DOCUMENTS_PREVIEW) p = JSON.parse(process.env.DOCUMENTS_PREVIEW);
  else {
    app = spawn(process.execPath, ["--no-warnings", "--experimental-strip-types", "scripts/reports-documents-preview.mjs", "--webpack"], { env: { ...process.env, DOCUMENTS_APP_PORT: "4197" }, stdio: ["ignore", "pipe", "pipe"] });
    p = await new Promise((resolve, reject) => { let out = "", at = null; const read = chunk => { out += chunk; at ??= out.split("\n").find(l => l.startsWith('{"base"') && l.endsWith("}")) ?? null; if (at && out.includes("Ready in")) resolve(JSON.parse(at)); }; app.stdout.on("data", read); app.stderr.on("data", read); app.on("exit", code => reject(Error(`preview stopped (${code})\n${out.slice(-1500)}`))); });
  }
  i = p.ids; s = p.seeded; browser = await chromium.launch();
}, { timeout: 180000 });
test.after(async () => { await browser?.close(); app?.kill("SIGINT"); });

async function open(user, path, viewport = { width: 1280, height: 900 }) {
  const key = `${user}${viewport.width}`;
  if (!contexts.has(key)) { const c = await browser.newContext({ viewport }); await c.addCookies([sessionCookie(user, p.port)]); contexts.set(key, c); }
  const page = await contexts.get(key).newPage(); page.setDefaultTimeout(60000); page.problems = [];
  page.on("pageerror", e => page.problems.push(e.message)); page.on("console", m => { if (m.type() === "error") page.problems.push(m.text().slice(0, 300)); });
  await page.goto(p.base + path); await page.locator("h1").first().waitFor(); return page;
}
const done = async page => { assert.deepEqual(page.problems, []); await page.close(); };

test("production creates and fills a sheet, quality verifies it, and it can no longer be edited", { timeout: 170000 }, async () => {
  const page = await open(i.production, "/documents/reports/EXT-13");
  await page.getByRole("button", { name: `JOB-B4-${s.jobs[1].slice(-4)}` }).click(); await page.getByRole("button", { name: "Create document" }).click();
  await page.waitForURL(/\/documents\/generated\//); const path = new URL(page.url()).pathname;
  await page.getByRole("button", { name: "Submit for verification" }).click(); await page.getByText("required items are still missing").waitFor();
  for (const line of [1, 2, 3]) { await page.getByLabel(`Check 1, line ${line}`).fill("1.5"); await page.getByLabel(`Result, line ${line}`).selectOption("OK"); }
  await page.getByLabel(/^Instruments used/).fill("Vernier V-01"); await page.getByLabel(/^Check times/).fill("10:15, 11:15");
  await page.getByRole("button", { name: "Save and submit" }).click(); await page.getByText("These readings cannot be marked OK: Overall width Check 1: 1.5 is outside 59.8 to 60.2").first().waitFor();
  await page.getByLabel("Check 1, line 1").fill("60"); const reason = page.getByLabel(/reason/i); if (await reason.count()) await reason.first().fill("Typed the wrong line");
  await page.getByRole("button", { name: "Save and submit" }).click(); await page.getByText("To verify").first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Verify", exact: true }).count(), 0, "the person who filled it cannot verify it"); await done(page);
  const quality = await open(i.quality, path); await quality.getByRole("button", { name: "Verify", exact: true }).click(); await quality.getByText(/^(Verified|Approved)$/).first().waitFor(); await done(quality);
  const again = await open(i.production, path); assert.equal(await again.getByRole("button", { name: /submit/i }).count(), 0); assert.equal(await again.getByLabel("Check 1, line 1").count(), 0); await done(again);
});

test("a print is only done when a person says the paper came out", { timeout: 120000 }, async () => {
  const page = await open(i.production, "/documents/print-queue"); await page.locator("main span", { hasText: "Waiting to print" }).first().waitFor();
  const popup = page.waitForEvent("popup").catch(() => null); await page.getByRole("button", { name: "Open to print" }).first().click(); await (await popup)?.close();
  await page.getByRole("button", { name: "It printed" }).first().click(); await page.getByText("Nothing is waiting to print.").waitFor(); await page.goto(`${p.base}/documents/print-queue?state=confirmed`); await page.getByText(/Confirmed by Fixture production/).waitFor(); await done(page);
});

test("PDF, spreadsheet, CSV and ZIP downloads are real files", { timeout: 120000 }, async () => {
  const page = await open(i.owner, "/documents"), get = async query => { const r = await page.request.get(`${p.base}/api/pdf/documents?${query}`); assert.equal(r.status(), 200, `${query}: ${r.status()} ${(await r.text()).slice(0, 200)}`); return r.body(); };
  assert.equal((await get(`id=${s.approved}`)).subarray(0, 4).toString(), "%PDF"); assert.equal((await get(`id=${s.approved}&lang=en`)).subarray(0, 4).toString(), "%PDF");
  assert.equal((await get(`id=${s.approved}&format=xlsx`)).subarray(0, 2).toString(), "PK"); assert.match((await get(`id=${s.approved}&format=csv`)).toString(), /EXT-10-20\d\d-/);
  assert.equal((await get(`package=production&id=${s.jobs[0]}&format=zip`)).subarray(0, 2).toString(), "PK"); assert.equal((await get("code=EXT-02")).subarray(0, 4).toString(), "%PDF"); await done(page);
});

test("a viewer reads but cannot create, configure or see finance; nobody signed out gets in", { timeout: 120000 }, async () => {
  const page = await open(i.viewer, "/documents/reports/EXT-02"); assert.equal(await page.getByRole("button", { name: "Create document" }).count(), 0);
  await page.goto(`${p.base}/documents/reports/FIN-01`); assert.equal(await page.getByRole("button", { name: "Create document" }).count(), 0);
  assert.ok((await page.request.get(`${p.base}/api/pdf/documents?code=FIN-01`)).status() >= 400); await page.close();
  const out = await browser.newContext(), r = await out.request.get(`${p.base}/api/pdf/documents?id=${s.approved}`, { maxRedirects: 0 }); assert.ok(r.status() >= 300); await out.close();
});

test("a phone shows every main screen without sideways scrolling", { timeout: 170000 }, async () => {
  for (const path of ["/documents", "/documents/library", `/documents/generated/${s.open}`, "/documents/pending", "/documents/print-queue", "/documents/reports/EXT-02"]) {
    const page = await open(i.production, path, { width: 390, height: 844 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path); await done(page);
  }
});
