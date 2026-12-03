import test from 'node:test';
import assert from 'node:assert/strict';
import { createNov7ActionsFixture,ids } from '../scripts/lib/nov-batch7-actions-fixture.mjs';

test('FS-89 die action strips caller identity and validates before an audited RPC',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/die-actions.ts');
  f.state.rpcHandler=async()=>({data:ids.production,error:null});
  const value={die_number:'D-FS-TEST',profile_id:ids.owner,ownership_type:'company_owned',die_status:'active',company_id:ids.otherCompany,created_by:ids.dealer};
  const result=await f.actions.createDieAction(ids.owner,value);assert.equal(result.success,true);
  const payload=f.state.calls[0].payload.p_payload;assert.equal('company_id' in payload,false);assert.equal('created_by' in payload,false);
  f.reset();f.state.context.role='production';assert.equal((await f.actions.createDieAction(ids.owner,value)).success,false);assert.equal(f.state.calls.length,0);
  f.reset();assert.equal((await f.actions.createDieAction(ids.owner,{...value,die_status:'fiction'})).success,false);assert.equal(f.state.calls.length,0);
});
test('FS-06 invitation token stays server-side and provider failure is distinguished from revocation',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-access-lifecycle.ts');
  f.state.rpcHandler=async()=>({data:{id:ids.production,status:'pending',email:'fixture@example.invalid',full_name:'Synthetic invite',expires_at:new Date(Date.now()+86400000).toISOString()},error:null});
  const result=await f.actions.manageStaffInvitationAction({id:ids.production,action:'resend',reason:'Owner checked the intended recipient',company_id:ids.otherCompany});
  assert.equal(result.success,true);assert.equal(result.emailSent,false);assert.match(result.warning,/not accepted/i);
  assert.match(f.state.calls[0].payload.p_token_hash,/^[a-f0-9]{64}$/);assert.equal('company_id' in f.state.calls[0].payload,false);
  const raw=new URL(f.state.sentInvites[0].inviteLink).searchParams.get('token');assert.ok(raw);assert.equal(JSON.stringify(result).includes(raw),false);assert.equal(JSON.stringify(f.state.calls).includes(raw),false);
  f.reset();f.state.requestHeaders.origin='https://attacker.invalid';
  assert.equal((await f.actions.manageStaffInvitationAction({id:ids.production,action:'resend',reason:'Owner checked the intended recipient'})).success,false);assert.equal(f.state.calls.length,0);
  f.reset();f.state.context.role='admin';assert.equal((await f.actions.manageStaffInvitationAction({id:ids.production,action:'revoke',reason:'Owner checked the intended recipient'})).success,false);assert.equal(f.state.calls.length,0);
});
test('FS-06 access review and FS-115 approvals reject malformed or unauthorized requests without writing',async()=>{
  const review=createNov7ActionsFixture('../../lib/actions/fs-access-lifecycle.ts');
  assert.equal((await review.actions.signStaffAccessReviewAction({request_id:ids.owner,hash:'bad',note:'Owner reviewed access'})).success,false);assert.equal(review.state.calls.length,0);
  const source=createNov7ActionsFixture('../../lib/actions/fs-source-integrity.ts');source.state.context.role='dispatch';
  assert.equal((await source.actions.approveManualWeighingAction({session_id:ids.owner,hash:'a'.repeat(32),reason:'Scale slip was checked'})).success,false);assert.equal(source.state.calls.length,0);
  source.reset();source.state.rpcHandler=async()=>({data:null,error:{message:'A different manager must approve the manual weighing'}});
  const result=await source.actions.approveManualWeighingAction({session_id:ids.owner,hash:'a'.repeat(32),reason:'Scale slip was checked'});
  assert.equal(result.success,false);assert.match(result.error,/different manager/);assert.equal(source.state.revalidated.length,0);
});
test('FS-109 physical lot picker filters company and pages ten rows; malformed results never become options',async()=>{
  const f=createNov7ActionsFixture('../../lib/actions/fs-source-integrity.ts');
  f.state.tables.outsourced_billet_batches=Array.from({length:12},(_,n)=>({id:ids.owner,batch_number:`B-${n}`,company_id:ids.company,alloy:'6063',temper:'T5',billet_diameter_mm:178,billet_length_mm:1000}));
  f.state.tables.outsourced_billet_batches.push({id:ids.dealer,company_id:ids.otherCompany,batch_number:'B-FOREIGN'});
  const result=await f.actions.searchPhysicalBilletLotsAction({kind:'outsourced',search:'B-'});
  assert.equal(result.success,true);assert.equal(result.rows.length,10);assert.deepEqual(f.state.calls[0].range,[0,9]);
  assert.ok(f.state.calls[0].filters.some(row=>row[1]==='company_id'&&row[2]===ids.company));
  f.state.tables.outsourced_billet_batches=[{id:ids.owner,company_id:ids.company,batch_number:'B-BAD'}];
  assert.equal((await f.actions.searchPhysicalBilletLotsAction({kind:'outsourced',search:'B-'})).success,false);
});
