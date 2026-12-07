import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";

const roles = [
  ["owner", "Super Admin / Owner"], ["admin", "Admin"], ["production", "Production / Press Staff"],
  ["quality", "Quality / QC"], ["dispatch", "Dispatch Staff"], ["dealer_staff", "Dealer Staff"],
].map(([role_key, name], index) => ({ id: `f9200000-0000-4000-8000-00000000000${index + 1}`, role_key, name, is_system: true, is_active: true }));
const dealers = [{ id: "f9200000-0000-4000-8000-000000000099", dealer_name: "Pune Windows", is_active: true }];

const stubs = {
  name: "staff-login-stubs",
  setup(builder) {
    builder.onResolve({ filter: /^(next\/navigation|sonner)$/ }, args => ({ path: args.path, namespace: "stub" }));
    builder.onLoad({ filter: /.*/, namespace: "stub" }, args => ({
      loader: "js",
      contents: args.path === "sonner"
        ? "export const toast={success:m=>window.fixture.toasts.push(m),error:m=>window.fixture.toasts.push(m),warning:m=>window.fixture.toasts.push(m)};"
        : "export function useRouter(){return {refresh(){window.fixture.refreshes++},replace(){},push(){}}}",
    }));
  },
};

test("owners and admins create staff logins and reset passwords from Users & Roles", async t => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), sourcefile: "staff-login-fixture.tsx", loader: "tsx", contents: `
      import React from "react"; import {createRoot} from "react-dom/client";
      import {CreateStaffLoginCard, ResetStaffPassword} from "./components/modules/settings/staff-login-forms";
      window.fixture={requests:[],toasts:[],refreshes:0,reply:{status:200,body:{ok:true}}};
      window.fetch=async(url,init)=>{window.fixture.requests.push({url:String(url),body:JSON.parse(init.body)});const r=window.fixture.reply;return new Response(JSON.stringify(r.body),{status:r.status,headers:{"content-type":"application/json"}})};
      const root=createRoot(document.getElementById("app"));
      window.mount=actorRole=>root.render(<div style={{padding:16,display:"grid",gap:16}}>
        <CreateStaffLoginCard roles={${JSON.stringify(roles)}} dealers={${JSON.stringify(dealers)}} actorRole={actorRole}/>
        <ResetStaffPassword user={{id:"f9200000-0000-4000-8000-000000000020",full_name:"Ramesh Kumar",username:"ramesh.press"}}/>
      </div>);
      window.mount("owner");
    ` },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", plugins: [stubs],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browserPath = process.env.CHROME_PATH ?? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  const browser = await chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : {}) });
  const shots = process.env.STAFF_LOGIN_SCREENSHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  try {
    for (const width of [1280, 390]) {
      await t.test(`create, refuse and reset at ${width}px`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 1100 } });
        await page.setContent('<main id="app" style="background:#f5f6f8;min-height:100vh"></main>');
        // Optional: STAFF_LOGIN_CSS_DIR points at a built static/chunks folder so evidence screenshots carry the real styles.
        const cssDir = process.env.STAFF_LOGIN_CSS_DIR;
        if (cssDir) for (const file of readdirSync(cssDir).filter(name => name.endsWith(".css"))) await page.addStyleTag({ content: readFileSync(join(cssDir, file), "utf8") });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const form = page.getByRole("form", { name: "Create staff login" });
        await expect(page.getByRole("heading", { name: "Create Login" })).toBeVisible();

        const roleOptions = await form.getByRole("combobox", { name: "Role" }).locator("option").allTextContents();
        assert.ok(roleOptions.includes("Admin") && roleOptions.includes("Super Admin / Owner"), "owner can assign owner/admin");
        await form.getByLabel("Full name").fill("Ramesh Kumar");
        await form.getByLabel("Username").fill("Ramesh.Press");
        await form.getByLabel("Password", { exact: true }).fill("Press2026");
        await form.getByRole("combobox", { name: "Role" }).selectOption({ label: "Production / Press Staff" });
        await expect(form.getByLabel("Dealership")).toHaveCount(0);
        await form.getByLabel("Department (optional)").fill("Press");
        if (shots) await page.screenshot({ path: join(shots, `create-login-filled-${width}.png`), fullPage: true });
        await form.getByRole("button", { name: "Create login" }).click();
        await expect(page.getByRole("status")).toContainText("Username: ramesh.press");
        const sent = await page.evaluate(() => window.fixture.requests.at(-1));
        assert.equal(sent.url, "/api/access/logins");
        assert.deepEqual(sent.body, { full_name: "Ramesh Kumar", username: "ramesh.press", password: "Press2026", role_id: roles[2].id, dealer_id: null, department: "Press" });
        assert.equal(await page.evaluate(() => window.fixture.refreshes), 1);
        if (shots) await page.screenshot({ path: join(shots, `create-login-done-${width}.png`), fullPage: true });

        await form.getByRole("combobox", { name: "Role" }).selectOption({ label: "Dealer Staff" });
        await expect(form.getByLabel("Dealership")).toBeVisible();

        await page.evaluate(() => { window.fixture.reply = { status: 400, body: { error: "That username is already taken" } }; });
        await form.getByRole("combobox", { name: "Role" }).selectOption({ label: "Quality / QC" });
        await form.getByLabel("Full name").fill("Second Ramesh");
        await form.getByLabel("Username").fill("ramesh.press");
        await form.getByLabel("Password", { exact: true }).fill("Press2026");
        await form.getByRole("button", { name: "Create login" }).click();
        await expect(form.getByRole("alert")).toHaveText("That username is already taken");

        await page.evaluate(() => { window.fixture.reply = { status: 200, body: { ok: true } }; });
        await page.getByRole("button", { name: "Reset password" }).click();
        await page.getByLabel("New password", { exact: true }).fill("NewPass2026");
        if (shots) await page.screenshot({ path: join(shots, `reset-password-${width}.png`), fullPage: true });
        await page.getByRole("button", { name: "Set new password" }).click();
        await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
        const reset = await page.evaluate(() => window.fixture.requests.at(-1));
        assert.deepEqual(reset, { url: "/api/access/logins/f9200000-0000-4000-8000-000000000020/password", body: { password: "NewPass2026" } });
        assert.ok((await page.evaluate(() => window.fixture.toasts)).includes("Password changed for Ramesh Kumar"));

        await page.evaluate(() => window.mount("admin"));
        const adminOptions = await page.getByRole("combobox", { name: "Role" }).locator("option").allTextContents();
        assert.ok(!adminOptions.includes("Admin") && !adminOptions.includes("Super Admin / Owner"), "admins cannot assign owner/admin");
        assert.ok(adminOptions.includes("Quality / QC"));
        await expect(page.getByText("Only an owner can create owner or admin logins.", { exact: false })).toBeVisible();
        await page.close();
      });
    }
  } finally { await browser.close(); }
});
