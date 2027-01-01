// Carries out each task of a book on the demo factory, following its written steps, and takes the numbered pictures.
// node shoot.mjs <book> [task id…]   Pictures and saved text go to .tmp-manual/shots/<book>/
import { mkdirSync, writeFileSync } from "node:fs";
import { BASE, close, contextFor, settle } from "./browser.mjs";
import { uid } from "./local.mjs";
const [bookId, ...only] = process.argv.slice(2), book = (await import(`../content/${bookId}.mjs`)).default, out = `.tmp-manual/shots/${bookId}`;
mkdirSync(out, { recursive: true });
const route = r => BASE + "/" + r.replace(/\{([^}]+)\}/g, (_, n) => uid(n)).replace(/^\//, "");
/** b: button, l: link, f: field label, t: text, c: css. "b:Save#2" is the second match. */
async function find(page, spec) {
  const m = spec.match(/^([a-z]):([\s\S]*?)(?:#(\d+))?$/), [, kind, name, nth] = m, root = page.locator("body"), exact = !name.endsWith("…"), text = name.replace(/…$/, "");
  const tries = kind === "b" ? [root.getByRole("button", { name: text, exact }), root.locator("summary", { hasText: text }), root.getByRole("tab", { name: text, exact }), root.getByRole("button", { name: text })]
    : kind === "l" ? [root.getByRole("link", { name: text, exact }), root.getByRole("link", { name: text })]
    : kind === "f" ? [root.getByLabel(text, { exact }), root.locator("label").filter({ has: page.locator(`:scope > span:text-is(${JSON.stringify(text)})`) }).locator("input,select,textarea"), root.locator("label").filter({ hasText: new RegExp("^\\s*" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).locator("input,select,textarea"), root.getByLabel(text), root.getByPlaceholder(text)]
    : kind === "t" ? [root.getByText(text, { exact }), root.getByText(text)] : [root.locator(text)];
  for (let round = 0; round < 12; round++) {
    for (const t of tries) { const seen = []; for (const e of await t.all()) if (await e.isVisible().catch(() => false)) seen.push(e); if (seen.length >= Number(nth ?? 1)) return seen[Number(nth ?? 1) - 1]; }
    await page.waitForTimeout(250);
  }
  throw new Error(`not on screen: ${spec}`);
}
const readText = page => page.evaluate(() => {
  const extra = [...document.querySelectorAll("input,select,textarea,button,a,summary,[aria-label],[title]")].flatMap(e => [e.getAttribute("aria-label"), e.getAttribute("placeholder"), e.getAttribute("title"), e.tagName === "INPUT" ? e.value : null, ...(e.tagName === "SELECT" ? [...e.options].map(o => o.textContent) : [])]);
  return document.body.innerText + "\n" + document.body.textContent + "\n" + extra.filter(Boolean).join("\n");
});
const language = (page, language) => page.evaluate(body => fetch("/api/floor-language", { method: "POST", headers: { "Content-Type": "application/json" }, body }).then(r => { if (!r.ok) throw Error("language not saved"); }), JSON.stringify({ language, bilingual: false }));
async function act(page, line, seen) {
  const [, verb, spec, value] = line.match(/^(\w+)(?: ([a-z]:[\s\S]*?|[^=]*?))?(?: = ([\s\S]*))?$/);
  if (verb === "goto") { await page.goto(route(spec)); await settle(page); }
  else if (verb === "click") { await (await find(page, spec)).click({ timeout: 6000 }); await settle(page); }
  else if (verb === "fill") await (await find(page, spec)).fill(value.replaceAll("\\n", "\n"));
  else if (verb === "pick") { const f = await find(page, spec); await f.click(); await f.fill(value); const o = page.getByRole("option", { name: value }).first(); await o.waitFor({ timeout: 8000 }); await o.click(); await page.waitForTimeout(250); await page.evaluate(() => document.activeElement?.blur?.()); await page.waitForTimeout(150); }
  else if (verb === "select") { const f = await find(page, spec); const o = await f.locator("option").evaluateAll(l => l.map(e => [e.textContent.trim(), e.value])), i = [o.findIndex(x => x[0] === value), o.findIndex(x => x[1] === value), o.findIndex(x => x[0].includes(value))].find(n => n >= 0); if (i === undefined) throw new Error(`"${value}" is not in the list ${spec}: ${o.map(x => x[0]).join(" / ").slice(0, 160)}`); await f.selectOption({ index: i }); }
  else if (verb === "choose") await (await find(page, spec)).selectOption({ index: Number(value) });
  else if (verb === "check") await (await find(page, spec)).check();
  else if (verb === "file") await (spec.startsWith("c:") ? page.locator(spec.slice(2)).first() : await find(page, spec)).setInputFiles(value);
  else if (verb === "press") { await page.keyboard.press(spec); await settle(page); }
  else if (verb === "wait") await page.waitForTimeout(Number(spec));
  else if (verb === "expect") await page.getByText(value ?? spec).filter({ visible: true }).first().waitFor({ timeout: 12000 });
  else if (verb === "gone") await page.getByText(value ?? spec).first().waitFor({ state: "hidden", timeout: 12000 });
  else throw new Error(`unknown action ${verb}`);
  seen.push(await readText(page).catch(() => ""));
}
async function picture(page, part, file) {
  const boxes = [];
  // Pinned bars would cut through a long picture: let the header scroll away and hide the bottom menu.
  await page.evaluate(() => { scrollTo(0, 0); for (const e of document.querySelectorAll("body *")) { const c = getComputedStyle(e); if (c.position === "sticky" && e.closest("header,main,body > div") && c.top !== "auto" && !e.closest("aside,table")) e.style.position = "relative", e.style.top = "0"; else if (c.position === "sticky" && c.top === "auto" && c.bottom !== "auto") e.style.position = "static"; else if (c.position === "fixed") { const r = e.getBoundingClientRect(); if (r.height > 30 && r.height < 130 && r.bottom > innerHeight - 6 && r.width > innerWidth * 0.8) e.style.display = "none"; } } });
  await page.waitForTimeout(80);
  for (const [n, spec] of part.marks) {
    const e = await find(page, spec), b = await e.evaluate(el => { const box = (el.type === "checkbox" || el.type === "radio") ? el.closest("label") ?? el : el, r = box.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }; });
    boxes.push({ n, words: spec.startsWith("t:"), field: spec.startsWith("f:") && b.h > 26, ...b });
  }
  await page.evaluate(list => { for (const b of list) {
    const ring = document.createElement("div"), dot = document.createElement("div"); ring.className = dot.className = "manual-mark";
    ring.style.cssText = `position:absolute;left:${b.x - 4}px;top:${b.y - 4}px;width:${b.w + 8}px;height:${b.h + 8}px;border:3px solid #e8590c;border-radius:10px;z-index:2147483646;pointer-events:none;box-sizing:border-box`;
    dot.style.cssText = `position:absolute;left:${Math.max(2, b.x - (b.words ? 31 : 24))}px;top:${Math.max(2, b.y + Math.min(b.h, 60) / 2 - 13)}px;width:27px;height:27px;border-radius:50%;background:#e8590c;color:#fff;font:700 15px/27px Arial;text-align:center;z-index:2147483647;pointer-events:none;box-shadow:0 0 0 2px #fff`;
    dot.textContent = b.n; document.body.append(ring, dot);
  } }, boxes);
  if (part.hide) await (await find(page, part.hide)).evaluate(e => { e.style.filter = "blur(7px)"; });
  const size = await page.evaluate(() => ({ w: Math.min(document.documentElement.scrollWidth, innerWidth), h: Math.max(document.documentElement.scrollHeight, innerHeight), main: document.querySelector("main")?.getBoundingClientRect().x ?? 0 }));
  let clip;
  if (!part.full) {
    const area = part.area ? [await (await find(page, part.area)).evaluate(e => { const r = e.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }; })] : boxes.map(b => b.field ? { ...b, y: b.y - 26, h: b.h + 26 } : b), pad = part.pad ?? 34;
    let x = Math.min(...area.map(b => b.x)) - pad, y = Math.min(...area.map(b => b.y)) - pad, r = Math.max(...area.map(b => b.x + b.w)) + pad, d = Math.max(...area.map(b => b.y + b.h)) + pad;
    const minW = Math.min(size.w, part.minW ?? 760), minH = part.minH ?? 240;
    if (r - x < minW) { const c = (x + r) / 2; x = c - minW / 2; r = c + minW / 2; } if (d - y < minH) { const c = (y + d) / 2; y = c - minH / 2; d = c + minH / 2; }
    if (x < 0) { r -= x; x = 0; } if (r > size.w) { x = Math.max(0, x - (r - size.w)); r = size.w; } // No half of the side menu and no words cut at the sides when the page's own edge is near.
    if (size.main > 0 && size.main < size.w / 2 && Math.min(...area.map(b => b.x)) >= size.main - 8) { if (x < size.main || x - size.main < 260) x = size.main; if (size.w - r < 260 || r - x < minW) r = Math.min(size.w, Math.max(r, size.w - r < 260 ? size.w : x + minW)); }
    y = Math.max(0, y); d = Math.min(size.h, d);
    clip = { x: Math.round(x), y: Math.round(y), width: Math.round(r - x), height: Math.round(Math.min(d - y, part.maxH ?? 1150)) };
  } else clip = { x: 0, y: 0, width: size.w, height: Math.min(size.h, part.maxH ?? 1150) };
  await page.screenshot({ path: file, fullPage: true, clip, animations: "disabled" });
  await page.evaluate(() => document.querySelectorAll(".manual-mark").forEach(e => e.remove()));
  return { width: clip.width, height: clip.height };
}
const contexts = {}; let bad = 0; const started = Date.now();
for (const chapter of book.chapters) for (const task of chapter.tasks) {
  if (only.length && !only.includes(task.id)) continue;
  const seen = [], pictures = [], refused = []; let page, key, n = 0;
  try {
    for (const [i, part] of (task.parts ?? []).entries()) {
      const marks = part.steps.map(s => [++n, s[2]]).filter(m => m[1]), role = part.role ?? task.role ?? book.role, size = part.size ?? task.size ?? "desktop";
      if (!part.route && !part.do && !part.shot && part.shot !== undefined) continue;
      if (part.shot === false && !part.do) continue;
      if (key !== role + size) { await page?.close(); contexts[role + size] ??= await contextFor(role, size); page = await contexts[role + size].newPage(); key = role + size; page.on("response", r => { if (r.request().method() !== "GET" && r.status() >= 400) refused.push(`${r.status()} ${new URL(r.url()).pathname}`); }); }
      if (part.route !== undefined) { await page.goto(route(part.route)); await settle(page); if (part.hi) { await language(page, "en"); await page.goto(route(part.route)); await settle(page); } }
      seen.push(await readText(page));
      for (const line of part.do ?? []) await act(page, line, seen);
      await page.waitForTimeout(250);
      if (part.shot === false) continue;
      const file = `${out}/${task.id}-${i + 1}.png`; pictures[i] = await picture(page, { ...part, marks }, file);
      if (part.hi) { // the same page with the Hindi screen, for the Hindi book
        await language(page, "hi"); await page.goto(route(part.route)); await settle(page);
        seen.push(await readText(page));
        for (const line of part.hi.do ?? []) await act(page, line, seen);
        await page.waitForTimeout(250); seen.push(await readText(page)); pictures[i].hindi = true;
        await picture(page, { ...part, marks: part.hi.marks.map((m, k) => [n - part.steps.length + k + 1, m]).filter(m => m[1]) }, file.replace(".png", "-hi.png"));
        await language(page, "en");
        if (part.then) { await page.goto(route(part.route)); await settle(page); for (const line of part.do ?? []) await act(page, line, seen); }
      }
      for (const line of part.then ?? []) await act(page, line, seen);
    }
    // Pages the lesson names but does not picture: their words are saved, so the label check can confirm them.
    for (const r of task.also ?? []) { await page.goto(route(r)); await settle(page); seen.push(await readText(page)); }
    if (refused.length && !task.refusal) throw new Error(`the server refused: ${refused.join(", ")}`);
    writeFileSync(`${out}/${task.id}.json`, JSON.stringify({ pictures, text: [...new Set(seen)].join("\n").replace(/[ \t]+/g, " ") }));
    console.log(`ok   ${task.id} ${pictures.filter(Boolean).map(p => `${p.width}x${p.height}`).join(" ")}`);
  } catch (error) { bad++; if (page) await language(page, "en").catch(() => {}); await page?.screenshot({ path: `${out}/${task.id}-FAILED.png` }).catch(() => {}); console.log(`FAIL ${task.id}: ${error.message.split("\n")[0]}`); }
  await page?.close();
}
console.log(`${bad} failed, ${Math.round((Date.now() - started) / 1000)} s`); await close(); process.exit(bad ? 1 : 0);
