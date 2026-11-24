import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { replayMigrationChain } from './lib/migration-chain-replay.mjs';

const result = await replayMigrationChain();
if (result.failures.length) throw Error(JSON.stringify(result.failures));
try {
  const tables = ['production_jobs','order_items','invoice_items','packing_list_items','invoices','payments',
    'order_stage_history','inventory_movements','packaging_materials','inventory_items','billet_batches',
    'foundry_billets','outsourced_billet_batches','lab_requests','incoming_stock_releases','weighing_sessions',
    'weighing_readings','goods_receipts','scrap_sales','roles','role_permissions','feature_flags','access_invitations'];
  const rows = (await result.db.query(`select table_name,column_name,data_type,is_nullable,column_default from information_schema.columns
    where table_schema='public' and table_name=any($1) order by table_name,ordinal_position`,[tables])).rows;
  const constraints = (await result.db.query(`select c.conrelid::regclass::text as child,c.conname,c.contype,
    case when c.contype='f' then c.confrelid::regclass::text end as parent,pg_get_constraintdef(c.oid) as definition
    from pg_constraint c where c.connamespace='public'::regnamespace and (c.conrelid::regclass::text=any($1)
    or c.confrelid::regclass::text=any($1)) order by child,c.conname`,[tables])).rows;
  const functions = (await result.db.query(`select n.nspname as schema,p.proname,pg_get_function_identity_arguments(p.oid) args,
    pg_get_functiondef(p.oid) source from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.prokind='f'
    and (p.proname ~ '(payment|packing_coverage|canonicalize_invoice|production.*line|save_production_job|weighing|incoming|cutover|packaging|staff|invite)'
      or p.prosrc ~ '(billet_batches|maintenance_record_id)') order by p.proname,n.nspname`)).rows;
  const triggers = (await result.db.query(`select t.tgrelid::regclass::text as table_name,t.tgname,p.proname,n.nspname as schema,
    pg_get_triggerdef(t.oid) definition from pg_trigger t join pg_proc p on p.oid=t.tgfoid join pg_namespace n on n.oid=p.pronamespace
    where not t.tgisinternal and t.tgrelid::regclass::text=any($1) order by table_name,t.tgname`,[tables])).rows;
  const target=resolve(import.meta.dirname,'../docs/evidence/FS_BATCH_2');
  mkdirSync(target,{recursive:true});
  writeFileSync(resolve(target,'schema-before.json'),JSON.stringify({files:result.applied,rows,constraints,functions,triggers},null,2));
  console.log(`Inspected ${result.applied} files, ${rows.length} columns, ${constraints.length} constraints and ${functions.length} functions`);
} finally {await result.db.close();}
