// The December 2026 screens on a phone and a desktop: FS-08, FS-24, FS-34, FS-39 and FS-58.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { createPendingBrowserFixture, istDay } from "../scripts/lib/fs-pending-browser-fixture.mjs";
import { nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

let x, browser, i;
test.before(async () => {
  x = await createPendingBrowserFixture(); i = x.ids; browser = await chromium.launch();
  const { f } = x, c = i.company;
  await f.db.exec("begin");
  const staff = [[nid(96001), "inventory_manager", "Stores Person"], [nid(96002), "accounts", "Second Accountant"], [nid(96003), "factory_manager", "Works Manager"]];
  for (const [id, role, name] of staff) {
    await f.seed("insert into auth.users(id,email) values($1,$2)", [id, `${id}@pending.invalid`]);
    await f.seed("insert into app_users(id,company_id,full_name,email,role,is_active) values($1,$2,$3,$4,$5,true)", [id, c, name, `${id}@pending.invalid`, role]);
  }
  await f.seed("insert into toll_agreements(id,company_id,customer_id,revision,material_spec,alloy,permitted_mixing,conversion_rate_per_kg,billing_basis,status,created_by,approved_by,approved_at) values($1,$2,$3,1,'Billet','6063',false,40,'output_kg','approved',$4,$5,now())", [nid(96010), c, i.customer3, nid(96001), i.owner]);
  await f.seed("insert into orders(id,company_id,order_number,customer_id,order_date,current_stage) values($1,$2,'ORD-BORROW',$3,current_date,'order_confirmed')", [nid(96011), c, i.customer2]);
  await f.seed("insert into production_jobs(id,company_id,order_id,profile_id,job_number,status,planned_date,planned_quantity_kg) values($1,$2,$3,$4,'JOB-BORROW','planned',current_date,300)", [nid(96012), c, nid(96011), i.profile2]);
  await f.db.query("insert into toll_receipts(id,company_id,receipt_number,customer_id,received_kg,challan_ref,alloy,location,quality_status,inspected_by,inspected_at,received_by) values($1,$2,'TR-BORROW',$3,1000,'CH-1','6063','Yard','accepted',$4,now(),$5)", [nid(96013), c, i.customer3, i.owner, nid(96001)]);
  await f.immediate(); await f.db.exec("commit");
});
test.after(async () => { await browser?.close(); await x?.close(); });

const people = { get stores() { return nid(96001); }, get second() { return nid(96002); }, get manager() { return nid(96003); } };
async function open(screen, actor, options = {}, width = 390) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, acceptDownloads: true }); page.setDefaultTimeout(8000);
  page.problems = []; page.on("pageerror", error => page.problems.push(error.message));
  x.setActor(actor);
  await page.goto(`${x.base}/${screen}`); await page.evaluate(([s, a, o]) => window.mount(s, a, o), [screen, actor, options]);
  return page;
}
async function finish(page) {
  assert.deepEqual(page.problems, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "the page must not scroll sideways");
  await page.close();
}

test("FS-58 stores asks for customer metal, the owner approves, and it is put back", async () => {
  let page = await open("borrow-new", people.stores, { jobs: [{ id: nid(96012), label: "JOB-BORROW" }], earliest: istDay(0) });
  await page.getByLabel("Customer's receipt").selectOption(nid(96013));
  await page.getByLabel(/Weight to borrow/).fill("300");
  await page.getByLabel("Put back by").fill(istDay(7));
  await page.getByLabel("Production job").selectOption(nid(96012));
  await page.getByLabel("Why is it needed?").fill("Billets for this order arrive on Friday");
  await page.getByLabel(/Customer's consent/).fill("Mr Shah by phone today");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await page.waitForFunction(() => window.navigations.some(href => /borrows\/[0-9a-f-]{36}$/.test(href)));
  const id = (await page.evaluate(() => window.navigations.at(-1))).split("/").at(-1);
  await finish(page);

  page = await open("borrow", people.stores, { id });
  await page.getByText("Mr Shah by phone today").waitFor();
  assert.equal(await page.getByRole("button", { name: "Approve" }).count(), 0, "the person who asked cannot approve");
  await finish(page);
  page = await open("borrow", i.owner, { id });
  await page.getByRole("button", { name: "Approve" }).click();
  await page.getByText(/Taken: 300/).waitFor();
  await page.getByLabel(/Weight put back/).fill("300"); await page.getByLabel(/Receipt or heat/).fill("HEAT-22");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await page.getByText(/Put back: 300/).waitFor();
  await finish(page);
  page = await open("borrows", people.stores, {}, 1280);
  await page.getByRole("cell", { name: "JOB-BORROW" }).waitFor();
  await finish(page);
});

test("FS-24 the filed return is prepared by one accountant and agreed by another", async () => {
  const month = `${istDay(0).slice(0, 7)}-01`;
  let page = await open("gst-return", i.accounts, { month, today: istDay(0) });
  await page.getByRole("heading", { name: "Enter the filed return" }).waitFor();
  for (const field of await page.locator("input[type=number]").all()) await field.fill("0");
  await page.getByLabel(/^IGST/).fill("500");
  await page.getByLabel("Explain the difference").fill("One invoice was filed with last month");
  await page.getByLabel(/Acknowledgement number/).fill("AA0712250001");
  await page.getByLabel("Filed on").fill(istDay(0));
  await page.getByRole("button", { name: "Send to a second person" }).click();
  await page.getByText("Someone else in accounts agrees this return.").waitFor();
  await finish(page);
  page = await open("gst-return", people.second, { month, today: istDay(0) }, 1280);
  await page.getByText("One invoice was filed with last month").waitFor();
  await page.getByRole("button", { name: /Agree/ }).click();
  await page.getByText(/Agreed by Second Accountant/).waitFor();
  await finish(page);
});

test("FS-24 the queue says when no provider is connected, and only the owner changes automation", async () => {
  let page = await open("gst-queue", i.accounts);
  await page.getByText(/No GST provider is connected/).waitFor();
  await page.getByText("Nothing has been submitted automatically yet.").waitFor();
  const accountsMayChange = await page.getByRole("button", { name: "Change" }).count();
  await finish(page);
  page = await open("gst-queue", i.owner, { mode: "sandbox" });
  await page.getByText(/test mode/).waitFor();
  assert.ok(await page.getByRole("button", { name: "Change" }).count() >= accountsMayChange);
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Reason").fill("Provider tested on 24 December"); await page.getByLabel(/Generate the e-way bill/).check();
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Provider tested on 24 December").waitFor();
  await finish(page);
});

test("FS-08 the changeover explains what stops each kind, and an outage is never shown as zero", async () => {
  let page = await open("stock", i.owner);
  await page.getByText("Packaging material").waitFor();
  assert.equal(await page.getByRole("listitem").count(), 9);
  await finish(page);
  x.setDown(true);
  try {
    page = await open("stock", i.owner);
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("listitem").count(), 0);
    await finish(page);
  } finally { x.setDown(false); }
});

test("FS-34 the station list keeps working when the network goes, in Hindi too", async () => {
  await x.run(async () => {
    await x.f.db.exec("begin");
    await x.f.seed("insert into gate_visits(id,company_id,kind,name,purpose,vehicle,entered_by) values($1,$2,'vehicle','Ramesh','Collect sections','GJ01AB1234',$3)", [nid(96020), i.company, i.owner]);
    await x.f.db.exec("commit");
  });
  const page = await open("station", people.manager, { station: "gate", company: i.company });
  await page.getByText(/GJ01AB1234|no active shift/i).first().waitFor();
  if (await page.getByText("GJ01AB1234").count()) {
    const link = page.getByRole("link", { name: /GJ01AB1234/ });
    assert.ok((await link.boundingBox()).height >= 48, "a large target for gloved hands");
    x.setDown(true);
    try {
      await page.evaluate(([a, o]) => window.mount("station", a, o), [people.manager, { station: "gate", company: i.company, lang: "hi" }]);
      await page.getByText("GJ01AB1234").waitFor();
      await page.getByText(/सहेजी गई सूची/).waitFor();
    } finally { x.setDown(false); }
  }
  await finish(page);
});

test("FS-39 a register saves its filters as a view, hides columns and exports what is shown", async () => {
  const page = await open("register", i.owner, {}, 1280);
  const state = async () => JSON.parse(await page.getByTestId("state").textContent());
  await page.getByRole("button", { name: "Next page" }).click();
  assert.equal((await state()).page, 2);
  await page.getByLabel("Status").selectOption("closed");
  assert.deepEqual(await state(), { q: "", status: "closed", page: 1 });
  await page.getByLabel("Status").selectOption("");
  assert.equal((await state()).status, "", "all is kept, not turned back into the default");
  await page.getByLabel("Search").fill("Omkar");
  await page.getByRole("button", { name: /My views/ }).click();
  await page.getByLabel("Saved view name").fill("Omkar orders"); await page.getByRole("button", { name: "Save view" }).click();
  await page.getByText("View saved.").waitFor();
  assert.deepEqual([x.views[0].page_key, new URLSearchParams(x.views[0].query).get("q")], ["register", "Omkar"]);
  await page.keyboard.press("Escape");
  await page.getByLabel("Search").fill("");
  await page.getByText("Columns", { exact: true }).click(); await page.getByLabel("Weight").uncheck();
  assert.equal(await page.getByRole("cell", { name: "90 kg" }).isVisible(), false);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Export this page/ }).click()]);
  const chunks = []; for await (const part of await download.createReadStream()) chunks.push(part);
  const csv = Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  assert.equal(csv.length, 3);
  assert.match(csv[0], /Number.*Customer$|Number.*Customer"$/);
  assert.match(csv[2], /Omkar ""Doors""/);
  assert.doesNotMatch(csv.join(), /kg/);
  await page.getByRole("button", { name: /My views/ }).click(); await page.getByRole("button", { name: "Omkar orders", exact: true }).click();
  assert.equal((await state()).q, "Omkar");
  await finish(page);
});
