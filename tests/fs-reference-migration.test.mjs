import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replayMigrationChain } from '../scripts/lib/migration-chain-replay.mjs';

test('FS-116 actual migration preserves a legacy orphan, protects new writes and reports reconciliation evidence', {timeout:300000},async()=>{
  const replay=await replayMigrationChain({throughMigration:'20261116091000_fs_approved_alloy_chemistry.sql'});
  const {db}=replay;
  const company='fa160000-0000-4000-8000-000000000001',owner='fa160000-0000-4000-8000-000000000002';
  const missing='fa160000-0000-4000-8000-000000000003',record='fa160000-0000-4000-8000-000000000004';
  try{
    assert.deepEqual(replay.failures,[]);
    await db.query("insert into companies(id,name) values($1,'Synthetic legacy-orphan fixture')",[company]);
    await db.query("insert into auth.users(id,email) values($1,'owner@reference-test.invalid')",[owner]);
    await db.query("insert into app_users(id,company_id,full_name,email,role,is_active) values($1,$2,'Owner','owner@reference-test.invalid','owner',true)",[owner,company]);
    await db.query('insert into die_health_metrics(id,company_id,die_id,total_output_kg) values($1,$2,$3,123)',[record,company,missing]);
    const prior=(await db.query('select to_jsonb(t) data from die_health_metrics t where id=$1',[record])).rows[0].data;
    await db.exec(readFileSync(new URL('../supabase/migrations/20261116092000_fs_structural_reference_keys.sql',import.meta.url),'utf8'));
    assert.deepEqual((await db.query('select to_jsonb(t) data from die_health_metrics t where id=$1',[record])).rows[0].data,prior);
    const validated=(await db.query("select convalidated from pg_constraint where conname='fs_die_health_die_fk'")).rows[0].convalidated;
    assert.equal(validated,false,'dirty historical data must not be falsely marked validated');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
    const health=(await db.query('select public.get_fs_reference_health() data')).rows[0].data;
    const item=health.find(item=>item.table==='die_health_metrics');
    assert.equal(item.unresolved,1);assert.equal(item.examples[0].id,record);assert.equal(item.examples[0].missing_parent_id,missing);
    await db.exec('begin; savepoint invalid_new_reference; set local role authenticated');
    try{await assert.rejects(db.query('insert into die_health_metrics(company_id,die_id) values($1,$2)',[company,'fa160000-0000-4000-8000-000000000005']),/foreign key/i);}
    finally{await db.exec('rollback to savepoint invalid_new_reference; reset role; rollback');}
    assert.equal(Number((await db.query('select count(*) n from die_health_metrics')).rows[0].n),1);
  }finally{await db.close();}
});
