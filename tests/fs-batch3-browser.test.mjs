import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium,expect } from '@playwright/test';
import { createFsBrowserFixture } from '../scripts/lib/fs-browser-fixture.mjs';
import { cIds as i } from '../scripts/lib/autopilot-batch3-fixture.mjs';

let fixture,browser;
test.before(async()=>{fixture=await createFsBrowserFixture();browser=await chromium.launch({headless:true});mkdirSync('docs/evidence/FS_BATCH_3',{recursive:true});});
test.after(async()=>{await browser?.close();await fixture?.close();});
test.beforeEach(async()=>fixture.start());test.afterEach(async()=>fixture.rollback());
async function open(width,screen,actor,options={}){
  const context=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Kolkata'}),page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture.base);
  await page.evaluate(([screen,actor,options])=>window.mount(screen,actor,options),[screen,actor,options]);
  await expect(page.getByRole('heading',{name:'FS acceptance: '+screen})).toBeVisible();
  return {page,close:async()=>{assert.deepEqual(errors,[]);await context.close();}};
}
for(const width of [375,1280]){
  test(`FS-89 actual nitriding form validates, posts an audited record and fits ${width}px`,async()=>{
    const ui=await open(width,'nitriding',i.productionManager,{id:i.die});
    await ui.page.getByRole('button',{name:'Log Nitriding Cycle'}).click();
    await ui.page.getByLabel('Cycle number').fill('0');
    await ui.page.getByRole('button',{name:'Save Nitriding Record'}).click();
    await expect(ui.page.locator('#message')).not.toBeEmpty();
    assert.equal(Number((await fixture.f.one('select count(*) n from die_nitriding_history')).n),0);
    await ui.page.getByLabel('Cycle number').fill('1');
    await ui.page.getByLabel('Status',{exact:true}).selectOption('scheduled');
    await ui.page.getByLabel('Case depth (mm)').fill('0');
    await ui.page.getByLabel('Notes',{exact:true}).fill('Synthetic browser acceptance only; no factory recipe');
    await ui.page.screenshot({path:`docs/evidence/FS_BATCH_3/nitriding-${width}.png`,fullPage:true});
    assert.equal(await ui.page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
    await ui.page.getByRole('button',{name:'Save Nitriding Record'}).click();
    await expect(ui.page.locator('#message')).toHaveText('Nitriding record saved');
    assert.equal(Number((await fixture.f.one('select count(*) n from die_nitriding_history')).n),1);
    const row=await fixture.f.one('select created_by,company_id,case_depth_mm,nitriding_temperature_c from die_nitriding_history');
    assert.equal(row.created_by,i.productionManager);assert.equal(row.company_id,i.company);assert.equal(Number(row.case_depth_mm),0);assert.equal(row.nitriding_temperature_c,null);
    await ui.close();
  });
  test(`FS-116 reference validation records its evidence and reports remaining mapping at ${width}px`,async()=>{
    const ui=await open(width,'references',i.owner);
    await ui.page.getByLabel('Reconciliation evidence').fill('Owner reviewed all synthetic reconciliation source records');
    await ui.page.getByRole('button',{name:'Validate clean references'}).click();
    await expect(ui.page.getByRole('status').filter({hasText:'constraints validated'})).toContainText('Maintenance mapping still requires');
    assert.equal(Number((await fixture.f.one("select count(*) n from audit_logs where action='structural_references_validated'")).n),1);
    await ui.page.screenshot({path:`docs/evidence/FS_BATCH_3/reference-validation-${width}.png`,fullPage:true});
    assert.equal(await ui.page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
    await ui.close();
  });
}
test('FS-89 unauthorized employee cannot open the nitriding editor',async()=>{
  const ui=await open(375,'nitriding',i.sales,{id:i.die});
  await expect(ui.page.getByRole('button',{name:'Log Nitriding Cycle'})).toHaveCount(0);
  await ui.close();
});
