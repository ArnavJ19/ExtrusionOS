import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";
import { chromium } from "@playwright/test";

// Small controls corrected after the pull request review, drawn with the application's own stylesheet, compiled here so that no build is needed.
const root = fileURLToPath(new URL("..", import.meta.url));
const stub = { name: "next-stubs", setup(b) {
  b.onResolve({ filter: /^next\/(link|navigation)$/ }, (args) => ({ path: args.path, namespace: "stub" }));
  b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ loader: "tsx", resolveDir: root, contents: args.path === "next/link"
    ? `import React from "react"; export default function Link({ href, children, ...rest }: any) { return <a href={String(href)} {...rest}>{children}</a>; }`
    : `export const usePathname = () => window.__path ?? "/orders/new"; export const useRouter = () => ({ refresh() {}, push() {}, replace() {} }); export const useSearchParams = () => new URLSearchParams();` }));
} };
// The header is a server component, so its own class names are read from the source and laid out around same-size buttons.
const shell = readFileSync(resolve(root, "components/layout/app-shell.tsx"), "utf8");
const header = { bar: /<header className="([^"]+)"/.exec(shell)[1], tools: /<div className="(flex flex-1 [^"]+)"/.exec(shell)[1], bell: /aria-label="Notifications" className="([^"]+)"/.exec(shell)[1] };
let server, browser, base;
test.before(async () => {
  const bundle = await build({ stdin: { resolveDir: root, loader: "tsx", contents: `
    import React, { useState } from "react"; import { createRoot } from "react-dom/client";
    import { ShowMore } from "./components/ui/show-more"; import { SearchableSelect } from "./components/ui/searchable-select";
    import { NumberTicker } from "./components/ui/number-ticker"; import { SidebarFrame, SidebarShortcuts } from "./components/layout/sidebar-frame";
    import { TaskNavigation } from "./components/layout/task-navigation"; import { DensityControl } from "./components/layout/density-control";
    import { ModuleNavigator } from "./components/layout/module-navigator"; import { Badge } from "./components/ui/badge";
    function List() { return <ul><ShowMore initial={2} noun="rows">{[1,2,3,4].map(n => <li key={n}><input aria-label={"Row " + n} /></li>)}</ShowMore></ul>; }
    function Picker() { const [value, setValue] = useState("old"); return <><SearchableSelect ariaLabel="Record" value={value} clearOnSearch recentKey={false} options={[{ value: "old", label: "Old record" }, { value: "new", label: "New record" }]} onChange={setValue} /><output id="picked">{value}</output></>; }
    function Ticker() { const [value, setValue] = useState(100); (window as any).setTicker = setValue; return <span id="ticker"><NumberTicker value={value} duration={200} /></span>; }
    const item = (href: string, label: string) => ({ href, label, icon: "Factory", roles: [] });
    const nine = ["dashboard","tasks","orders","production","foundry","quality","inventory","dealer-inventory","dealer-orders"].map(k => item("/" + k, k));
    const views: Record<string, any> = {
      list: <List />, picker: <Picker />, ticker: <Ticker />,
      rail: <SidebarFrame initialCollapsed><SidebarShortcuts><details><summary>Pinned</summary></details></SidebarShortcuts></SidebarFrame>,
      nav: <aside className="px-2"><TaskNavigation model={{ primary: nine, more: [{ title: "Other", items: [item("/more", "More place")] }] } as any} /></aside>,
      density: <DensityControl inHeader scope={{ companyId: "c", userId: "u" }} />,
      history: <Moves />,
      header: <header className={${JSON.stringify(header.bar)}}><a href="/" className="flex min-h-11 shrink-0 items-center"><span className="w-24" /></a><div className={${JSON.stringify(header.tools)}}>
        <button className="h-11 w-11 shrink-0">F</button><a href="/s" className="h-11 w-11 shrink-0">S</a><a href="/notifications" aria-label="Notifications" className={${JSON.stringify(header.bell)}}>N</a><button className="h-11 w-11 shrink-0">L</button></div></header>,
      badge: <div style={{ width: 90 }}><Badge value="in_progress" label="Waiting for approval" /></div>,
    };
    function Moves() { const [, draw] = useState(0); (window as any).go = (path: string) => { (window as any).__path = path; draw(n => n + 1); }; return <ModuleNavigator items={[item("/orders", "Orders")] as any} />; }
    createRoot(document.getElementById("app")!).render(views[location.pathname.slice(1)]);` },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", tsconfig: `${root}/tsconfig.json`, plugins: [stub], define: { "process.env.NODE_ENV": '"production"' } });
  const config = loadConfig(resolve(root, "tailwind.config.ts"));
  const sources = [...config.content.map((glob) => resolve(root, glob).replaceAll("\\", "/")), { raw: readFileSync(fileURLToPath(import.meta.url), "utf8"), extension: "tsx" }];
  const { css } = await postcss([tailwindcss({ ...config, content: sources })]).process(readFileSync(resolve(root, "app/globals.css"), "utf8"), { from: resolve(root, "app/globals.css") });
  server = createServer((request, response) => request.url === "/fixture.js" ? response.setHeader("Content-Type", "application/javascript").end(bundle.outputFiles[0].contents)
    : request.url === "/fixture.css" ? response.setHeader("Content-Type", "text/css").end(css)
    : response.setHeader("Content-Type", "text/html").end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="app"></div><script src="/fixture.js"></script></body></html>`));
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
test.after(async () => { await browser?.close(); server?.closeAllConnections(); await new Promise((done) => server ? server.close(done) : done()); });
async function open(view, options = {}) { const page = await (await browser.newContext(options)).newPage(); await page.goto(`${base}/${view}`); return page; }
const phone = { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true };

test("a shortened list keeps what was typed in the rows it hides", async () => {
  const page = await open("list");
  assert.equal(await page.getByLabel("Row 3").count(), 0);
  await page.getByRole("button", { name: "Show all 4 rows" }).click();
  await page.getByLabel("Row 4").fill("1250.5");
  await page.getByRole("button", { name: "Show the first 2 only" }).click();
  assert.equal(await page.getByLabel("Row 4").isVisible(), false);
  await page.getByRole("button", { name: "Show all 4 rows" }).click();
  assert.equal(await page.getByLabel("Row 4").inputValue(), "1250.5");
});

test("typing a new search drops the old choice and keeps every typed letter", async () => {
  const page = await open("picker");
  const field = page.getByRole("combobox", { name: "Record" });
  await field.click(); await field.press("Control+a"); await field.pressSequentially("New");
  assert.equal(await page.locator("#picked").textContent(), "");
  assert.equal(await field.inputValue(), "New");
  await page.getByRole("option", { name: "New record" }).click();
  assert.equal(await page.locator("#picked").textContent(), "new");
});

test("a changed figure counts up from the old one without flashing the new one", async () => {
  const page = await open("ticker");
  const seen = await page.evaluate(() => new Promise((done) => {
    const box = document.querySelector("#ticker"), values = [];
    new MutationObserver(() => values.push(Number(box.textContent.replaceAll(",", "")))).observe(box, { subtree: true, childList: true, characterData: true });
    window.setTicker(900); setTimeout(() => done(values), 600);
  }));
  assert.equal(seen.at(-1), 900);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b), "the figure only ever moves towards the new value");
  const still = await open("ticker", { reducedMotion: "reduce" });
  await still.evaluate(() => window.setTicker(900));
  await still.waitForFunction(() => document.querySelector("#ticker").textContent === "900", null, { timeout: 1000 });
});

test("the rail's shortcut icon moves the keyboard to the list it opens", async () => {
  const page = await open("rail", { viewport: { width: 1280, height: 720 } });
  await page.getByRole("button", { name: "Pinned and recent work" }).press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "SUMMARY");
});

test("nine phone destinations stay readable, dealer entries differ and More is always in reach", async () => {
  const page = await open("nav", phone);
  const links = page.getByRole("navigation", { name: "Primary task navigation" }).getByRole("link");
  assert.equal(await links.count(), 9);
  for (const box of await links.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().width))) assert.ok(box >= 56, `a link is ${box}px wide`);
  const names = await links.evaluateAll((all) => all.slice(-2).map((el) => el.innerText.trim()));
  assert.equal(new Set(names).size, 2);
  const more = await page.getByRole("button", { name: "More" }).boundingBox();
  assert.ok(more.x >= 0 && more.x + more.width <= 320, "More stays on the screen");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 320), true);
});

test("compact spacing can always be turned off with a mouse and is not offered on a phone", async () => {
  const narrow = await open("density", { viewport: { width: 700, height: 600 } });
  const group = narrow.locator('[aria-label="Display density"]');
  assert.equal(await group.isVisible(), false);
  await narrow.setViewportSize({ width: 1400, height: 700 });
  await group.getByRole("button", { name: "Compact" }).click();
  await narrow.setViewportSize({ width: 700, height: 600 });
  assert.equal(await group.isVisible(), true);
  await group.getByRole("button", { name: "Reset" }).click();
  assert.equal(await narrow.evaluate(() => document.documentElement.dataset.density), "comfortable");
  assert.equal(await (await open("density", phone)).locator('[aria-label="Display density"]').isVisible(), false);
});

test("previous and next inside a module are reachable on a phone", async () => {
  const page = await open("history", phone);
  await page.evaluate(() => window.go("/orders/database"));
  const previous = page.getByRole("link", { name: /Previous in Orders/ });
  const box = await previous.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
});

test("a short status wraps inside a narrow box instead of leaving it", async () => {
  const page = await open("badge");
  assert.equal(await page.locator("[data-status]").evaluate((el) => { const outer = el.getBoundingClientRect(), text = el.lastElementChild.getBoundingClientRect(); return outer.width <= 90 && text.right <= outer.right; }), true);
});

test("every header button keeps a full-size touch target on a 320-pixel phone", async () => {
  const page = await open("header", phone);
  const boxes = await page.locator("header div > *").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON()));
  assert.equal(boxes.length, 4);
  for (const box of boxes) assert.ok(box.width >= 44 && box.left >= 0 && box.right <= 320, JSON.stringify(box));
});
