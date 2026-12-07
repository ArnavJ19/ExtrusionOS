import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createDispatchBrowserFixture } from "../scripts/lib/autopilot-batch4-browser-fixture.mjs";
import { dIds as id, istDay } from "../scripts/lib/autopilot-batch4-fixture.mjs";
import { openLoad, stageDispatchWeight, finishWeight, attachLoadPhoto, recordArrival, truck, hash, tag } from "../scripts/lib/fs-dispatch-fixture.mjs";

const evidence = "docs/evidence/FS_DISPATCH_DELIVERY";

test("mobile loading and confirmation connect to the verified desktop gate release", async () => {
  const fixture = await createDispatchBrowserFixture();
  let browser;
  const faults = [];
  try {
    browser = await chromium.launch({ headless:true });
    mkdirSync(evidence,{recursive:true});
    await fixture.start();
    const phone = await browser.newPage({viewport:{width:390,height:844}});
    const desktop = await browser.newPage({viewport:{width:1280,height:900}});
    for (const page of [phone,desktop]) {
      page.on("pageerror",error=>faults.push(error.message));
      await page.goto(fixture.base);
    }
    const mount = (page,screen,options={}) => page.evaluate(([s,u,o])=>window.mount(s,u,o),[screen,id.dispatchUser,{...options,today:istDay()}]);
    const shot = name => async page => {
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
      await page.screenshot({path:`${evidence}/${name}.png`,fullPage:true,animations:"disabled"});
    };
    const load = await fixture.run(()=>openLoad(fixture.f));
    await mount(phone,"verified-station",{sessionId:load.session.id});
    const input = phone.getByLabel("Bundle tag");
    await input.fill("UNKNOWN-011"); await input.press("Enter");
    await expect(phone.getByRole("alert").filter({hasText:"Unknown bundle tag"})).toBeVisible();
    await input.fill(tag); await input.press("Enter");
    await expect(phone.getByRole("status").filter({hasText:`Loaded ${tag}`})).toBeVisible();
    await shot("01-mobile-load")(phone);
    await phone.getByRole("button",{name:/Complete loading/}).click();
    await expect(phone.getByRole("link",{name:"Verify loading and weighing"})).toBeVisible();
    const dispatch = await fixture.run(async ()=> (await fixture.f.db.query(
      "select id,dispatch_number,delivery_status from dispatches where order_id=$1",[load.order])).rows[0]);
    assert.equal(dispatch.delivery_status,"pending");
    await expect(phone.getByRole("link",{name:"Verify loading and weighing"})).toHaveAttribute("href",`/dispatches/${dispatch.id}/load`);
    await mount(desktop,"gate");
    await expect(desktop.getByText("No loaded vehicle is waiting.")).toBeVisible();
    await shot("02-release-held")(desktop);

    const weighing = await fixture.run(async ()=>{
      const weight = await stageDispatchWeight(fixture.f,dispatch.id,[tag]);
      await finishWeight(fixture.f,weight,dispatch.id);
      await fixture.f.asUser("select public.transition_dispatch_delivery_atomic($1,'dispatched',null,null)",[dispatch.id],id.dispatchUser);
      await recordArrival(fixture.f,dispatch.id);
      await attachLoadPhoto(fixture.f,dispatch.id);
      return (await fixture.f.asUser("select public.fs_document_weighing('dispatch',$1) value",[dispatch.id]))[0].value;
    });
    await phone.getByRole("button",{name:/Complete loading/}).click();
    await expect(phone.getByRole("status").filter({hasText:"Dispatch written from the scanned bundles"})).toBeVisible();
    await mount(phone,"document-weighing",{weighing});
    await expect(phone.getByText("Independent manual weighing approval recorded.")).toBeVisible();
    await shot("03-approved-weighing")(phone);
    await mount(desktop,"gate");
    await expect(desktop.getByText(/120 kg weighed/)).toBeVisible();
    await desktop.getByLabel("Invoice or delivery challan number").fill(dispatch.dispatch_number);
    await desktop.getByLabel(/Number plate for/).fill(truck);
    const reason = desktop.getByLabel("Why it leaves without an e-way bill");
    if (await reason.count()) await reason.fill("Synthetic load with reviewed company exception.");
    await desktop.getByRole("button",{name:"Vehicle out"}).click();
    await expect(desktop.getByRole("status").filter({hasText:/left with dispatch/})).toBeVisible();
    await desktop.getByRole("button",{name:"Gate register",exact:true}).click();
    await expect(desktop.getByRole("link",{name:dispatch.dispatch_number})).toBeVisible();
    await shot("04-vehicle-released")(desktop);

    const token = "demo-confirmation-token";
    await fixture.run(async ()=>{
      await fixture.f.seed("update customers set email='receiving@example.invalid' where id=$1",[id.customer2]);
      await fixture.f.asService("select public.fs_begin_customer_confirmation($1,$2,'delivery',$3,$4)",
        [id.company,id.dispatchUser,dispatch.id,hash(token)]);
    });
    await mount(phone,"customer-confirmation",{token,documentNumber:dispatch.dispatch_number,orderNumber:"SO-DISPATCH-011"});
    await phone.getByRole("button",{name:/Email me a one-time code/}).click();
    await expect(phone.getByRole("status").filter({hasText:/code was sent/})).toBeVisible();
    await phone.getByLabel("Your name").fill("Demo receiving clerk");
    await phone.getByLabel("Six-digit code").fill("314159");
    await phone.getByRole("checkbox").check();
    await phone.getByRole("button",{name:"Confirm delivery"}).click();
    await expect(phone.getByRole("status").filter({hasText:/confirmation was recorded/})).toBeVisible();
    await shot("05-mobile-delivery-confirmed")(phone);
    const delivered = await fixture.run(async ()=>(await fixture.f.db.query("select delivery_status from dispatches where id=$1",[dispatch.id])).rows[0]);
    assert.equal(delivered.delivery_status,"delivered");
    assert.deepEqual(faults,[]);
  } finally {
    await browser?.close();
    await fixture.close();
  }
});
