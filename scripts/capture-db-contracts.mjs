import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

const api = new URL(process.env.EOS_EVIDENCE_SUPABASE_URL ?? "http://127.0.0.1:56521");
const web = new URL(process.env.EOS_EVIDENCE_APP_URL ?? "http://localhost:3107");
for (const url of [api, web]) {
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "Use an isolated loopback stack for synthetic browser evidence.");
}
const serviceKey = process.env.EOS_EVIDENCE_SUPABASE_SERVICE_KEY;
const anonKey = process.env.EOS_EVIDENCE_SUPABASE_ANON_KEY;
assert.ok(serviceKey, "Set EOS_EVIDENCE_SUPABASE_SERVICE_KEY for the local stack.");
assert.ok(anonKey, "Set EOS_EVIDENCE_SUPABASE_ANON_KEY for the local stack.");
const service = createClient(api.href, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

function data(result) {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

const sample = "dca11000-0000-4000-8000-00000000000";
const company = `${sample}1`;
const profile = `${sample}2`;
const password = randomBytes(24).toString("base64url");
const companyRow = data(await service.from("companies").select("id").limit(1).maybeSingle());
if (companyRow) assert.equal(companyRow.id, company, "This stack already contains a different company.");
else data(await service.from("companies").insert({ id: company, name: "ExtrusionOS Training Factory" }));

async function operator(role, name) {
  const email = `contracts-${role}@example.com`;
  const existing = data(await service.auth.admin.listUsers()).users.find(candidate => candidate.email === email);
  const { user } = existing
    ? data(await service.auth.admin.updateUserById(existing.id, { password, email_confirm: true }))
    : data(await service.auth.admin.createUser({ email, password, email_confirm: true }));
  data(await service.from("app_users").upsert({
    id: user.id, company_id: company, is_active: true, full_name: name, email, role
  }, { onConflict: "id" }));
  return email;
}
const owner = await operator("owner", "Asha Rao");
const reviewer = await operator("admin", "Vikram Shah");

for (const record of [
  { id: `${sample}3`, customer_name: "Narmada Facade Systems", phone: "9000000123", state: "Maharashtra" },
  { id: `${sample}4`, customer_name: "Narmada Facade Systems Projects", phone: "+91 9000000123" },
  { id: `${sample}5`, customer_name: "Kaveri Fabrication" }
]) {
  if (!data(await service.from("customers").select("id").eq("id", record.id).maybeSingle())) {
    data(await service.from("customers").insert({ company_id: company, gst_registration: "unregistered", ...record }));
  }
}
if (!data(await service.from("aluminium_profiles").select("id").eq("id", profile).maybeSingle())) {
  data(await service.from("aluminium_profiles").insert({
    id: profile, company_id: company, profile_code: "SL-032", profile_name: "Sliding Interlock 32 mm",
    section_weight_kg_per_m: 1.84
  }));
}

const output = fileURLToPath(new URL("../docs/evidence/FS_DATABASE_CONTRACTS/", import.meta.url));
await mkdir(output, { recursive: true });
const capture = (page, file) => page.screenshot({ path: `${output}/${file}`, animations: "disabled" });
const browser = await chromium.launch();
const url = path => new URL(path, web).href;

async function login(email, viewport) {
  // Use real local Auth and the same SSR session cookies as the application.
  const cookies = new Map();
  const auth = createServerClient(api.href, anonKey, { cookies: {
    getAll: () => [...cookies.values()],
    setAll: updates => { for (const cookie of updates) cookies.set(cookie.name, cookie); }
  } });
  data(await auth.auth.signInWithPassword({ email, password }));
  const context = await browser.newContext({ viewport });
  await context.addCookies([...cookies.values()].map(({ name, value }) => ({ name, value, url: web.origin + "/" })));
  return context.newPage();
}

const governance = "/settings/master-cleanup";
const profileUrl = `${governance}?master=aluminium_profiles&scope=all&q=SL-032`;
try {
  const page = await login(owner, { width: 1360, height: 1050 });
  await page.goto(url(governance), { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "Master data governance" })).toBeVisible();
  await expect(page.getByText(/2 incomplete of 3 active customers/)).toBeVisible();
  await capture(page, "master-worklist-desktop.png");
  await page.getByText("Find and consolidate duplicates", { exact: true }).click();
  await page.getByRole("button", { name: "Find likely duplicate identities" }).click();
  await expect(page.getByRole("button", { name: /Compare Narmada Facade Systems/ })).toBeVisible();
  await page.getByRole("button", { name: /Compare Narmada Facade Systems/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "incompatible identity" })).toBeVisible();

  await page.goto(url(profileUrl), { waitUntil: "networkidle" });
  const record = page.getByRole("listitem").filter({ hasText: "Sliding Interlock 32 mm" });
  const profileRecord = record.filter({ has: page.getByText("SL-032", { exact: true }) });
  await expect(profileRecord.getByText("SL-032")).toBeVisible();
  const current = data(await service.from("aluminium_profiles").select("section_weight_kg_per_m").eq("id", profile).single());
  const pending = page.getByRole("listitem").filter({ hasText: "Sliding Interlock 32 mm / Section weight" })
    .filter({ has: page.getByText("pending", { exact: true }) });
  let nextWeight = current.section_weight_kg_per_m === 2.135 ? 2.28 : 2.135;
  if (await pending.count()) {
    nextWeight = Number(await pending.locator("dd").last().textContent());
  } else {
    await profileRecord.getByText("Request critical change", { exact: true }).click();
    await profileRecord.getByLabel("Proposed value").fill(String(nextWeight));
    await profileRecord.getByLabel("Reason").fill("Measured section weight from the approved inspection.");
    await profileRecord.getByRole("button", { name: "Request review" }).click();
  }
  await expect(pending.getByText("Awaiting a different administrator.")).toBeVisible();
  assert.equal(data(await service.from("aluminium_profiles").select("section_weight_kg_per_m").eq("id", profile).single()).section_weight_kg_per_m,
    current.section_weight_kg_per_m, "A pending review must preserve the current weight.");
  await capture(page, "master-review-pending.png");

  const approval = await login(reviewer, { width: 1360, height: 1050 });
  await approval.goto(url(profileUrl), { waitUntil: "networkidle" });
  const request = approval.getByRole("listitem").filter({ hasText: "Measured section weight from the approved inspection." })
    .filter({ has: approval.getByRole("button", { name: "Approve and apply" }) });
  await request.getByRole("button", { name: "Approve and apply" }).click();
  await expect.poll(async () => data(await service.from("aluminium_profiles").select("section_weight_kg_per_m").eq("id", profile).single()).section_weight_kg_per_m,
    { timeout: 20_000 }).toBe(nextWeight);
  await expect(request).toHaveCount(0);
  await capture(approval, "master-review-approved.png");

  await approval.getByRole("link", { name: "Reference health" }).click();
  await expect(approval.getByRole("heading", { name: "Reference health" })).toBeVisible();
  await expect(approval.getByText("Validated keys", { exact: true })).toBeVisible();
  await expect(approval.getByText("maintenance breakdown id", { exact: true })).toBeVisible();
  await capture(approval, "reference-health-desktop.png");

  const mobile = await login(owner, { width: 390, height: 900 });
  await mobile.goto(url(governance));
  await expect(mobile.getByRole("heading", { name: "Master data governance" })).toBeVisible();
  await expect(mobile.getByText("Kaveri Fabrication", { exact: true })).toBeVisible();
  const overflow = await mobile.evaluate(() => {
    if (document.documentElement.scrollWidth <= window.innerWidth) return [];
    return [...document.querySelectorAll("body *")].filter(node => node.getBoundingClientRect().right > window.innerWidth + 1)
      .slice(0, 8).map(node => `${node.tagName} ${String(node.className)}`);
  });
  assert.deepEqual(overflow, [], "Mobile view must fit the viewport.");
  await capture(mobile, "master-worklist-mobile.png");
  console.log("Signed-in owner and administrator verified master worklist, duplicate comparison, independent approval, reference health and phone layout.");
} finally {
  await browser.close();
}
