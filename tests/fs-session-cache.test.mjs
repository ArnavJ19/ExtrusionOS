import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import vm from 'node:vm';
import ts from 'typescript';
import { AuthSessionMissingError, isAuthSessionMissingError } from '@supabase/supabase-js';

test('FS-93: actual React server cache deduplicates one request and isolates separate sessions',async()=>{
  const require=createRequire(import.meta.url);
  const react=require(join(dirname(require.resolve('react/package.json')),'react.react-server.js'));
  const internals=react.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous=internals.A, requests=new AsyncLocalStorage();
  internals.A={getCacheForType(factory){const state=requests.getStore();assert.ok(state,'server cache must run in request context');if(!state.cache.has(factory))state.cache.set(factory,factory());return state.cache.get(factory);}};
  const columns=[];
  const getUser=async()=>{
    const r=requests.getStore();
    r.auth++;
    return {data:{user:r.signedOut?null:{id:r.user,email:r.user+'@test.invalid'}},error:r.authError??null};
  };
  const createClient=async()=>({auth:{getUser},from(table){assert.equal(table,'app_users');return {select(value){columns.push(value);return this;},eq(){return this;},async maybeSingle(){const r=requests.getStore();r.staff++;return {data:r.missing?null:{company_id:r.company,full_name:r.user,role:'production',is_active:!r.inactive,companies:{name:'Synthetic factory'},dealer_id:null,department:null,sales_region:null},error:null};}};}});
  const loadedModule={exports:{}};
  const source=ts.transpileModule(readFileSync(new URL('../lib/auth.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const load=name=>{
    if(name==='react')return react;
    if(name==='next/navigation')return {redirect(path){throw Error('REDIRECT:'+path);}};
    if(name==='@supabase/supabase-js')return {isAuthSessionMissingError};
    if(name==='@/lib/supabase/server')return {createClient};
    throw Error('Unexpected import '+name);
  };
  vm.runInNewContext(source,{module:loadedModule,exports:loadedModule.exports,require:load});
  const state=(user,extra={})=>({user,company:'company-'+user,cache:new Map(),auth:0,staff:0,...extra});
  try {
    const first=state('operator-a');
    await requests.run(first,async()=>{
      const values=await Promise.all(Array.from({length:5},()=>loadedModule.exports.getSessionContext()));
      assert.ok(values.every(value=>value===values[0]));assert.equal(values[0].userId,'operator-a');
    });
    assert.equal(first.auth,1);assert.equal(first.staff,1);
    const a=state('operator-a'),b=state('operator-b');
    const [one,two]=await Promise.all([requests.run(a,()=>loadedModule.exports.getSessionContext()),requests.run(b,()=>loadedModule.exports.getSessionContext())]);
    assert.equal(one.companyId,'company-operator-a');assert.equal(two.companyId,'company-operator-b');
    assert.equal(a.auth,1);assert.equal(b.auth,1);
    const redirects=[
      [{signedOut:true},'/login'],
      [{signedOut:true,authError:new AuthSessionMissingError()},'/login'],
      [{signedOut:true,authError:new Error('unavailable')},'/account-unavailable'],
      [{inactive:true},'/access-suspended'],
      [{missing:true},'/onboarding'],
    ];
    for(const [extra,path] of redirects) {
      await assert.rejects(requests.run(state('operator-c',extra),()=>loadedModule.exports.getSessionContext()),new RegExp('REDIRECT:'+path));
    }
    assert.ok(columns.every(value=>!value.includes('*')),'staff query must not select unknown future columns');
  } finally {internals.A=previous;}
});
