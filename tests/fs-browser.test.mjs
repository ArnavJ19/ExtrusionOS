import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';
import { createFsBrowserFixture } from '../scripts/lib/fs-browser-fixture.mjs';
import { cIds as i, nid } from '../scripts/lib/autopilot-batch3-fixture.mjs';

let fixture,browser;
test.before(async()=>{fixture=await createFsBrowserFixture();browser=await chromium.launch({headless:true});mkdirSync('docs/evidence/FS_BATCH_1',{recursive:true});});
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
  test(`FS-112 specification draft and independent approval at ${width}px`,async()=>{
    const f=await open(width,'draft',i.quality);
    await f.page.getByLabel('Alloy designation').fill('6063');await f.page.getByLabel('Standard, edition').fill('SYNTHETIC browser fixture standard, never for manufacturing');
    await f.page.getByLabel('Element 1',{exact:true}).fill('Si');await f.page.getByLabel('Minimum %',{exact:true}).fill('0');await f.page.getByLabel('Maximum %',{exact:true}).fill('1');
    await f.page.getByRole('button',{name:'Save for independent approval'}).click();
    await expect.poll(()=>f.page.evaluate(()=>window.navigations.length)).toBe(1);
    const row=await fixture.f.one('select id,status,created_by from alloy_specifications where company_id=$1',[i.company]);assert.equal(row.status,'draft');assert.equal(row.created_by,i.quality);
    await f.page.screenshot({path:`docs/evidence/FS_BATCH_1/specification-draft-${width}.png`,fullPage:true});await f.close();
    const own=await open(width,'approve',i.quality,{id:row.id});await own.page.getByRole('checkbox').check();await own.page.getByRole('button',{name:'Approve specification revision'}).click();
    await expect(own.page.getByRole('alert')).toContainText('different quality approver');await own.close();
    const owner=await open(width,'approve',i.owner,{id:row.id});await owner.page.getByRole('checkbox').check();await owner.page.getByRole('button',{name:'Approve specification revision'}).click();
    await expect.poll(()=>owner.page.evaluate(()=>window.refreshes)).toBe(1);assert.equal((await fixture.f.one('select approved_by from alloy_specifications where id=$1',[row.id])).approved_by,i.owner);await owner.close();
  });
  test(`FS-112 actual chemistry capture derives failure, records once and supports another sample at ${width}px`,async()=>{
    const spec=(await fixture.f.asUser('select public.create_alloy_specification($1,$2,$3) id',['6063','SYNTHETIC browser standard; not for manufacturing',{Si:{min:0,max:1}}],i.quality))[0].id;
    await fixture.f.asUser('select public.approve_alloy_specification($1)',[spec],i.owner);
    const batch=nid(99400);
    await fixture.f.seed("insert into foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,production_date,status,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,billet_weight_density_kg,scrap_aluminium_kg,external_aluminium_kg) values($1,$2,'FS-BROWSER-HEAT','FS-BROWSER',1,current_date,'cast','6063','T5',1000,178,1,65.670,0,66.670)",[batch,i.company]);
    const f=await open(width,'chemistry',i.quality,{batch});await f.page.getByLabel('Si %').fill('2');await f.page.getByRole('button',{name:'Record measured chemistry',exact:true}).click();
    await expect(f.page.getByText('Chemistry recorded.',{exact:false})).toBeVisible();
    assert.equal((await fixture.f.one('select result from foundry_chemistry_tests where foundry_batch_id=$1',[batch])).result,'fail');
    assert.equal(Number((await fixture.f.one('select count(*) n from foundry_chemistry_tests where foundry_batch_id=$1',[batch])).n),1);
    await expect(f.page.getByRole('button',{name:'Record measured chemistry',exact:true})).toBeDisabled();
    await f.page.screenshot({path:`docs/evidence/FS_BATCH_1/chemistry-${width}.png`,fullPage:true});
    await f.page.getByRole('button',{name:'Record another sample'}).click();await expect(f.page.getByLabel('Sample stage')).toHaveValue('retest');await expect(f.page.getByRole('button',{name:'Record measured chemistry',exact:true})).toBeEnabled();await f.close();
  });
  test(`FS-06 owner reviews and audits deactivation at ${width}px`,async()=>{
    const f=await open(width,'access',i.owner);
    const row=f.page.getByRole('row').filter({hasText:'Fixture sales'});await row.getByRole('button',{name:'Manage access'}).click();
    await expect(f.page.getByRole('dialog')).toBeVisible();await expect(f.page.getByRole('button',{name:'Apply reviewed access change'})).toBeDisabled();
    await f.page.getByLabel('Reason, at least').fill('Reviewed employee departure with owner');await f.page.screenshot({path:`docs/evidence/FS_BATCH_1/access-review-${width}.png`,fullPage:true});
    await f.page.getByRole('button',{name:'Apply reviewed access change'}).click();await expect(f.page.getByRole('dialog')).toHaveCount(0);
    assert.equal((await fixture.f.one('select is_active from app_users where id=$1',[i.sales])).is_active,false);
    assert.equal(Number((await fixture.f.one("select count(*) n from audit_logs where action='staff_access_deactivate' and entity_id=$1",[i.sales])).n),1);await f.close();
  });
}
