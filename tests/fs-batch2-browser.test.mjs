import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium,expect } from '@playwright/test';
import { createFsBrowserFixture } from '../scripts/lib/fs-browser-fixture.mjs';
import { cIds as i,nid } from '../scripts/lib/autopilot-batch3-fixture.mjs';

let fixture,browser;
test.before(async()=>{fixture=await createFsBrowserFixture();browser=await chromium.launch({headless:true});mkdirSync('docs/evidence/FS_BATCH_2',{recursive:true});});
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
  test(`FS-06 signed roster review and stale-hash refusal at ${width}px`,async()=>{
    const review=(await fixture.f.asUser('select public.get_staff_access_review() result',[],i.owner))[0].result;
    const ui=await open(width,'review',i.owner,{hash:review.hash});
    await expect(ui.page.getByRole('button',{name:'Sign quarterly access review'})).toBeDisabled();
    await ui.page.getByRole('checkbox').check();await ui.page.getByLabel('Review note').fill('Owner checked every synthetic access record and invitation');
    await ui.page.getByRole('button',{name:'Sign quarterly access review'}).click();await expect.poll(()=>ui.page.evaluate(()=>window.refreshes)).toBe(1);
    assert.equal(Number((await fixture.f.one('select count(*) n from staff_access_reviews')).n),1);
    await ui.page.screenshot({path:`docs/evidence/FS_BATCH_2/access-signature-${width}.png`,fullPage:true});await ui.close();
    await fixture.f.asUser("select public.manage_staff_access($1,'deactivate',null,'Owner verified employee departure')",[i.sales],i.owner);
    const stale=await open(width,'review',i.owner,{hash:review.hash});await stale.page.getByRole('checkbox').check();await stale.page.getByLabel('Review note').fill('Owner checked every synthetic access record and invitation');
    await stale.page.getByRole('button',{name:'Sign quarterly access review'}).click();await expect(stale.page.getByRole('alert')).toContainText('Access changed');await stale.close();
  });
  test(`FS-06 invitation consequence review and actual revocation at ${width}px`,async()=>{
    await fixture.f.asUser('select public.ensure_staff_default_roles()',[],i.owner);
    const role=await fixture.f.one("select id from roles where company_id=$1 and role_key='sales'",[i.company]);const invite=nid(99601);
    await fixture.f.seed("insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at) values($1,$2,$3,'Synthetic invite','synthetic@fs.invalid',$4,$5,now()+interval '1 day')",[invite,i.company,role.id,'e'.repeat(64),i.owner]);
    const ui=await open(width,'invitation',i.owner,{id:invite});await ui.page.getByRole('button',{name:'Revoke',exact:true}).click();
    await expect(ui.page.getByRole('dialog')).toBeVisible();await ui.page.getByLabel('Reason',{exact:true}).fill('Owner checked that this invitation is no longer needed');
    await ui.page.screenshot({path:`docs/evidence/FS_BATCH_2/invitation-revoke-${width}.png`,fullPage:true});
    await ui.page.getByRole('button',{name:'Revoke invitation',exact:true}).click();await expect(ui.page.getByRole('dialog')).toHaveCount(0);
    assert.equal((await fixture.f.one('select status from invitations where id=$1',[invite])).status,'revoked');await ui.close();
  });
  test(`FS-115 independent manual weighing approval at ${width}px`,async()=>{
    const session=nid(99610),dispatch=nid(99611),gross=nid(99612),tare=nid(99613);
    await fixture.f.seed("insert into dispatches(id,company_id,dispatch_number,dispatch_date,order_id) values($1,$2,'FS2-BROWSER-DISPATCH',current_date,$3)",[dispatch,i.company,i.order]);
    await fixture.f.seed("insert into weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,dispatch_id,instrument_ref,calibration_valid_until,tolerance_kg,status,gross_reading_id,tare_reading_id,net_kg,expected_kg,difference_kg,opened_by) values($1,$2,'FS2-BROWSER-WB','MH01AB1234','dispatch',$3,'SYNTHETIC SCALE',current_date+30,0,'paired',$4,$5,100,100,0,$6)",[session,i.company,dispatch,gross,tare,i.dispatch]);
    for(const [id,kind,weight] of [[gross,'gross',1000],[tare,'tare',900]])await fixture.f.seed("insert into weighing_readings(id,company_id,session_id,kind,weight_value,unit,weight_kg,read_at,source,stable,vehicle_registration_read,recorded_by) values($1,$2,$3,$4,$5,'kg',$5,now(),'manual',true,'MH01AB1234',$6)",[id,i.company,session,kind,weight,i.dispatch]);
    const source=(await fixture.f.asUser("select public.get_document_weighing_evidence('dispatch',$1) result",[dispatch],i.owner))[0].result;
    const ui=await open(width,'weighing',i.owner,{id:session,hash:source.source_hash});await ui.page.getByLabel('Manual weighing evidence and reason').fill('Independent manager checked the synthetic scale slip');
    await ui.page.getByRole('button',{name:'Approve current manual evidence'}).click();await expect.poll(()=>ui.page.evaluate(()=>window.refreshes)).toBe(1);
    assert.equal((await fixture.f.one('select approved_by from weighing_manual_approvals where session_id=$1',[session])).approved_by,i.owner);
    assert.equal(await ui.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await ui.page.screenshot({path:`docs/evidence/FS_BATCH_2/weighing-approval-${width}.png`,fullPage:true});await ui.close();
  });
  test(`FS-109 searches a real counted lot and confirms its immutable identity at ${width}px`,async()=>{
    const legacy=nid(99620),lot=nid(99621),billet=nid(99622);
    await fixture.f.seed("insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status) values($1,$2,'FS2-BROWSER-LOT',$3,current_date,'6063','T5',1,7,177.8,1000,67.037,'received')",[lot,i.company,i.vendor]);
    await fixture.f.seed("insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status) values($1,$2,$3,'outsourced','FS2-BROWSER-BILLET',1,7,177.8,1000,'6063','T5',67.037,'cast')",[billet,i.company,lot]);
    await fixture.f.seed("insert into private.billet_batches(id,company_id,batch_number,supplier_id,alloy,temper,diameter_mm,length_mm,total_weight_kg,available_weight_kg,received_date,coa_document_url) values($1,$2,'FS2-BROWSER-LEGACY',$3,'6063','T5',177.8,1000,67.037,67.037,current_date,'https://example.invalid/synthetic-heat-certificate')",[legacy,i.company,i.vendor]);
    const ui=await open(width,'mapping',i.inventory,{id:legacy});await ui.page.getByRole('button',{name:'Reconcile identity'}).click();
    await ui.page.getByLabel('Find the recorded batch number').fill('FS2-BROWSER-LOT');
    await ui.page.getByRole('button',{name:'Find physical lots'}).click();
    await ui.page.getByLabel('Select a match, at most ten results').selectOption(lot);
    await ui.page.getByLabel('Reconciliation evidence').fill('Count, available kilograms, source supplier and heat certificate checked');
    await ui.page.screenshot({path:`docs/evidence/FS_BATCH_2/billet-identity-${width}.png`,fullPage:true});
    await ui.page.getByRole('button',{name:'Verify and link this identity'}).click();
    await expect.poll(()=>ui.page.evaluate(()=>window.refreshes)).toBe(1);
    assert.equal((await fixture.f.one('select outsourced_batch_id from billet_lot_identity_links where legacy_billet_batch_id=$1',[legacy])).outsourced_batch_id,lot);
    assert.equal(Number((await fixture.f.one('select count(*) n from foundry_billets where outsourced_batch_id=$1',[lot])).n),1);
    assert.equal(await ui.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);await ui.close();
  });
}
