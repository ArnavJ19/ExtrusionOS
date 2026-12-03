import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect as playwrightExpect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import axe from "axe-core";
import { dockerExecutable } from "./lib/local-acceptance-db.mjs";

const output = resolve(process.argv[2] ?? "docs/evidence/FS_NAVIGATION_WORKSTREAM");
const expect = playwrightExpect.configure({ timeout: 30_000 });
mkdirSync(output, { recursive: true });
const database = process.env.FS_NAVIGATION_REPLAY_CONTAINER ?? "extrusionos-fs-navigation-verified";
assert.match(database, /^extrusionos-fs-navigation-[a-z0-9-]+$/);
const acceptance = "extrusionos-acceptance-20261020";
const authPort = 55431;
const restPort = 55553;
const gatewayPort = 55554;
const appPort = 3424;
const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;
const appUrl = `http://localhost:${appPort}`;
const run = randomUUID().slice(0, 8);
const network = `extrusionos-navigation-${run}`;
const rest = `${network}-rest`;
const root = fileURLToPath(new URL("../", import.meta.url));
const quote = value => `'${String(value).replaceAll("'", "''")}'`;

function docker(args, input) {
  const result = spawnSync(dockerExecutable, args, { input, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  assert.equal(result.status, 0, `Local Docker ${args[0]} failed. ${result.error?.message ?? ""}`);
  return result.stdout.trim();
}

function sql(command) {
  const result = spawnSync(dockerExecutable, ["exec", "-i", database, "psql", "-X", "-qAt", "-U", "postgres", "-d", "fs_replay", "-v", "ON_ERROR_STOP=1"],
    { input: command, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (result.status !== 0) throw new Error(result.stderr?.split(/\r?\n/).find(line => line.startsWith("ERROR:")) ?? "Local SQL failed");
  return result.stdout.trim();
}

assert.equal(docker(["inspect", "--format", '{{index .Config.Labels "codex.fs-replay"}}', database]), "true");
assert.ok(sql("select to_regprocedure('public.search_records(text,integer)') is not null") === "t", "Replay the current migrations first.");
const jwtSetting = JSON.parse(docker(["inspect", "--format", "{{json .Config.Env}}", `supabase_rest_${acceptance}`]))
  .find(value => value.startsWith("PGRST_JWT_SECRET="));
assert.ok(jwtSetting, "The local Auth stack must be running.");
const config = docker(["exec", `supabase_kong_${acceptance}`, "cat", "/home/kong/kong.yml"]);
const keys = new Map([...config.matchAll(/\b(eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g)].map(([, key]) =>
  [JSON.parse(Buffer.from(key.split(".")[1], "base64url")).role, key]));
const anonKey = keys.get("anon");
const serviceKey = keys.get("service_role");
assert.ok(anonKey && serviceKey, "The local gateway keys are unavailable.");

const identities = [];
const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(`http://127.0.0.1:${authPort}`, serviceKey, clientOptions);
const mainCompany = randomUUID();
const otherCompany = randomUUID();
const ids = Object.fromEntries(["customer", "foreign", "order", "orderLine", "invoice", "profile", "die", "job", "dispatch", "vendor", "task",
  "dealer", "lab", "instrument", "oven", "recipe", "treatment"].map(key => [key, randomUUID()]));
const entry = (kind, n = "1017") => `${kind}-${run.toUpperCase()}-${n}`;
const q = key => quote(ids[key]);
const report = { target: "Local Supabase Auth, PostgREST, and replayed PostgreSQL. Synthetic records.",
  checks: [], accessibility: [], renderingIssues: [], screenshots: [] };
const gateway = createServer((incoming, outgoing) => {
  const url = new URL(incoming.url, gatewayUrl);
  const isRest = url.pathname.startsWith("/rest/v1/");
  const upstream = new URL(`http://127.0.0.1:${isRest ? restPort : authPort}`);
  const path = (isRest ? url.pathname.slice("/rest/v1".length) : url.pathname) + url.search;
  const backend = request(new URL(path, upstream), { method: incoming.method, headers: { ...incoming.headers, host: upstream.host } }, response => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  backend.on("error", () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  incoming.pipe(backend);
});

let app, browser;
let appLog = "";
let networkStarted = false, restStarted = false;
const screenshot = async (page, name) => {
  await page.screenshot({ path: join(output, name), animations: "disabled", caret: "initial" });
  report.screenshots.push(name);
};

async function actor(role, company) {
  const email = `navigation.${role}.${company.slice(0, 8)}.${run}@example.invalid`;
  const password = `${randomUUID()}B9!`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.ok(created.data.user, "Could not create a local test login.");
  const id = created.data.user.id;
  identities.push(id);
  sql(`insert into auth.users(id,email) values (${quote(id)},${quote(email)});
    insert into public.app_users(id,company_id,full_name,email,role,is_active,status)
    values (${quote(id)},${quote(company)},'Navigation Test User',${quote(email)},${quote(role)},true,'active');`);
  const client = createClient(gatewayUrl, anonKey, clientOptions);
  const login = await client.auth.signInWithPassword({ email, password });
  assert.ok(login.data.session, "Could not sign in to the local Auth stack.");
  return { id, client, email, password };
}

async function search(client, query) {
  const result = await client.rpc("search_records", { p_query: query });
  assert.equal(result.error, null, result.error?.message);
  return result.data;
}

async function login(browser, actor, viewport) {
  const context = await browser.newContext({ baseURL: appUrl, viewport, serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", error => report.renderingIssues.push(error.message));
  page.on("console", message => {
    if (/Encountered two children with the same key|hydration mismatch|tree hydrated|Hydration failed/.test(message.text())) {
      report.renderingIssues.push(message.text().split("\n")[0]);
    }
  });
  page.setDefaultTimeout(50_000);
  await page.goto("/login");
  await page.getByLabel("Email").fill(actor.email);
  await page.getByLabel("Password").fill(actor.password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 90_000 });
  return page;
}

try {
  const credential = randomUUID();
  sql(`alter role authenticator login password ${quote(credential)}; grant anon, authenticated, service_role to authenticator;`);
  docker(["network", "create", "--label", "codex.fs-replay=true", network]);
  networkStarted = true;
  docker(["network", "connect", network, database]);
  docker(["run", "-d", "--name", rest, "--network", network, "-p", `127.0.0.1:${restPort}:3000`, "-e", jwtSetting,
    "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon", "-e", "PGRST_SERVER_PORT=3000",
    "-e", `PGRST_DB_URI=postgres://authenticator:${credential}@${database}/fs_replay`, "public.ecr.aws/supabase/postgrest:v14.14"]);
  restStarted = true;
  await new Promise(resolve => gateway.listen(gatewayPort, "127.0.0.1", resolve));
  sql(`begin; set local session_replication_role=replica;
    insert into public.companies(id,name,gst_state_code) values(${quote(mainCompany)},'Navigation Factory','07'),(${quote(otherCompany)},'Other Navigation Factory','07'); commit;`);
  const owner = await actor("owner", mainCompany);
  const quality = await actor("quality", mainCompany);
  const sales = await actor("sales_manager", mainCompany);
  const foreign = await actor("owner", otherCompany);
  sql(`begin;
    insert into public.customers(id,company_id,customer_name,phone,shipping_address) values
    (${q("customer")},${quote(mainCompany)},'Navline Aluminium Works','+91 98654-32110','Navigation acceptance delivery bay'),
    (${q("foreign")},${quote(otherCompany)},'Foreign Navigation Aluminium',null,null);
    insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m)
      values(${q("profile")},${quote(mainCompany)},${quote(entry("PF"))},'Navigation mullion',1.35);
    insert into public.dies(id,company_id,die_number,profile_id,die_status)
      values(${q("die")},${quote(mainCompany)},${quote(entry("DIE"))},${q("profile")},'active');
    insert into public.orders(id,company_id,order_number,customer_id,order_date,requested_weight_kg,manufacturing_weight_kg,production_quantity_kg) values
      (${q("order")},${quote(mainCompany)},${quote(entry("SO"))},${q("customer")},current_date,640,640,640);
    insert into public.orders(company_id,customer_id,order_date)
      select ${quote(mainCompany)},${q("customer")},current_date from generate_series(1,12);
    insert into public.invoices(id,company_id,invoice_number,customer_id,order_id,place_of_supply_state_code)
      values(${q("invoice")},${quote(mainCompany)},${quote(entry("INV"))},${q("customer")},${q("order")},'07');
    -- Historical records for the read and review paths in this disposable database.
    set local session_replication_role=replica;
    insert into public.order_items(id,company_id,order_id,profile_id,die_id,quantity_kg)
      values(${q("orderLine")},${quote(mainCompany)},${q("order")},${q("profile")},${q("die")},640);
    insert into public.production_jobs(id,company_id,job_number,order_id,profile_id,die_id,status,planned_quantity_kg,actual_quantity_kg,completed_at,source_line_id)
      values(${q("job")},${quote(mainCompany)},${quote(entry("JOB"))},${q("order")},${q("profile")},${q("die")},'completed',420,400,now(),${q("orderLine")});
    insert into public.production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg)
      values(${quote(mainCompany)},${q("job")},${q("orderLine")},420);
    insert into public.quality_inspections(company_id,production_job_id,profile_id,batch_number,inspection_date,status,quantity_checked_kg)
      values(${quote(mainCompany)},${q("job")},${q("profile")},${quote(entry("QC"))},current_date,'rework',400);
    insert into public.dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,number_of_bundles,total_weight_kg,total_tare_weight_kg)
      values(${q("dispatch")},${quote(mainCompany)},${q("order")},${quote(entry("DSP"))},current_date,'in_transit',2,400,4);
    insert into public.dispatch_party_snapshots(dispatch_id,company_id,order_id,party,basis,recorded_by)
      select ${q("dispatch")},${quote(mainCompany)},${q("order")},captured->'party',captured->>'basis',${quote(owner.id)}
      from private.downstream_order_party(${quote(mainCompany)},${q("order")}) as captured;
    insert into public.packing_list_items(company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,production_job_id,source_line_id,order_item_id,source_kind)
      values (${quote(mainCompany)},${q("dispatch")},${q("profile")},${quote(entry("BUNDLE-A"))},40,202,2,${q("job")},${q("job")},${q("orderLine")},'production'),
             (${quote(mainCompany)},${q("dispatch")},${q("profile")},${quote(entry("BUNDLE-B"))},40,202,2,${q("job")},${q("job")},${q("orderLine")},'production');
    set local session_replication_role=origin;
    insert into public.production_jobs(company_id,job_number,order_id,profile_id,die_id,status,planned_quantity_kg,source_line_id)
      select ${quote(mainCompany)},'JOB-EXTRA-' || n,${q("order")},${q("profile")},${q("die")},'planned',20,${q("orderLine")} from generate_series(1,10) n;
    insert into public.sales_activities(company_id,customer_id,activity_type,activity_date)
      values(${quote(mainCompany)},${q("customer")},'call',current_date);
    insert into public.order_cost_breakdown(company_id,order_id,customer_name,profile_name,month_key,revenue,rate_per_kg)
      values(${quote(mainCompany)},${q("order")},'Navline Aluminium Works','Navigation mullion',to_char(current_date,'YYYY-MM'),124800,195);
    insert into public.vendors(id,company_id,vendor_name,vendor_type) values(${q("vendor")},${quote(mainCompany)},'Legacy Supplier Accounting','other');
    insert into public.lab_requests(id,company_id,request_number,sample_ref,material_kind,material_note,lab_vendor_id,tests,promised_date,created_by)
      values(${q("lab")},${quote(mainCompany)},${quote(entry("LAB"))},'Sample coupon','other','Fixture coupon',${q("vendor")},'[]',current_date+7,${quote(quality.id)});
    insert into public.measuring_instruments(id,company_id,code,name,unit,range_min,range_max,registered_by)
      values(${q("instrument")},${quote(mainCompany)},${quote(entry("MI"))},'Navigation Hardness Tester','HW',0,20,${quote(quality.id)});
    insert into public.machines(id,company_id,machine_name,machine_type)
      values(${q("oven")},${quote(mainCompany)},'Navigation Ageing Oven','aging_oven');
    insert into public.treatment_recipes(id,company_id,recipe_code,revision,name,process,alloys,target_temper,
      temp_min_c,temp_max_c,soak_min_minutes,soak_max_minutes,min_readings,status,created_by,approved_by)
      values(${q("recipe")},${quote(mainCompany)},'navline_ageing',4,'Navigation ageing cycle','artificial_ageing',
        array['6063'],'T6',175,195,120,135,2,'approved',${quote(quality.id)},${quote(owner.id)});
    insert into public.treatment_batches(id,company_id,batch_number,recipe_id,machine_id,load_note,loaded_by)
      values(${q("treatment")},${quote(mainCompany)},${quote(entry("HT"))},${q("recipe")},${q("oven")},'Navigation test batch',${quote(owner.id)});
    insert into public.treatment_inputs(company_id,batch_id,production_job_id,profile_id,quantity_kg)
      values(${quote(mainCompany)},${q("treatment")},${q("job")},${q("profile")},400);
    insert into public.calibration_records(company_id,equipment_name,equipment_id_code,calibration_date,next_due_date)
      values(${quote(mainCompany)},'Registered hardness tester',${quote(entry("MI"))},current_date,current_date+45),
        (${quote(mainCompany)},'Unrelated gauge','NON-MATCHING-GAUGE',current_date,current_date+45);
    insert into public.tasks(id,company_id,title,status,priority,due_date,assigned_to,related_entity_type,related_entity_id)
      values (${q("task")},${quote(mainCompany)},'Navigation check: confirm revised drawing','open','high',current_date-1,${quote(owner.id)},'order',${q("order")});
    insert into public.tasks(company_id,title,status,priority,due_date)
      select ${quote(mainCompany)},'Review pending specification ' || n,'open','normal',current_date+1 from generate_series(1,251) n;
    insert into public.dealers(id,company_id,dealer_code,dealer_name)
      values(${q("dealer")},${quote(mainCompany)},${quote(entry("DLR"))},'Navline Dealer');
    update public.orders set dealer_id=${q("dealer")} where id=(select id from public.orders
      where company_id=${quote(mainCompany)} and id<>${q("order")} order by id limit 1);
    insert into public.dealer_orders(company_id,dealer_id,order_number,created_at,status,factory_committed_date,linked_order_id)
      select ${quote(mainCompany)},${q("dealer")},'DEALER-' || n,now()-(n || ' days')::interval,'dealer_order_submitted',
        case when n=252 then current_date-2 end,
        case when n=1 then (select id from public.orders where dealer_id=${q("dealer")} limit 1) end
      from generate_series(1,252) n;
    commit;`);
  const invoiceNumber = sql(`select invoice_number from public.invoices where id=${q("invoice")}`);
  const orderNumber = sql(`select order_number from public.orders where id=${q("order")}`);
  const mistypedInvoice = `${invoiceNumber.slice(0, -1)}${invoiceNumber.endsWith("8") ? "9" : "8"}`;
  const invoice = await search(owner.client, invoiceNumber);
  assert.equal(invoice[0].record_id, ids.invoice);
  const typo = await search(owner.client, mistypedInvoice);
  assert.ok(typo.some(item => item.record_id === ids.invoice), "The mistyped invoice number should still match.");
  assert.ok((await search(owner.client, "98654 32110")).some(item => item.record_id === ids.customer));
  assert.equal((await search(quality.client, invoiceNumber)).some(item => item.record_id === ids.invoice), false);
  assert.equal((await search(foreign.client, invoiceNumber)).some(item => item.record_id === ids.invoice), false);
  assert.equal((await createClient(gatewayUrl, anonKey, clientOptions).rpc("search_records", { p_query: invoiceNumber })).data, null);
  sql(`update public.vendors set vendor_name='Navline Materials Lab' where id=${q("vendor")};`);
  assert.ok((await search(owner.client, "Navline Materials Lab")).some(item => item.record_id === ids.vendor));
  assert.equal((await search(owner.client, "Legacy Supplier Accounting")).some(item => item.record_id === ids.vendor), false);
  report.checks.push("Exact, partial and mistyped search, approved phone lookup, role and tenant boundaries, anonymous denial, and source update propagation");

  app = spawn(process.execPath, [fileURLToPath(import.meta.resolve("next/dist/bin/next")), "dev", "--hostname", "localhost", "--port", String(appPort)], {
    cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NEXT_DIST_DIR: ".next-fs-navigation-browser",
      NEXT_PUBLIC_SUPABASE_URL: gatewayUrl, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonKey, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey, RESEND_API_KEY: "", EMAIL_WEBHOOK_URL: "", EMAIL_WEBHOOK_SECRET: "", NVIDIA_API_KEY: "" },
  });
  for (const stream of [app.stdout, app.stderr]) stream.on("data", chunk => { appLog = (appLog + chunk).slice(-16_000); });
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (app.exitCode !== null) break;
    try { if ((await fetch(`${appUrl}/login`, { signal: AbortSignal.timeout(8000) })).ok) { ready = true; break; } } catch { /* App is compiling */ }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  assert.ok(ready, "The local application did not start.");
  const fallback = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  browser = await chromium.launch({ executablePath: !existsSync(chromium.executablePath()) && existsSync(fallback) ? fallback : undefined });
  const desktop = await login(browser, owner, { width: 1440, height: 1000 });
  await expect(desktop.getByRole("heading", { name: "My Work Today" })).toBeVisible();
  await expect(desktop.getByRole("heading", { name: "Navigation check: confirm revised drawing", exact: true })).toBeVisible();
  await expect(desktop.getByRole("region", { name: "Production team queue" }).getByText("Could not load this queue", { exact: false })).toHaveCount(0);
  await screenshot(desktop, "01-my-work.png");
  await desktop.keyboard.press("Control+k");
  const palette = desktop.getByRole("combobox", { name: "Find records" });
  await expect(palette).toBeFocused();
  await expect(desktop.getByRole("navigation", { name: "Quick actions" })).toBeVisible();
  await palette.fill(mistypedInvoice);
  await expect(desktop.getByRole("option", { name: new RegExp(invoiceNumber) })).toBeVisible();
  await screenshot(desktop, "02-command-palette.png");
  await desktop.keyboard.press("Enter");
  await expect(desktop).toHaveURL(new RegExp(`/invoices/${ids.invoice}$`));
  await desktop.goto(`/search?q=${encodeURIComponent(orderNumber)}`);
  await desktop.getByRole("link", { name: orderNumber, exact: true }).click();
  await expect(desktop).toHaveURL(new RegExp(`/orders/${ids.order}$`));
  const pin = desktop.getByRole("button", { name: `Pin ${orderNumber}` });
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await desktop.reload();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await expect(desktop.getByRole("link", { name: "Order profitability" })).toBeVisible();
  await screenshot(desktop, "03-order-record.png");
  const timelineNav = desktop.getByRole("navigation", { name: "Order timeline sources" });
  await timelineNav.getByRole("link", { name: "Production jobs" }).click();
  await expect(desktop.getByRole("list", { name: "Production jobs" }).getByRole("listitem")).toHaveCount(10);
  await desktop.getByRole("link", { name: "More timeline records" }).click();
  await expect(desktop.getByRole("list", { name: "Production jobs" }).getByRole("listitem")).toHaveCount(1);
  await timelineNav.getByRole("link", { name: "Inspections" }).click();
  await expect(desktop.getByRole("list", { name: "Inspections" }).getByRole("link", { name: new RegExp(entry("QC")) })).toBeVisible();
  await timelineNav.getByRole("link", { name: "Latest events" }).click();
  await expect(desktop.getByRole("list", { name: "Latest order events" })).toBeVisible();
  await desktop.locator("#order-timeline").scrollIntoViewIfNeeded();
  await screenshot(desktop, "09-order-timeline.png");
  await desktop.getByRole("link", { name: "Order profitability" }).click();
  await expect(desktop.getByRole("heading", { name: `Profitability for ${orderNumber}` })).toBeVisible();
  await expect(desktop.getByText("Navigation mullion", { exact: true })).toBeVisible();
  report.checks.push("Keyboard search, persistent record pin, order timeline pagination, exact inspection link, and order profitability");

  const mobile = await login(browser, quality, { width: 390, height: 900 });
  await mobile.goto("/quality/workflows");
  await expect(mobile.getByRole("heading", { name: "Quality workflows" })).toBeVisible();
  await screenshot(mobile, "04-quality-workflows-mobile.png");
  await mobile.goto("/tasks/specialist/database?view=lab&state=all");
  await expect(mobile).toHaveURL(/\/quality\/workflows\/lab\?/);
  await expect(mobile.getByRole("heading", { name: "Laboratory testing" })).toBeVisible();
  await screenshot(mobile, "05-lab-workflow-mobile.png");
  await mobile.getByText("Columns", { exact: true }).click();
  await mobile.getByRole("checkbox", { name: "Owner", exact: true }).uncheck();
  const labExport = mobile.waitForEvent("download");
  await mobile.getByRole("button", { name: "Export this page as CSV" }).click();
  assert.equal((await labExport).suggestedFilename(), "lab-page-1.csv");
  await mobile.getByRole("button", { name: new RegExp(entry("LAB")) }).click();
  await expect(mobile).toHaveURL(new RegExp(`/quality/workflows/lab/${ids.lab}$`));
  await mobile.goto(`/search?q=${encodeURIComponent(invoiceNumber)}`);
  await expect(mobile.getByText("No matching records. Try a shorter number or name.")).toBeVisible();
  report.checks.push("Quality workflow directory, legacy lab bookmark with filters, shared mobile table and CSV, and restricted search");
  await mobile.goto(`/search?q=${encodeURIComponent(entry("LAB"))}`);
  await mobile.getByRole("link", { name: entry("LAB"), exact: true }).click();
  await expect(mobile).toHaveURL(new RegExp(`/quality/workflows/lab/${ids.lab}$`));
  assert.equal((await search(sales.client, entry("LAB"))).length, 0);
  assert.equal((await search(foreign.client, entry("LAB"))).length, 0);
  await mobile.goto(`/search?q=${encodeURIComponent(entry("MI"))}`);
  await mobile.getByRole("link", { name: entry("MI"), exact: true }).click();
  await mobile.getByRole("link", { name: "Open calibration records" }).click();
  await expect(mobile.getByRole("heading", { name: "Calibration Records for Navigation Hardness Tester" })).toBeVisible();
  await expect(mobile.getByText("Registered hardness tester", { exact: true })).toBeVisible();
  await expect(mobile.getByText("Unrelated gauge", { exact: true })).toHaveCount(0);
  await screenshot(mobile, "14-instrument-calibration-mobile.png");
  await mobile.getByRole("link", { name: "Back to instrument" }).click();
  await expect(mobile).toHaveURL(new RegExp(`/quality/workflows/instruments/${ids.instrument}$`));
  report.checks.push("Workflow search opens the exact lab request and the instrument round trip shows only its calibration evidence");

  await desktop.goto("/customers/new");
  await desktop.getByRole("button", { name: "Save record", exact: true }).click();
  await expect(desktop.getByLabel(/Customer name/i)).toBeFocused();
  await expect(desktop.getByLabel(/Customer name/i)).toHaveAttribute("aria-invalid", "true");
  await screenshot(desktop, "06-customer-validation.png");
  await desktop.getByLabel(/Customer name/i).fill(`Navigation Browser ${run}`);
  await desktop.getByRole("combobox", { name: "GST registration" }).click();
  await desktop.getByRole("option", { name: "Unregistered (no GSTIN)", exact: true }).click();
  await desktop.getByRole("link", { name: "Cancel", exact: true }).click();
  await expect(desktop.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeVisible();
  await screenshot(desktop, "07-unsaved-review.png");
  await desktop.keyboard.press("Escape");
  await desktop.getByRole("button", { name: "Save record", exact: true }).click();
  await expect(desktop).toHaveURL(/\/customers\/[0-9a-f-]{36}$/i);
  assert.ok((await search(owner.client, `Navigation Browser ${run}`)).some(item => item.type_key === "customer"));
  report.checks.push("Customer form inline validation and error focus, unsaved-changes review, successful server save, and automatic search indexing");

  await desktop.goto("/vendors/new");
  await desktop.getByLabel("Vendor name", { exact: false }).fill(`Navline Supplies ${run}`);
  await desktop.getByRole("combobox", { name: "GST registration" }).click();
  await desktop.getByRole("option", { name: "Unregistered (no GSTIN)", exact: true }).click();
  await desktop.getByRole("button", { name: "Save record", exact: true }).click();
  await expect(desktop).toHaveURL(/\/vendors\/[0-9a-f-]{36}$/i);
  const vendorId = new URL(desktop.url()).pathname.split("/").at(-1);
  await expect(desktop.getByRole("complementary", { name: "Next action" }).getByRole("link", { name: "Review vendor details" })).toBeVisible();
  assert.ok((await search(owner.client, `Navline Supplies ${run}`)).some(item => item.type_key === "vendor"));

  await desktop.goto("/inventory/new");
  await desktop.getByLabel("Item code", { exact: false }).fill(entry("STK"));
  await desktop.getByLabel("Item name", { exact: false }).fill("Navline stock item");
  await desktop.getByRole("button", { name: "Save record", exact: true }).click();
  await expect(desktop).toHaveURL(/\/inventory\/[0-9a-f-]{36}$/i);
  await expect(desktop.getByRole("complementary", { name: "Next action" }).getByRole("link", { name: "Review storage locations" })).toBeVisible();
  assert.ok((await search(owner.client, entry("STK"))).some(item => item.type_key === "inventory_item"));

  await desktop.goto("/machines/new");
  await desktop.getByLabel("Machine Name", { exact: false }).fill(`Navline Press ${run}`);
  await desktop.getByLabel("Press Capacity (Ton)", { exact: true }).fill("1500");
  await desktop.getByRole("button", { name: "Save record", exact: true }).click();
  await expect(desktop).toHaveURL(/\/machines\/[0-9a-f-]{36}$/i);
  const machinePath = new URL(desktop.url()).pathname;
  const machineId = machinePath.split("/").at(-1);
  sql(`update public.machines set location='Press bay A',notes='Recorded before the edit',is_active=false where id=${quote(machineId)};`);
  await desktop.goto(`${machinePath}/edit`);
  await expect(desktop.getByLabel(/Machine ID/)).toHaveValue(/\S/);
  await expect(desktop.getByLabel("Press Capacity (Ton)", { exact: true })).toHaveValue("1500");
  await desktop.getByLabel("Machine Name", { exact: false }).fill(`Navline Press Revised ${run}`);
  await desktop.getByRole("button", { name: "Save record", exact: true }).click();
  await expect(desktop).toHaveURL(new RegExp(`${machinePath}$`));
  assert.equal(sql(`select format('%s|%s|%s|%s',press_capacity_ton::int,location,notes,is_active) from public.machines where id=${quote(machineId)}`),
    "1500|Press bay A|Recorded before the edit|f");
  await desktop.getByRole("link", { name: "Energy readings", exact: true }).click();
  await expect(desktop.getByRole("heading", { name: new RegExp(`Energy readings for Navline Press Revised`) })).toBeVisible();
  await desktop.getByRole("link", { name: "Back to machine", exact: true }).click();
  await desktop.getByRole("link", { name: "Maintenance history", exact: true }).click();
  await expect(desktop.getByRole("heading", { name: new RegExp(`Maintenance and breakdowns for Navline Press Revised`) })).toBeVisible();
  report.checks.push("Vendor and stock item saves index immediately; machine create and edit preserve stored fields and link to energy and maintenance history");

  await desktop.goto("/expenses/new");
  const saveExpense = desktop.getByRole("button", { name: "Save expense", exact: true });
  const expenseTotal = desktop.getByLabel("Total amount (calculated)", { exact: true });
  await saveExpense.click();
  await expect(desktop.getByLabel(/Description/)).toBeFocused();
  await desktop.getByLabel(/Description/).fill(`Navigation acceptance expense ${run}`);
  const expenseVendor = desktop.getByRole("combobox", { name: "Vendor", exact: true });
  await expenseVendor.fill(`Navline Supplies ${run}`);
  await desktop.getByRole("option", { name: new RegExp(`Navline Supplies ${run}`) }).click();
  await desktop.getByLabel("Quantity", { exact: true }).fill("2");
  await desktop.getByLabel("Rate (leave 0 for a lump-sum base)", { exact: true }).fill("125");
  await desktop.getByLabel("GST / tax amount", { exact: true }).fill("45");
  await expect(expenseTotal).toHaveValue("295");
  await expect(expenseTotal).not.toHaveAttribute("aria-invalid", "true");
  await expenseTotal.scrollIntoViewIfNeeded();
  await screenshot(desktop, "16-manual-expense.png");
  await saveExpense.click();
  await expect(desktop).toHaveURL(/\/expenses\/[0-9a-f-]{36}$/i);
  const expensePath = new URL(desktop.url()).pathname;
  const expenseId = expensePath.split("/").at(-1);
  assert.equal(sql(`select format('%s|%s|%s',total_amount::int,approval_status,vendor_id) from public.expense_ledger where id=${quote(expenseId)}`),
    `295|draft|${vendorId}`);
  await desktop.goto(`${expensePath}/edit`);
  await expect(expenseVendor).toHaveValue(new RegExp(`Navline Supplies ${run}`));
  await desktop.getByLabel("Quantity", { exact: true }).fill("3");
  await expect(expenseTotal).toHaveValue("420");
  await saveExpense.click();
  await expect(desktop).toHaveURL(new RegExp(`${expensePath}$`));
  assert.equal(sql(`select total_amount::int from public.expense_ledger where id=${quote(expenseId)}`), "420");
  report.checks.push("Manual expenses validate inline, find a vendor, derive and save totals, then reload the authorised record for editing");

  await desktop.goto("/orders/database");
  await expect(desktop.getByText("Showing 1-10 of 13", { exact: true })).toBeVisible();
  const download = desktop.waitForEvent("download");
  await desktop.getByRole("button", { name: "Export this page as CSV" }).click();
  assert.equal((await download).suggestedFilename(), "orders-page-1.csv");
  await screenshot(desktop, "08-orders-database.png");
  await desktop.getByRole("button", { name: "Next", exact: true }).click();
  await expect(desktop.getByText("Showing 11-13 of 13", { exact: true })).toBeVisible();
  report.checks.push("Ten rows on page one, remaining rows on page two, and a correctly scoped CSV download");

  await desktop.goto(`/customers/${ids.customer}`);
  await expect(desktop.getByRole("complementary", { name: "Next action" }).getByRole("link", { name: "Customer contact history" })).toHaveAttribute("href", `/crm/customer/${ids.customer}`);
  await expect(desktop.getByText("Latest CRM contact", { exact: true })).toBeVisible();
  await expect(desktop.getByText(/^Call · /)).toBeVisible();
  await expect(desktop.getByRole("region", { name: "Customer price and margin history" }).getByRole("link", { name: orderNumber })).toBeVisible();
  await desktop.locator("#customer-commercial-history").scrollIntoViewIfNeeded();
  await screenshot(desktop, "10-customer-history.png");
  const salesPage = await login(browser, sales, { width: 1200, height: 920 });
  await salesPage.goto(`/customers/${ids.customer}`);
  await expect(salesPage.getByText("Latest CRM contact", { exact: true })).toBeVisible();
  await expect(salesPage.getByRole("region", { name: "Customer price and margin history" })).toHaveCount(0);
  report.checks.push("Customer 360 joins CRM and recorded pricing by customer; the sales role cannot see margin");

  await desktop.goto(`/profiles/${ids.profile}`);
  await expect(desktop.getByRole("complementary", { name: "Next action" }).getByRole("link", { name: "Review approved alloy and temper specifications" })).toHaveAttribute("href", `/profiles/${ids.profile}/specifications`);
  const recipes = desktop.locator("#profile-treatment-history");
  await expect(recipes.getByRole("link", { name: entry("HT"), exact: true })).toBeVisible();
  const recordedRecipe = recipes.getByRole("link", { name: "navline_ageing rev 4 · Navigation ageing cycle" });
  await expect(recordedRecipe).toHaveAttribute("href", `/production/workflows/heat-treatment/${ids.recipe}`);
  await recipes.scrollIntoViewIfNeeded();
  await screenshot(desktop, "15-profile-treatment-history.png");
  await recordedRecipe.click();
  await expect(desktop).toHaveURL(new RegExp(`/production/workflows/heat-treatment/${ids.recipe}$`));
  await expect(desktop.getByText("Navigation ageing cycle", { exact: true })).toBeVisible();
  report.checks.push("Profile 360 leads from the recorded treatment batch to the exact approved recipe revision");

  const taskTotals = await owner.client.from("tasks").select("id", { count: "exact", head: true }).eq("company_id", mainCompany).in("status", ["open", "in_progress"]);
  assert.ok(taskTotals.count >= 252);
  await desktop.goto("/tasks");
  await expect(desktop.locator("p").filter({ hasText: /^Open Tasks$/ }).locator("..")).toHaveText(`Open Tasks${taskTotals.count}`);
  await desktop.goto("/tasks/database?search=confirm%20revised%20drawing");
  await expect(desktop.getByRole("link", { name: /confirm revised drawing/ })).toBeVisible();
  const taskExport = desktop.waitForEvent("download");
  await desktop.getByRole("button", { name: "Export this page as CSV" }).click();
  const taskCsv = await taskExport;
  assert.equal(taskCsv.suggestedFilename(), "tasks-page-1.csv");
  assert.match(readFileSync(await taskCsv.path(), "utf8"), /confirm revised drawing/i);
  await desktop.goto("/dealer-orders");
  await expect(desktop.locator("p").filter({ hasText: /^Dealer orders$/ }).locator("..")).toHaveText("Dealer orders252");
  await expect(desktop.locator("p").filter({ hasText: /^Past factory committed ETA$/ }).locator("..")).toHaveText("Past factory committed ETA1");
  await desktop.goto("/dealer-orders/database?status=dealer_order_submitted");
  await expect(desktop.getByText("Page 1 of 26 · 252 records", { exact: true })).toBeVisible();
  await expect(desktop.locator("tbody tr")).toHaveCount(10);
  await screenshot(desktop, "11-dealer-register.png");
  await desktop.getByText("Columns", { exact: true }).click();
  await desktop.getByRole("checkbox", { name: "Customer", exact: true }).uncheck();
  await expect(desktop.getByRole("columnheader", { name: "Customer" })).toHaveCount(0);
  const dealerExport = desktop.waitForEvent("download");
  await desktop.getByRole("button", { name: "Export this page as CSV" }).click();
  const dealerCsv = await dealerExport;
  assert.equal(dealerCsv.suggestedFilename(), "dealer-orders-page-1.csv");
  const [dealerHeader, ...dealerRows] = readFileSync(await dealerCsv.path(), "utf8").split("\r\n");
  assert.doesNotMatch(dealerHeader, /"Customer"/);
  assert.equal(dealerRows.length, 10);
  const outside = await foreign.client.from("dealer_order_register").select("id").eq("company_id", mainCompany).limit(1);
  assert.equal(outside.error, null);
  assert.equal(outside.data.length, 0);
  report.checks.push("Task and dealer totals above 250, older delayed record counted, dealer order de-duplication, exact paging, tenant isolation, and scoped CSV");

  await desktop.goto("/command-center");
  const display = desktop.getByRole("region", { name: "Command center display" });
  await display.getByRole("button", { name: "Dark room display" }).click();
  await expect(display).toHaveAttribute("data-display", "dark");
  await desktop.reload();
  await expect(display.getByRole("button", { name: "Dark room display" })).toHaveAttribute("aria-pressed", "true");
  await screenshot(desktop, "12-control-room.png");
  report.checks.push("Control-room display toggle restores the user's local preference after reload");

  await desktop.goto(`/dispatches/${ids.dispatch}#delivery-history`);
  const readLineage = actor => actor.client.from("dispatch_manifest_lineage_authorized")
    .select("production_job_id, order_item_id").eq("dispatch_id", ids.dispatch);
  const [ownerLineage, salesLineage, foreignLineage] = await Promise.all([owner, sales, foreign].map(readLineage));
  assert.equal(ownerLineage.error, null);
  assert.deepEqual(ownerLineage.data, Array.from({ length: 2 }, () => ({
    production_job_id: ids.job, order_item_id: ids.orderLine,
  })));
  for (const result of [salesLineage, foreignLineage]) {
    assert.equal(result.error, null);
    assert.deepEqual(result.data, []);
  }
  const recordedDelivery = desktop.getByRole("region", { name: "Order delivery details" });
  await expect(recordedDelivery.getByText("Navigation acceptance delivery bay")).toBeVisible();
  await expect(recordedDelivery.getByText(/Recorded with this dispatch/)).toBeVisible();
  const manifest = desktop.locator("#physical-bundle-manifest");
  await expect(manifest.getByText(entry("BUNDLE-A"), { exact: true })).toBeVisible();
  await expect(manifest.getByRole("link", { name: entry("JOB"), exact: true }).first()).toHaveAttribute("href", `/production/${ids.job}`);
  const damage = desktop.getByRole("button", { name: "Record Damage", exact: true });
  await damage.click();
  const review = desktop.getByRole("dialog", { name: "Review damaged status" });
  await expect(review).toHaveCount(0);
  const missingReason = desktop.getByText("Enter the transport event reason before recording damage or return.");
  await expect(missingReason).toBeVisible();
  await desktop.getByLabel("Transport event remarks").fill("Bundle straps damaged during transit");
  await damage.click();
  await expect(review).toBeVisible();
  await expect(review.getByText(/2 bundles weighing/)).toBeVisible();
  await expect(review.getByText("Bundle straps damaged during transit", { exact: false })).toBeVisible();
  await expect(missingReason).toBeHidden({ timeout: 8000 });
  await screenshot(desktop, "13-dispatch-review.png");
  await desktop.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  assert.equal(sql(`select delivery_status from public.dispatches where id=${q("dispatch")}`), "in_transit");
  report.checks.push("Dispatch shows the recorded delivery and manifest with its producing job; damage review requires a reason, shows the bundle consequences and leaves status intact on cancellation");

  const screens = ["/dashboard", "/search", "/orders/database", "/customers/new", "/vendors/new", "/machines/new", "/inventory/new",
    "/quality/workflows", "/dispatches/workflows/weighbridge", "/quality/workflows/instruments"];
  for (const path of screens) {
    await desktop.goto(path);
    await desktop.getByRole("heading", { level: 1 }).first().waitFor();
    await desktop.addScriptTag({ content: axe.source });
    const serious = await desktop.evaluate(async () => (await window.axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } })).violations
      .filter(issue => ["serious", "critical"].includes(issue.impact)).map(issue => ({ id: issue.id, impact: issue.impact,
        nodes: issue.nodes.map(node => ({ target: node.target, details: node.failureSummary })) })));
    report.accessibility.push({ path, serious });
  }
  const failing = report.accessibility.filter(screen => screen.serious.length).map(screen => `${screen.path}: ${screen.serious.map(issue => issue.id).join(", ")}`);
  assert.equal(failing.length, 0, `Accessibility violations on mounted screens: ${failing.join("; ")}`);
  assert.deepEqual(report.renderingIssues, [], "Signed-in workspaces must render without client exceptions, hydration mismatches or duplicate React keys.");
} finally {
  writeFileSync(join(output, "verification.json"), JSON.stringify(report, null, 2));
  if (appLog) writeFileSync(join(output, "app.log"), appLog);
  await browser?.close();
  app?.kill();
  gateway.closeAllConnections();
  gateway.close();
  await Promise.all(identities.map(id => admin.auth.admin.deleteUser(id)));
  if (restStarted) docker(["rm", "-f", rest]);
  if (networkStarted) {
    docker(["network", "disconnect", network, database]);
    docker(["network", "rm", network]);
  }
}
console.log(`Verified ${report.checks.length} workflows and scanned ${report.accessibility.length} mounted screens. Captured ${report.screenshots.length} screenshots.`);
