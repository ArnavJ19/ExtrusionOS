// Records what is really on each page: headings, text, buttons, links and form fields. node explore.mjs <role> <route...> [--shots]
import { mkdirSync, writeFileSync } from "node:fs";
import { BASE, close, contextFor, settle } from "./browser.mjs";
const [role, ...rest] = process.argv.slice(2), shots = rest.includes("--shots"), routes = rest.filter(x => !x.startsWith("--")).map(x => `/${x.replace(/^\//, "")}`);
const context = await contextFor(role), out = `.tmp-manual/explore/${role}`; mkdirSync(out, { recursive: true });
const queue = [...routes];
await Promise.all(Array.from({ length: 7 }, async () => {
  const page = await context.newPage(); const errors = []; page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
  for (let route; (route = queue.shift());) {
    errors.length = 0;
    try {
      const response = await page.goto(BASE + route, { timeout: 45000 }); await settle(page);
      const data = await page.evaluate(() => {
        const root = document.querySelector("main") ?? document.body, clean = s => (s ?? "").replace(/\s+/g, " ").trim(), seen = e => e.getClientRects().length > 0;
        const label = e => clean(e.labels?.[0]?.querySelector("span,.form-label")?.textContent ?? e.labels?.[0]?.textContent ?? e.getAttribute("aria-label") ?? e.placeholder);
        return { title: clean(root.querySelector("h1")?.textContent), headings: [...root.querySelectorAll("h2,h3")].filter(seen).map(e => clean(e.textContent)).slice(0, 60),
          buttons: [...new Set([...root.querySelectorAll("button,summary")].filter(seen).map(e => clean(e.textContent) || `[${e.getAttribute("aria-label")}]`))].slice(0, 80),
          links: [...new Map([...root.querySelectorAll("a[href]")].filter(seen).map(e => [e.getAttribute("href"), clean(e.textContent) || e.getAttribute("aria-label")])).entries()].slice(0, 80),
          fields: [...root.querySelectorAll("input,select,textarea")].filter(e => e.type !== "hidden").map(e => ({ label: label(e), name: e.name, type: e.tagName === "SELECT" ? "select" : e.type, required: e.required, hint: e.placeholder || undefined, options: e.tagName === "SELECT" ? [...e.options].map(o => clean(o.textContent)).slice(0, 25) : undefined })).slice(0, 120),
          text: root.innerText.slice(0, 9000) };
      });
      const name = decodeURIComponent(route).replace(/[/?=&:]/g, "_").replace(/^_/, "") || "home";
      writeFileSync(`${out}/${name}.json`, JSON.stringify({ route, status: response?.status(), landed: new URL(page.url()).pathname, errors: [...errors], ...data }, null, 1));
      if (shots) await page.screenshot({ path: `${out}/${name}.png`, fullPage: true, scale: "css" });
      console.log(`${response?.status()} ${route}${new URL(page.url()).pathname !== route.split("?")[0] ? ` -> ${new URL(page.url()).pathname}` : ""} | ${data.title} | ${data.fields.length}f ${data.buttons.length}b${errors.length ? ` | ERR ${errors[0].slice(0, 80)}` : ""}`);
    } catch (error) { console.log(`FAIL ${route} ${error.message.split("\n")[0]}`); }
  }
}));
await close();
