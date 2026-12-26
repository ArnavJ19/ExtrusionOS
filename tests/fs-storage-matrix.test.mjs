import test from 'node:test';
import assert from 'node:assert/strict';
import { createCashFixture,cIds as i,nid } from '../scripts/lib/autopilot-batch3-fixture.mjs';
import { fsPermissionMatrix } from '../scripts/lib/fs-permission-matrix.mjs';
import { fsStorageMatrix, verifyFsStorageMatrix } from '../scripts/lib/fs-storage-matrix.mjs';

test('FS-43 actual-role Storage RLS checks every declared read/write/delete and cross-folder outcome',{timeout:300000},async()=>{
  const f=await createCashFixture();
  await f.start();
  try{
    // Supabase's Storage API supplies these SQL grants; the replay stand-in
    // must supply them too so refusal is caused by RLS rather than no privilege.
    await f.raw('grant usage on schema storage to anon,authenticated');
    await f.raw('grant select,insert,update,delete on storage.objects to anon,authenticated');
    const identities=[];
    for(const [index,role] of fsPermissionMatrix.roles.entries()){
      const id=nid(99400+index);identities.push({id,role,company:i.company});
      await f.seed('insert into auth.users(id,email) values($1,$2)',[id,`${role}@fs3-storage.invalid`]);
      // A dealer login works only with a dealership; without one every company rule refuses it (20261224700000).
      await f.seed('insert into app_users(id,company_id,full_name,email,role,is_active,dealer_id) values($1,$2,$3,$4,$3,true,$5)',[id,i.company,role,`${role}@fs3-storage.invalid`,role.startsWith('dealer_')?nid(99899):null]);
    }
    identities.push({id:i.inactive,role:'sales',company:i.company,active:false},{id:i.foreign,role:'owner',company:i.foreignCompany});
    let serial=99450;
    const result=await verifyFsStorageMatrix({company:i.company,foreignCompany:i.foreignCompany,identities,nextId:()=>nid(serial++),
      sql:async statement=>(await f.db.exec(statement)).at(-1)?.rows[0]?.checks});
    assert.equal(result.checks,17*result.buckets*6);
    const declared=new Set(Object.entries(fsStorageMatrix.buckets).map(([entry,rules])=>rules.bucket??entry));
    const buckets=(await f.raw('select id from storage.buckets order by id')).rows.map(row=>row.id);
    assert.deepEqual(buckets.filter(bucket=>!declared.has(bucket)),[],'every storage bucket needs its roles declared in the matrix');
  }finally{await f.rollback();await f.close();}
});
