import test from 'node:test';
import assert from 'node:assert/strict';
import { createNov7ActionsFixture, ids } from '../scripts/lib/nov-batch7-actions-fixture.mjs';

test('FS server actions validate before RPC and derive authority from the session',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-foundation.ts');
  f.state.rpcHandler=async()=>({data:{id:ids.production,role:'production',is_active:false,status:'deactivated'},error:null});
  let result=await f.actions.manageStaffAccessAction({user_id:ids.production,action:'deactivate',role:null,reason:'Reviewed employment change',company_id:ids.otherCompany,actor_id:ids.dealer});
  assert.equal(result.success,true);
  assert.deepEqual(f.state.calls[0].payload,{p_user_id:ids.production,p_action:'deactivate',p_role:null,p_reason:'Reviewed employment change'});
  f.reset();f.state.context.role='production';
  result=await f.actions.manageStaffAccessAction({user_id:ids.owner,action:'deactivate',role:null,reason:'Reviewed employment change'});
  assert.equal(result.success,false); assert.equal(f.state.calls.length,0);
  f.reset();
  result=await f.actions.manageStaffAccessAction({user_id:ids.production,action:'deactivate',role:null,reason:'short'});
  assert.equal(result.success,false); assert.equal(f.state.calls.length,0);
});
test('FS chemistry draft action rejects invalid elements and sends only approved-standard inputs',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-foundation.ts');
  f.state.context.role='quality'; f.state.rpcHandler=async()=>({data:ids.owner,error:null});
  const input={alloy:'6063',source_reference:'SYNTHETIC TEST STANDARD',elements:[{element:'Si',min:0,max:1}],company_id:ids.otherCompany};
  let result=await f.actions.createAlloySpecificationAction(input);
  assert.equal(result.success,true);
  assert.deepEqual(f.state.calls[0].payload,{p_alloy:'6063',p_source_reference:input.source_reference,p_limits:{Si:{min:0,max:1}}});
  f.reset();f.state.context.role='quality';
  result=await f.actions.createAlloySpecificationAction({...input,elements:[{element:'Si',min:2,max:1}]});
  assert.equal(result.success,false);assert.equal(f.state.calls.length,0);
});
test('FS approved specification reads reject malformed data and apply company and status filters',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-foundation.ts');
  f.state.tables.alloy_specifications=[{id:ids.owner,company_id:ids.company,alloy:'6063',status:'approved',limits:'malformed'}];
  const result=await f.actions.getApprovedAlloySpecificationAction(' 6063 ');
  assert.equal(result.success,false);assert.match(result.error,/could not be verified/);
  assert.ok(f.state.calls[0].filters.some(row=>row[1]==='company_id'&&row[2]===ids.company));
  assert.ok(f.state.calls[0].filters.some(row=>row[1]==='status'&&row[2]==='approved'));
});
test('FS retention/recovery validate allowlists and propagate an explicit database refusal',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-foundation.ts');
  let result=await f.actions.dataCenterAction({command:'restore',table:'app_users',id:ids.production});
  assert.equal(result.success,false);assert.equal(f.state.calls.length,0);
  f.state.rpcHandler=async()=>({data:null,error:{message:'Deleted record not found for this company'}});
  result=await f.actions.dataCenterAction({command:'restore',table:'customers',id:ids.production});
  assert.equal(result.success,false);assert.match(result.error,/not found/);
  assert.equal(f.state.revalidated.length,0);
  f.state.rpcHandler=async()=>({data:{},error:null});
  result=await f.actions.dataCenterAction({command:'restore',table:'customers',id:ids.production});
  assert.equal(result.success,false);assert.match(result.error,/unexpected response/);assert.equal(f.state.revalidated.length,0);
});
