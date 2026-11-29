import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { createPhase4BrowserFixture } from "../scripts/lib/fs-phase4-browser-fixture.mjs";
import { approveRecipe, ids, istAt, ovenFixture, recipeSettings, setBilletSize } from "../scripts/lib/fs-planning-fixture.mjs";

const evidence = "docs/evidence/FS_PLANNING_TOOLING";
let fixture, browser;
const contexts = [];
test.before(async () => {
  fixture = await createPhase4BrowserFixture({ planning: true });
  browser = await chromium.launch({ headless: true });
  mkdirSync(evidence, { recursive: true });
});
test.after(async () => { await browser?.close(); await fixture?.close(); });
test.beforeEach(async () => { await fixture.start(); });
test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  await fixture.rollback();
});

const setup = work => fixture.run(() => work(fixture.f));
async function open(screen, width, actor, title, extra = {}) {
  const context = await browser.newContext({ viewport: { width, height: 870 }, timezoneId: "Asia/Kolkata" });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error" && !msg.text().includes("favicon")) errors.push(msg.text()); });
  await page.goto(fixture.base, { waitUntil: "domcontentloaded", timeout: 45000 });
  const options = { title, ...extra };
  await page.evaluate(([s, a, o]) => window.mount(s,a,o), [screen, actor, options]);
  return {
    page,
    async capture(name) {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no page-width overflow");
      await page.screenshot({ path: `${evidence}/${name}-${width}.png`, fullPage: true, animations: "disabled" });
    }
  };
}

const pressOption = (id, label) => ({ id, label });
const profiles = [{ id: ids.profile2, label: "OM-2045 · Sliding track" }];

for (const width of [1280,390]) {
  test(`FS-26 finds, saves and moves a timed press slot at ${width}px`, async () => {
    const data = await setup(async f => {
      const east = await f.press({ name: "Press 1800T East" }), west = await f.press({ name: "Press 2200T West" });
      await setBilletSize(f);
      await f.billetStock({ kg: 2400 });
      for (const press of [east,west]) { await f.shifts(press,1000); await approveRecipe(f,press); }
      const job = await f.job({ machine: east, kg: 480, status: "ready", due: 4 });
      const schedule = async () => ({
        presses: (await f.db.query("select * from machines where id=any($1) order by machine_name", [[east,west]])).rows,
        jobs: (await f.db.query(`select j.*,jsonb_build_object('order_number',o.order_number) as "order",
          jsonb_build_object('profile_code',p.profile_code) profile,jsonb_build_object('die_number',d.die_number) die
          from production_jobs j join orders o on o.id=j.order_id join aluminium_profiles p on p.id=j.profile_id join dies d on d.id=j.die_id where j.id=$1`, [job.job])).rows,
        slots: (await f.db.query("select * from production_plan_slots where production_job_id=$1", [job.job])).rows,
        activeSlotJobIds: []
      });
      return { east,west,job,schedule };
    });
    const initial = await open("schedule",width,ids.productionManager,"Production schedule",{ schedule: await setup(data.schedule) });
    await initial.page.getByLabel("Start", { exact: true }).fill(istAt(1,"08:00").slice(0,10) + "T08:00");
    await initial.page.getByRole("button",{name:"Find feasible slot"}).click();
    await expect(initial.page.getByRole("status")).toContainText("116 minutes");
    await initial.page.getByRole("button",{name:"Schedule Job"}).click();
    await expect(initial.page.getByRole("status")).toContainText("Production job scheduled");
    const saved = await open("schedule",width,ids.productionManager,"Production schedule",{ schedule: await setup(data.schedule) });
    if (width === 1280) {
      await saved.page.locator('[draggable="true"]').dragTo(saved.page.getByLabel("Press 2200T West",{ exact:true }));
    } else {
      await saved.page.getByRole("button",{name:"Move slot"}).click();
      await saved.page.getByLabel("Extrusion press").selectOption(data.west);
    }
    await expect(saved.page.getByRole("heading",{name:"Move Press Slot"})).toBeVisible();
    await saved.page.getByRole("button",{name:"Save slot move"}).click();
    await expect(saved.page.getByRole("status")).toContainText("Press slot moved");
    const current = await setup(data.schedule);
    assert.equal(current.slots[0].machine_id,data.west);
    const evidenceView = await open("schedule",width,ids.productionManager,"Production schedule",{ schedule: current });
    await expect(evidenceView.page.getByLabel("Press 2200T West",{exact:true}).getByText("116 min reserved")).toBeVisible();
    await evidenceView.capture("press-schedule");

    const order = await open("order-promise",width,ids.sales,"Order delivery promise",
      { lines: [{ id: data.job.line, label: "OM-2045 · Sliding track", profileId: ids.profile2, kg: 480 }] });
    await order.page.getByRole("button",{name:"Calculate"}).click();
    await expect(order.page.getByText(/^Earliest dispatch /)).toBeVisible();
    await order.capture("order-promise");
  });

  test(`FS-53 approved recipe and run advice render at ${width}px`, async () => {
    const press = await setup(async f => {
      const p = await f.press({ name: "Press 1800T East" });
      const revision = await approveRecipe(f,p);
      for (const [index, actual] of [480,500,520].entries()) {
        const j = await f.job({ machine:p, kg:actual, status:"completed", plannedIn:index-4 });
        await f.seed("update production_jobs set completed_at=now()-interval '1 day',actual_quantity_kg=$2,input_billet_weight=600 where id=$1", [j.job,actual]);
        await f.seed(`insert into press_recipe_runs(job_id,company_id,profile_id,machine_id,revision_id,started_at,actuals,recorded_at,recorded_by)
          values($1,$2,$3,$4,$5,now()-interval '26 hours',$6,clock_timestamp(),$7)`,
        [j.job,ids.company,ids.profile2,p,revision.id,{ ...recipeSettings, ram_speed_mm_s:5.4 },ids.production]);
      }
      return p;
    });
    const view = await open("recipes",width,ids.productionManager,"Process recipes",{ manage:true, lists:{ profiles, presses:[pressOption(press,"Press 1800T East")] } });
    await view.page.getByLabel("Profile",{exact:true}).selectOption(ids.profile2);
    await view.page.getByLabel("Press",{exact:true}).selectOption(press);
    await expect(view.page.getByRole("heading",{name:"Approved press standard"})).toBeVisible();
    await expect(view.page.getByText(/^Revision suggested from/)).toBeVisible();
    await view.page.getByRole("button",{name:"Copy measured settings"}).click();
    await expect(view.page.getByLabel("Standard recovery (%)")).toHaveValue("86.67");
    await view.capture("process-recipe");
  });

  test(`FS-55 press pushes raise a tooling task visible in the register at ${width}px`, async () => {
    const { press, job } = await setup(async f => {
      const press = await f.press({ name:"Press 1800T East" });
      const job = await f.job({ machine:press, kg:350, status:"ready" });
      return {press,job};
    });
    const opts = { manage:true, lists:{ presses:[pressOption(press,"Press 1800T East")] } };
    const view = await open("tooling",width,ids.productionManager,"Press tooling",opts);
    await view.page.getByText("Record a tool installation",{exact:true}).click();
    await view.page.getByLabel("Press",{exact:true}).selectOption(press);
    await view.page.getByLabel("Tool type").selectOption("liner");
    await view.page.getByLabel("Tool code").fill("LINER-E02");
    await view.page.getByLabel("Inspect after pushes").fill("2");
    await view.page.getByLabel("Replace after pushes").fill("12");
    await view.page.getByLabel("Installation note").fill("Liner fitted after the morning shutdown");
    await view.page.getByRole("button",{name:"Record installation"}).click();
    await expect(view.page.getByText("Tool installation recorded.")).toBeVisible();
    await setup(async f => {
      for (let index=1; index<=2; index++) await f.raw(`insert into production_push_events(id,company_id,production_job_id,machine_id,die_id,kind,source,seq,operator_id,event_at)
        values($1,$2,$3,$4,$5,'push','tap',$6,$7,clock_timestamp())`,[f.next(),ids.company,job.job,press,ids.die,index,ids.production]);
    });
    const due = await open("tooling",width,ids.productionManager,"Press tooling",opts);
    await expect(due.page.getByText("Inspection due")).toBeVisible();
    await expect(due.page.getByRole("link",{name:"Open service task"})).toHaveAttribute("href",/^\/tasks\//);
    await due.page.getByText("Service history",{exact:true}).click();
    await due.capture("press-tooling");
  });

  test(`FS-56 scans the scheduled die, warns past its dwell and records unload at ${width}px`, async () => {
    const q = await setup(async f => {
      const q = await ovenFixture(f);
      await f.ap("fs_die_oven","limit",{ standard_id:q.standard,max_oven_minutes:35,reason:"Synthetic approved 35 minute dwell" },ids.productionManager);
      return q;
    });
    const params = { manage:true, dieId:ids.die };
    const load = await open("oven",width,ids.production,"Die oven",params);
    await expect(load.page.getByText(/^Load by /)).toContainText("9:40");
    await load.page.getByLabel("Scanned die code").fill(`EO2:die:${ids.die}:rack`);
    await load.page.getByLabel("Oven code").fill(q.kiln);
    await load.page.getByRole("button",{name:"Scan into oven"}).click();
    await expect(load.page.getByText("Die loaded. Dwell timing started.")).toBeVisible();
    await setup(f => f.seed("update die_preparations set preheat_started_at=clock_timestamp()-interval '45 minutes 10 seconds' where id=$1",[q.preparation]));
    await load.page.getByRole("button",{name:"Refresh loading list"}).click();
    const warning = load.page.getByText(/\d+ min in oven.*Maximum dwell exceeded/);
    await expect(warning).toBeVisible();
    assert.ok(Number((await warning.innerText()).match(/(\d+) min in oven/)?.[1]) >= 45);
    await load.capture("oven-loading");
    await load.page.getByLabel("Scanned die code").fill(q.die);
    await load.page.getByLabel("Measured die temperature (°C)").fill("443");
    await load.page.getByRole("button",{name:"Scan out of oven"}).click();
    const unload = load.page.getByText(/Die unloaded after \d+(?:\.\d+)? min\. Maximum oven dwell exceeded\./);
    await expect(unload).toBeVisible();
    const elapsed = Number((await unload.innerText()).match(/after (\d+(?:\.\d+)?) min/)?.[1]);
    assert.ok(elapsed >= 45);
    const history = await open("oven",width,ids.production,"Die oven",params);
    const entry = history.page.getByText(/\d+(?:\.\d+)? min \/ 35 min limit/);
    await expect(entry).toContainText(/443 °C.*Maximum dwell exceeded/);
    const saved = Number((await entry.innerText()).match(/^(\d+(?:\.\d+)?) min/)?.[1]);
    assert.ok(Math.abs(saved - elapsed) < 0.11, `Recorded ${saved} minutes after reporting ${elapsed} minutes`);
    await history.capture("die-oven-history");
  });

  test(`FS-27 creates a purchasing handoff from approved material demand at ${width}px`, async () => {
    await setup(async f => { await setBilletSize(f); await f.job({ kg:600, plannedIn:3 }); });
    const view = await open("mrp",width,ids.owner,"Weekly material plan",{ approve:true });
    await view.page.getByRole("button",{name:"Approve this week's plan"}).click();
    await expect(view.page.getByText("Material plan approved. Create a handoff from an approved line.")).toBeVisible();
    await view.page.getByRole("button",{name:"Raise purchase requisition"}).first().click();
    await expect(view.page.getByText("Purchase requisition created.")).toBeVisible();
    await expect(view.page.getByRole("link",{name:"Open purchase task"}).first()).toBeVisible();
    await expect(view.page.getByRole("heading",{name:"Approved plans"})).toBeVisible();
    await expect(view.page.getByText(/0\/1 actioned/)).toBeVisible();
    await view.page.getByRole("button",{name:/What drives it/}).first().click();
    await view.capture("material-plan");
  });

  test(`FS-54 records the trial on the die and links its sample at ${width}px`, async () => {
    const dev = await setup(async f => {
      const press = await f.press({ name:"Development press" });
      const die = await f.die({ number:"D-SLIDING-TRIAL-02" });
      const dev = await f.ap("fs_development","create",{ title:"Three-track sliding sash",customer_id:ids.customer2,drawing_reference:"DRG-SL-2045 C" },ids.sales);
      const move = stage => f.ap("fs_development","move",{ id:dev.id,to_stage:stage,note:"Reviewed for next stage" },ids.productionManager);
      await move("feasibility");
      await f.ap("fs_development","update",{ id:dev.id, feasibility:{ verdict:"feasible",press_id:press, ccd_mm:145,weight_kg_per_m:1.12,min_wall_mm:1.4,tongue_ratio:2.1 } },ids.productionManager);
      await move("die_quotation");
      await f.ap("fs_development","update",{ id:dev.id,die_cost:120000,die_cost_payer:"company",expected_die_date:new Date().toISOString().slice(0,10) },ids.sales);
      await move("die_ordered");
      await f.ap("fs_development","update",{ id:dev.id,die_id:die,profile_id:ids.profile2 },ids.productionManager);
      await f.ap("fs_development","record_receipt",{ id:dev.id,result:"accepted",note:"Identification and bore match the drawing" },ids.quality);
      await move("die_received");
      await move("trial");
      return { ...dev,press,die };
    });
    const view = await open("development-detail",width,ids.quality,"Profile and die development",
      { id:dev.id, technical:true, lists:{customers:[],users:[],dies:[{id:dev.die,label:"D-SLIDING-TRIAL-02"}],profiles,vendors:[],presses:[pressOption(dev.press,"Development press")]} });
    await view.page.getByRole("combobox",{name:/Trial result/}).selectOption("pass");
    await view.page.getByRole("combobox",{name:/Dimensional result/}).selectOption("within_tolerance");
    await view.page.getByLabel("Measured dimensions").fill("Wall 1.41 mm. Circumscribing circle 144.9 mm.");
    await view.page.getByRole("button",{name:"Record die trial"}).click();
    await expect(view.page.getByText("Trial recorded on the die and the development.")).toBeVisible();
    await view.page.getByLabel("Customer sample reference").fill("SAMPLE-SL-2045-02");
    await view.page.getByRole("button",{name:"Link passed trial to sample"}).click();
    await expect(view.page.getByText("Passed · Customer sample")).toBeVisible();
    await view.capture("development-trial");
  });

  test(`FS-68 displays confirmed split delivery against the first promise at ${width}px`, async () => {
    await setup(async f => {
      const o = await f.order({ kg:570 });
      await f.promise(o.order,-6);
      await f.promise(o.order,-2);
      await f.dispatchLine({ order:o.order,line:o.line,kg:300,daysAgo:9,deliveredDaysAgo:7 });
      await f.dispatchLine({ order:o.order,line:o.line,kg:270,daysAgo:8,deliveredDaysAgo:3 });
    });
    const view = await open("otif",width,ids.salesManager,"Delivery performance");
    await expect(view.page.getByText("Delivered late",{exact:true})).toBeVisible();
    await expect(view.page.getByText(/570 kg of 570 kg delivered/)).toBeVisible();
    await view.page.getByRole("button",{name:"History"}).first().click();
    await expect(view.page.getByText(/order date/).first()).toBeVisible();
    await view.capture("delivery-otif");
  });
}
