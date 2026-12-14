import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as exportCore from '../lib/data-export/core-export.ts';
import * as csv from '../lib/utils/csv.ts';

function fixture() {
  const state={context:{companyId:'company-a',userId:'owner-a',role:'owner'},queries:[],audits:[],auditError:null,rows:{customers:[{id:'a',company_id:'company-a',customer_name:'Own customer'},{id:'b',company_id:'company-b',customer_name:'FOREIGN PRIVATE'}]}};
  const db={from(table){const call={table,filters:[],range:null};state.queries.push(call);const q={select(){return q;},eq(key,value){call.filters.push([key,value]);return q;},order(){return q;},range(from,to){call.range=[from,to];return q;},then(resolve,reject){const rows=(state.rows[table]??[]).filter(row=>call.filters.every(([key,value])=>row[key]===value));return Promise.resolve({data:rows.slice(call.range[0],call.range[1]+1),error:null}).then(resolve,reject);}};return q;}};
  const require=createRequire(import.meta.url),loadedModule={exports:{}};
  const source=ts.transpileModule(readFileSync(new URL('../app/api/data-center/export/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const aliases={
    'next/server':{NextResponse:{json:(value,init)=>Response.json(value,init)}},
    '@/lib/auth':{getSessionContext:async()=>state.context},'@/lib/supabase/server':{createClient:async()=>db},
    '@/lib/enterprise/audit':{logAuditEvent:async(_db,input)=>{state.audits.push(input);return {error:state.auditError};}},
    '@/lib/data-export/core-export':exportCore,'@/lib/utils/csv':csv
  };
  vm.runInNewContext(source,{module:loadedModule,exports:loadedModule.exports,require:name=>aliases[name]??require(name),Response,URL});
  const post=(input,origin='http://127.0.0.1')=>loadedModule.exports.POST(new Request('http://127.0.0.1/api/data-center/export',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(input)}));
  return {state,post};
}

test('FS-90 export executes on the server, derives scope and authors audit metadata from actual rows',async()=>{
  const f=fixture();const response=await f.post({kind:'module',module:'customers',company_id:'company-b',actor_id:'forged',rows:99999});
  assert.equal(response.status,200);const text=await response.text();assert.match(text,/Own customer/);assert.doesNotMatch(text,/FOREIGN PRIVATE/);
  assert.equal(f.state.audits.length,1);assert.equal(f.state.audits[0].companyId,'company-a');assert.equal(f.state.audits[0].actorId,'owner-a');assert.equal(f.state.audits[0].metadata.rows,1);
  assert.ok(f.state.queries.every(call=>call.filters.some(([key,value])=>key==='company_id'&&value==='company-a')));
  assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('FS-90 export rejects foreign origin, unauthorized roles and unlisted/prototype table names before reads',async()=>{
  for(const origin of ['https://foreign.invalid','null']){const f=fixture();assert.equal((await f.post({kind:'core'},origin)).status,403);assert.equal(f.state.queries.length,0);}
  for(const role of ['production','dealer_admin','dealer_staff','viewer']){const f=fixture();f.state.context.role=role;assert.equal((await f.post({kind:'core'})).status,403);assert.equal(f.state.queries.length,0);}
  for(const exportModule of ['app_users','audit_logs','__proto__','constructor','purchase_orders']){const f=fixture();assert.equal((await f.post({kind:'module',module:exportModule})).status,400);assert.equal(f.state.queries.length,0);}
});
test('FS-90 core export retains partial manifest and warning header; an audit failure withholds the download',async()=>{
  const f=fixture(),response=await f.post({kind:'core'}),body=await response.json();
  assert.equal(response.status,200);assert.equal(response.headers.get('x-export-incomplete'),'true');
  assert.ok(body.manifest.skipped.some(row=>row.table==='purchase_orders'));assert.equal(body.data.customers.length,1);
  const failed=fixture();failed.state.auditError={message:'Synthetic audit outage'};
  const withheld=await failed.post({kind:'module',module:'customers'});
  assert.equal(withheld.status,503);assert.equal(withheld.headers.get('content-disposition'),null);assert.doesNotMatch(await withheld.text(),/Own customer/);
});
test('FS-90 export refuses truncation above 10000 rows',async()=>{
  const f=fixture();f.state.rows.customers=Array.from({length:10001},(_,index)=>({id:String(index),company_id:'company-a'}));
  assert.equal((await f.post({kind:'module',module:'customers'})).status,500);
  assert.equal(f.state.audits.length,0);
});
test('P6-F1 core export reads metal lots through the authorized views, keyed by table name',async()=>{
  const f=fixture(),body=await (await f.post({kind:'core'})).json();
  const read=f.state.queries.map(call=>call.table);
  for(const table of ['foundry_aluminium_scrap','foundry_external_aluminium_sources']){
    assert.ok(read.includes(`${table}_authorized`));assert.ok(!read.includes(table));assert.ok(Object.hasOwn(body.data,table));
  }
});
