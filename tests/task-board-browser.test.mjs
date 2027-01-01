import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";

// The real task board and list header in a browser; only the page router and the network are stand-ins.
const entry = `import React from "react"; import { createRoot } from "react-dom/client"; import { Toaster } from "sonner";
  import { TasksDashboardClient } from "@/components/modules/tasks-dashboard-client"; import { PageHeader } from "@/components/layout/page-header";
  const root = createRoot(document.getElementById("root"));
  const row = (id, title, assigned_to, status = "open") => ({ id, title, assigned_to, status, priority: "normal", due_date: null, dealership_id: null });
  window.board = role => root.render(<main key={role}><Toaster /><TasksDashboardClient context={{ role, userId: "me", dealerId: null, companyId: "c" }} users={[]} dealers={[]}
    tasks={[row("t1", "Count rack 4", "me"), row("t2", "Call the coater", "other"), row("t3", "Old task", "me", "cancelled")]}
    totals={{ dueToday: 0, completedDueToday: 0, open: 2, dealerOpen: null, priorities: [] }} /></main>);
  window.header = () => root.render(<div style={{ width: 1100 }}><PageHeader title="Quotes Database" description="Search, filter, sort, and paginate quotes records."
    actions={["Back to overview", "Enquiry desk", "Rate cards", "Metal rates", "Reprice open quotes", "Lost reasons", "Follow-ups", "Add Quote"].map(x => <button key={x} className="rounded-xl border px-4 py-3">{x}</button>)} /></div>);`;

test("the task board offers each person only what they may do, and the list title keeps its width", { timeout: 120_000 }, async () => {
  const bundle = await build({ stdin: { contents: entry, loader: "tsx", resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    tsconfigRaw: { compilerOptions: { baseUrl: process.cwd(), paths: { "@/*": ["./*"] } } }, define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" },
    plugins: [{ name: "router", setup(api) {
      api.onResolve({ filter: /^next\/(navigation|link)$/ }, ({ path }) => ({ path, namespace: "router" }));
      api.onLoad({ filter: /.*/, namespace: "router" }, ({ path }) => ({ loader: "jsx", resolveDir: process.cwd(), contents: path === "next/link"
        ? "export default ({ href, children, ...p }) => <a href={href} {...p}>{children}</a>" : "export const useRouter = () => ({ refresh() { window.refreshed = (window.refreshed ?? 0) + 1 }, push() {} })" }));
    } }] });
  const css = await postcss([tailwindcss(loadConfig(process.cwd() + "/tailwind.config.ts"))]).process("@tailwind base;@tailwind components;@tailwind utilities;", { from: undefined });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), saved = [];
    await page.route("https://board.fixture/**", (route) => {
      if (!route.request().url().endsWith("/api/tasks")) return route.fulfill({ contentType: "text/html", body: `<style>${css.css}</style><div id="root"></div>` });
      saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { task: { id: "t1" } } });
    });
    await page.goto("https://board.fixture/tasks");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const mine = page.getByLabel("Status of Count rack 4"), other = page.getByLabel("Status of Call the coater"), form = page.getByRole("heading", { name: "Create Task" });
    for (const role of ["quality", "sales", "production", "accounts"]) {
      await page.evaluate((name) => window.board(name), role);
      await expect(mine).toBeEnabled();
      assert.deepEqual(await mine.locator("option").allInnerTexts(), ["Open", "In Progress", "Completed"], role);
      await expect(other).toHaveCount(0); await expect(page.getByLabel("Status of Old task")).toHaveCount(0); await expect(form).toHaveCount(0);
    }
    await mine.selectOption("completed");
    await expect(page.getByText("Task moved to Completed")).toBeVisible();
    assert.deepEqual(saved, [{ id: "t1", status: "completed" }]);
    assert.equal(await page.evaluate(() => window.refreshed), 1);
    await page.evaluate(() => window.board("viewer"));
    await expect(form).toHaveCount(0); await expect(mine).toHaveCount(0);
    await page.evaluate(() => window.board("owner"));
    await expect(form).toBeVisible(); await expect(other).toBeEnabled();

    await page.evaluate(() => window.header());
    const title = await page.getByRole("heading", { name: "Quotes Database" }).boundingBox();
    assert.ok(title.height < 60 && title.width > 150, `the title takes ${title.width} x ${title.height}`);
    if (process.env.BOARD_SHOT) { await page.screenshot({ path: `${process.env.BOARD_SHOT}/header.png` }); await page.evaluate(() => window.board("quality")); await expect(mine).toBeVisible(); await page.screenshot({ path: `${process.env.BOARD_SHOT}/board.png` }); }
  } finally { await browser.close(); }
});
