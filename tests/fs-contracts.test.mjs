import test from 'node:test';
import assert from 'node:assert/strict';
import { alloySpecDraftSchema, approvedAlloySpecSchema, evaluateAlloyChemistry } from '../lib/quality/alloy-specifications.ts';
import { getStandardAlloyComposition } from '../lib/calculations/alloy-composition.ts';
import { releaseAgreement, releaseStateSchema } from '../lib/releases/release-state.ts';
import { hasRouteAccess } from '../lib/auth/route-permissions.ts';

const limits={Al:{min:98,max:100},Si:{min:0,max:1},Mg:{min:0,max:1}};
test('FS-112: chemistry uses the supplied approved limits with independently checked boundaries',()=>{
  assert.equal(evaluateAlloyChemistry(limits,{Al:99,Si:1,Mg:0}).result,'pass'); // 99 + 1 + 0 = 100.
  assert.equal(evaluateAlloyChemistry(limits,{Al:98,Si:1,Mg:1}).result,'pass'); // Both inclusive limits.
  assert.equal(evaluateAlloyChemistry(limits,{Al:98,Si:1.001,Mg:0}).result,'fail');
  for(const readings of [{Al:60,Si:60,Mg:0},{Al:-1,Si:1,Mg:0},{Al:NaN,Si:1,Mg:0},{Al:0,Si:0,Mg:0},{}]) assert.equal(evaluateAlloyChemistry(limits,readings).result,'invalid');
  assert.equal(evaluateAlloyChemistry(limits,{Al:99,Si:1}).result,'fail');
  assert.equal(evaluateAlloyChemistry(limits,{Al:98,Si:0.5,Mg:0.5,Fe:1}).result,'fail');
});
test('FS-112: draft schema refuses duplicate symbols, invalid bounds and impossible minimum totals',()=>{
  const valid={alloy:' 6063 ',source_reference:'SYNTHETIC TEST STANDARD',elements:[{element:'Si',min:0,max:1}]};
  assert.equal(alloySpecDraftSchema.parse(valid).alloy,'6063');
  for(const elements of [[{element:'Si',min:2,max:1}],[{element:'si',min:0,max:1}],[{element:'Al',min:99,max:100},{element:'Si',min:2,max:3}],[valid.elements[0],valid.elements[0]]]) assert.equal(alloySpecDraftSchema.safeParse({...valid,elements}).success,false);
});
test('FS-112: no Wikipedia or factory constants can act as default approval limits',()=>{
  assert.equal(getStandardAlloyComposition('6063'),null);
  const spec={alloy:'6063',status:'approved',source_reference:'SYNTHETIC TEST STANDARD',limits};
  assert.deepEqual(getStandardAlloyComposition('6063',spec),{composition:limits,source:spec.source_reference});
  assert.equal(getStandardAlloyComposition('6061',spec),null);
  assert.equal(getStandardAlloyComposition('6063',{...spec,status:'draft'}),null);
  assert.equal(approvedAlloySpecSchema.safeParse({...spec,id:'x',revision:1,approved_by:null,approved_at:null}).success,false);
});
test('FS-04: release identity never substitutes a repository filename for applied ledger evidence',()=>{
  const release={git_commit:'a'.repeat(40),deployment_id:'dpl_fixture',migration_version:'20261116094000',approved_by:'owner',approved_at:'2026-11-15T00:00:00Z',approval_note:'Synthetic test release'};
  const state={database_migration:release.migration_version,approved_release:release};
  assert.match(releaseAgreement(state,{commit:release.git_commit,deployment:release.deployment_id}),/match the owner-approved/);
  assert.match(releaseAgreement({...state,database_migration:null},{commit:release.git_commit,deployment:release.deployment_id}),/ledger is unavailable/);
  assert.match(releaseAgreement(state,{commit:'b'.repeat(40),deployment:release.deployment_id}),/differ/);
  assert.match(releaseAgreement(state,{commit:null,deployment:null}),/Build identity is unavailable/);
  assert.equal(releaseStateSchema.safeParse({database_migration:0,approved_release:null}).success,false);
});
test('FS routes admit the intended staff and deny dealers',()=>{
  for(const role of ['owner','admin']) assert.equal(hasRouteAccess('/settings/access',role),true);
  assert.equal(hasRouteAccess('/foundry/synthetic-heat','quality'),true);
  for(const role of ['quality','production','inventory_manager','factory_manager']) assert.equal(hasRouteAccess('/quality/alloy-specifications',role),true);
  for(const role of ['dealer_admin','dealer_staff','viewer']) assert.equal(hasRouteAccess('/quality/alloy-specifications',role),false);
});
