import { chromium } from "@playwright/test";
import { existsSync, mkdirSync } from "node:fs";
import { BASE, loadState, saveState, totp } from "./local.mjs";

export const sizes = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1100 }, phone: { width: 390, height: 800 } };
let browser;
export const launch = async () => browser ??= await chromium.launch({ args: ["--lang=en-IN"], env: { ...process.env, LANGUAGE: "en_IN" } });
export const close = async () => { await browser?.close(); browser = null; };
/** Signs in through the real login page; owner, admin and accounts also enter the authenticator code. */
export async function signIn(page, key) {
  const state = loadState(), user = state.users[key];
  // Just after a reset the first sign-in can hang, so it is tried up to three times.
  for (let i = 1; ; i++) {
    await page.goto(`${BASE}/login`); await page.waitForLoadState("networkidle").catch(() => {});
    await page.fill("[name=identifier]", key); await page.fill("[name=password]", user.password);
    await page.getByRole("button", { name: "Login" }).click();
    try { await page.waitForURL(u => !u.pathname.startsWith("/login"), { timeout: 30000 }); break; } catch (error) { if (i === 3) throw error; }
  }
  await page.waitForLoadState("networkidle").catch(() => {});
  if (page.url().includes("/verify-access") && user.totp) {
    await page.locator("input").first().fill(totp(user.totp)); await page.getByRole("button").first().click();
    await page.waitForURL(u => !u.pathname.startsWith("/verify-access"), { timeout: 30000 });
  }
}
export async function contextFor(key, size = "desktop") {
  await launch(); mkdirSync(".tmp-manual/sessions", { recursive: true });
  const file = `.tmp-manual/sessions/${key}.json`, options = { viewport: sizes[size], deviceScaleFactor: size === "desktop" ? 1.5 : 2, locale: "en-IN", timezoneId: "Asia/Kolkata", hasTouch: size !== "desktop", bypassCSP: true };
  if (key !== "public" && !existsSync(file)) {
    const c = await browser.newContext(options), page = await c.newPage();
    await signIn(page, key); await c.storageState({ path: file }); await c.close();
  }
  return browser.newContext({ ...options, ...(key === "public" ? {} : { storageState: file }) });
}
export const settle = async page => { await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(350); };
export { BASE, loadState, saveState, totp };
