import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateEnergyCost, energyCostPerKg } from '../lib/calculations/energy-cost.ts';
import { entityLink, entityType } from '../lib/entities/registry.ts';
import { createNov7ActionsFixture, ids } from '../scripts/lib/nov-batch7-actions-fixture.mjs';

test('FS-133 energy arithmetic has independent paise and per-kg expectations and no false zero basis', () => {
  // 125 units x INR 7.84 = INR 980; divided by 400 kg = INR 2.45/kg.
  assert.deepEqual(calculateEnergyCost(125,7.84,400),{totalCost:980,costPerKg:2.45});
  assert.deepEqual(calculateEnergyCost(3,0.335,3),{totalCost:1.01,costPerKg:0.3367});
  assert.deepEqual(calculateEnergyCost(0,7.84,400),{totalCost:0,costPerKg:0});
  assert.deepEqual(calculateEnergyCost(125,7.84,0),{totalCost:980,costPerKg:null});
  for (const values of [[-1,2,3],[1,-2,3],[1,2,-3],[NaN,1,1],[Infinity,1,1],[1e308,1e308,1]]) assert.equal(calculateEnergyCost(...values),null);
  assert.equal(energyCostPerKg(10,0),null);
  assert.equal(energyCostPerKg(10,Number.MIN_VALUE),null);
});

test('FS-117 safe links share aliases and refuse prototype keys, arbitrary routes and malformed identifiers', () => {
  assert.equal(entityType(' ORDERS ').type,'order');
  assert.deepEqual(entityLink('orders',ids.owner),{type:'order',label:'Order',href:`/orders/${ids.owner}`});
  assert.equal(entityLink('app_users',ids.owner).href,'/settings/access');
  for (const type of ['__proto__','constructor','https://attacker.invalid','unregistered']) assert.equal(entityLink(type,ids.owner),null);
  for (const id of ['../settings','javascript:alert(1)','',null]) assert.equal(entityLink('order',id),null);
});

const nitriding = {nitriding_cycle_number:1,nitriding_vendor:'Synthetic test only',nitriding_date:'2026-11-17',nitriding_process_type:'Observed process',nitriding_temperature_c:'',
  nitriding_duration_hours:'',case_depth_mm:0,white_layer_thickness_mm:'',surface_hardness:'',core_hardness:'',pre_nitriding_cleaning_done:false,
  post_nitriding_inspection_done:false,tons_since_last_nitriding:0,runs_since_last_nitriding:0,next_nitriding_due_date:'',status:'scheduled',notes:''};
test('FS-89 nitriding action rejects invalid input and caller identity before calling the audited command',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-nitriding.ts');
  f.state.rpcHandler=async()=>({data:ids.production,error:null});
  const result=await f.actions.recordDieNitridingAction(ids.owner,ids.production,{...nitriding,company_id:ids.otherCompany,created_by:ids.dealer});
  assert.equal(result.success,true);
  const payload=f.state.calls[0].payload.p_payload;
  assert.equal('company_id'in payload,false);assert.equal('created_by'in payload,false);
  assert.equal(payload.case_depth_mm,0);assert.equal(payload.nitriding_temperature_c,null);
  for (const input of [{...nitriding,nitriding_cycle_number:0},{...nitriding,case_depth_mm:-1},{...nitriding,runs_since_last_nitriding:0.5},{...nitriding,next_nitriding_due_date:'2026-11-16'}]){
    f.reset();assert.equal((await f.actions.recordDieNitridingAction(ids.owner,ids.production,input)).success,false);assert.equal(f.state.calls.length,0);
  }
  f.reset();f.state.context.role='sales';assert.equal((await f.actions.recordDieNitridingAction(ids.owner,ids.production,nitriding)).success,false);assert.equal(f.state.calls.length,0);
  f.reset();f.state.rpcHandler=async()=>({data:null,error:{message:'Synthetic persistence refusal'}});
  assert.match((await f.actions.recordDieNitridingAction(ids.owner,ids.production,nitriding)).error,/persistence refusal/);assert.equal(f.state.revalidated.length,0);
});

test('FS-116 constraint validation is scoped, validated and refuses malformed confirmation',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-reference-health.ts');
  f.state.rpcHandler=async()=>({data:{validated:[],pending:[],maintenance_mapping_required:true},error:null});
  assert.equal((await f.actions.validateReferenceRepairsAction('Reviewed the authoritative source records')).success,true);
  assert.deepEqual(Object.keys(f.state.calls[0].payload),['p_reason']);
  f.reset();assert.equal((await f.actions.validateReferenceRepairsAction('short')).success,false);assert.equal(f.state.calls.length,0);
  f.reset();f.state.context.role='inventory_manager';assert.equal((await f.actions.validateReferenceRepairsAction('Reviewed the source records')).success,false);assert.equal(f.state.calls.length,0);
  f.reset();f.state.rpcHandler=async()=>({data:{validated:[]},error:null});assert.equal((await f.actions.validateReferenceRepairsAction('Reviewed the source records')).success,false);
});
