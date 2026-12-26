import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

const origin = "https://floor-adoption.invalid";
const company = "7e500000-0000-4000-8000-000000000001";
const operator = "7e500000-0000-4000-8000-000000000002";
const press = "7e500000-0000-4000-8000-000000000003";
const job = "7e500000-0000-4000-8000-000000000004";
const snapshot = {
  company_id: company, user_id: operator, fetched_at: "2026-12-05T23:30:00Z", truncated: false,
  shift: { code: "C", shift_date: "2026-12-05", starts_at: "2026-12-05T16:30:00Z", ends_at: "2026-12-06T00:30:00Z" },
  jobs: [{ id: job, job_number: "PRESS-62", status: "ready", machine_id: press, machine_name: "Press 1" }],
};

let browser;
let assets;
test.before(async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const boundaries = {
    "next/link": `import React from "react"; export default function Link({ href, children, prefetch, ...props }) { return <a href={href} {...props}>{children}</a> }`,
    "@/lib/actions/autopilot": "export const autopilotAction = async () => { throw Error('Unexpected floor write') }",
    "@/lib/actions/fs-batch4": "export async function fsBatch4Action(rpc, command, payload) { window.failureReports.push({rpc, command, payload}) }",
    "@/lib/supabase/browser": `export function createClient() {
      return {storage: {from: bucket => ({
        exists: async () => ({data: Boolean(window.attachment), error: null}),
        upload: async (path, file, options) => {
          window.attachment = file;
          window.uploadCall = {bucket, path, options};
          return {error: new Error("Reply lost")};
        },
        download: async () => ({data: window.attachment, error: null}),
      })}};
    }`,
  };
  const all = await build({
    stdin: { loader: "tsx", resolveDir: root, contents: `
      import { createRoot } from "react-dom/client";
      import GlobalError from "./app/global-error";
      import { ShiftJobs } from "./components/modules/floor/shift-jobs";
      import { SuggestionScreenshot } from "./components/modules/improvement/suggestion-screenshot";
      import { floorPair } from "./lib/i18n/floor";
      const companyId = "${company}", userId = "${operator}";
      window.failureReports = [];
      if (location.pathname === "/error") {
        createRoot(document).render(<GlobalError error={Object.assign(new Error("internal phone 9999000022"), {digest: "E700"})} />);
      } else {
        const root = createRoot(document.getElementById("app"));
        Object.defineProperty(navigator, "onLine", { get: () => sessionStorage.getItem("network") !== "offline" });
        const render = () => root.render(location.pathname === "/feedback"
          ? <SuggestionScreenshot companyId={companyId} suggestionId="${job}" canUpload />
          : <ShiftJobs companyId={companyId} userId={userId} machineId="${press}" online={navigator.onLine} t={floorPair("en", true)} />);
        window.changeNetwork = online => {
          sessionStorage.setItem("network", online ? "online" : "offline");
          render();
          window.dispatchEvent(new Event(online ? "online" : "offline"));
        };
        render();
      }
    ` },
    outdir: "synthetic-browser-output", bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA": '"feedbacktest"' },
    plugins: [{ name: "factory-test-boundaries", setup(esbuild) {
      esbuild.onResolve({ filter: /^(?:@\/|next\/link$)/ }, args => Object.hasOwn(boundaries, args.path) ? { path: args.path, namespace: "test-boundary" } : undefined);
      esbuild.onLoad({ filter: /.*/, namespace: "test-boundary" }, args => ({ contents: boundaries[args.path], loader: "tsx", resolveDir: root }));
    } }],
  });
  assets = new Map(all.outputFiles.map(file => [file.path.split(/[\\/]/).at(-1), file.text]));
  const executablePath = process.env.CHROME_PATH ?? [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
});
test.after(async () => { await browser?.close(); });

async function openFixture(page, api = () => ({ status: 200, json: snapshot })) {
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/floor/shift-jobs") return route.fulfill(api());
    const asset = path.slice(1);
    if (assets.has(asset)) return route.fulfill({ contentType: asset.endsWith(".css") ? "text/css" : "text/javascript", body: assets.get(asset) });
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><link rel="stylesheet" href="/stdin.css"></head><body><div id="app"></div><script src="/stdin.js"></script></body></html>' });
  });
}

test("the press list restores on a phone during a network drop and expires during the next shift", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let denied = false;
  try {
    await page.clock.install({ time: new Date("2026-12-06T00:29:00Z") });
    await openFixture(page, () => denied ? { status: 403, json: {} } : { status: 200, json: snapshot });
    await page.goto(`${origin}/shift`);
    await expect(page.getByText("PRESS-62")).toBeVisible();
    await expect(page.getByText(/Shift C · Updated/)).toBeVisible();
    await page.evaluate(() => window.changeNetwork(false));
    await page.reload();
    await expect(page.getByText("PRESS-62")).toBeVisible();
    await expect(page.getByText(/Saved copy/)).toBeVisible();
    denied = true;
    await page.evaluate(() => window.changeNetwork(true));
    await expect(page.getByText("PRESS-62")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.length)).toBe(0);
    denied = false;
    await page.evaluate(() => { window.changeNetwork(false); window.changeNetwork(true); });
    await expect(page.getByText("PRESS-62")).toBeVisible();
    await page.evaluate(() => window.changeNetwork(false));
    await page.clock.fastForward(62_000);
    await expect(page.getByText("PRESS-62")).toHaveCount(0);
    await expect(page.getByText("Connect to load the current shift's press jobs.")).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.length)).toBe(0);
  } finally { await page.close(); }
});

test("the report attaches an explicitly selected screenshot and checks Storage after a lost reply", async () => {
  const page = await browser.newPage();
  try {
    await openFixture(page);
    await page.goto(`${origin}/feedback`);
    const chosen = page.getByLabel("Choose a screenshot");
    await chosen.setInputFiles({ name: "wrong.pdf", mimeType: "application/pdf", buffer: Buffer.from("wrong file type") });
    await page.getByRole("button", { name: "Attach screenshot" }).click();
    await expect(page.getByRole("status")).toContainText("Choose a PNG");
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2eoAAAAASUVORK5CYII=";
    await chosen.setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") });
    await page.getByRole("button", { name: "Attach screenshot" }).click();
    await expect(page.getByRole("status")).toContainText("Screenshot attached.");
    assert.deepEqual(await page.evaluate(() => window.uploadCall), {
      bucket: "improvement-screenshots", path: `${company}/${job}/screenshot`, options: { contentType: "image/png", upsert: false },
    });
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download screenshot" }).click()]);
    assert.equal(download.suggestedFilename(), "feedback-screenshot.png");
  } finally { await page.close(); }
});

test("the root crash screen offers a reload and sends a fixed support message without the thrown text", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await openFixture(page);
    await page.goto(`${origin}/error?draft=private`);
    await expect(page.getByRole("heading", { name: "ExtrusionOS could not load" })).toBeVisible();
    await expect(page.getByText("E700")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.failureReports)).toMatchObject([{ rpc: "fs_monitoring", command: "report",
      payload: { route: "/error", name: "RootLayoutError", message: "The app layout could not render.", digest: "E700" } }]);
    await Promise.all([page.waitForNavigation(), page.getByRole("button", { name: "Reload page" }).click()]);
    await expect(page.getByRole("heading", { name: "ExtrusionOS could not load" })).toBeVisible();
  } finally { await page.close(); }
});
