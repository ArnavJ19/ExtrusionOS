import { registerHooks } from 'node:module';
import { readFileSync,readdirSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

// A read-only test overlay: retain the newer root history and add the FS stages
// from their owning checkout. Neither checkout's migration files are changed.
export const development=resolve(import.meta.dirname,'..');
export const root=resolve(development,'../..');
const files=new Map(readdirSync(join(root,'supabase/migrations')).filter(name=>name.endsWith('.sql')&&name<='20261116100000_autopilot_batch_9.sql').map(name=>[name,join(root,'supabase/migrations',name)]));
const prerequisites=new Set(['20261111200000_audit_integrity_repairs.sql','20261111210000_stock_reservation_snapshot.sql','20261111220000_packaging_consumption_projection.sql']);
const selectedFs=new Set([
  '20261116090000_fs_audit_access_and_rpc_boundary.sql','20261116091000_fs_approved_alloy_chemistry.sql',
  '20261116092000_fs_structural_reference_keys.sql','20261116093000_fs_packaging_reconciliation.sql',
  '20261116094000_fs_release_evidence.sql','20261116095000_fs_retire_public_rpc_variants.sql',
  '20261117090000_fs_history_integrity.sql','20261117091000_fs_invoice_packed_keys.sql',
  '20261117092000_fs_privileged_commands.sql','20261117093000_fs_production_line_keys.sql',
  '20261117094000_fs_access_review_and_invitations.sql','20261117095000_fs_stock_ledger_capture.sql',
  '20261117100000_fs_billet_identity_reconciliation.sql','20261117101000_fs_document_weighing_evidence.sql'
]);
for(const name of readdirSync(join(development,'supabase/migrations'))){
  if((selectedFs.has(name)||prerequisites.has(name))&&!files.has(name))files.set(name,join(development,'supabase/migrations',name));
}
export const combinedFiles=[...files.keys()].sort();
if(process.env.FS_BATCH9_LAST==='true'){
  const position=combinedFiles.indexOf('20261116100000_autopilot_batch_9.sql');
  if(position<0)throw Error('Batch 9 source is missing');
  combinedFiles.push(...combinedFiles.splice(position,1));
}
export const requestedFiles=combinedFiles.filter(name=>name==='20261116100000_autopilot_batch_9.sql'||selectedFs.has(name));
export const migrationText=name=>readFileSync(files.get(name),'utf8');
export const manifest=requestedFiles.map(name=>({file:name,source:files.get(name),sha256:createHash('sha256').update(migrationText(name)).digest('hex')}));
if(requestedFiles.length!==15)throw Error(`Expected Batch 9 and fourteen FS migrations; found ${requestedFiles.length}`);
const targets=new Set([root,development].map(base=>pathToFileURL(join(base,'scripts/lib/migration-chain-replay.mjs')).href));
const batch9Fixture=pathToFileURL(join(root,'scripts/lib/autopilot-batch9-fixture.mjs')).href;
const sourceMap=Object.fromEntries([...files].map(([name,path])=>['migrations/'+name,path]));
sourceMap['schema.sql']=join(root,'supabase/schema.sql');sourceMap['rls.sql']=join(root,'supabase/rls.sql');
registerHooks({load(url,context,nextLoad){
  if(url===batch9Fixture){
    const source=readFileSync(new URL(url),'utf8');
    const legacy=/    await f.seed\(`insert into invoice_items[\s\S]*?\[i.company, invoiceId, i.profile2, kg, rate, value\]\);/;
    if(!legacy.test(source))throw Error('Inspect the Batch 9 invoice fixture source contract');
    // Complete synthetic source provenance without editing the newer checkout
    // or disabling the new database constraint in the scenarios under test.
    const replacement=[
      '    const packed = f.next();',
      '    await f.seed("insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m,net_rate,gst_percent,order_item_id,source_kind,source_record_id,operator_verified_by,operator_verified_at) values($1,$2,$3,$4,$5,10,$6,0,60,$7,18,$8,\'production\',$9,$10,now())",[packed,i.company,dispatch,i.profile2,\'FS9-\'+packed.slice(-5),kg,rate,o.line,o.order,i.production]);',
      '    await f.seed("insert into invoice_items(company_id,invoice_id,profile_id,item_description,quantity,quantity_kg,invoice_calc_uom,unit_rate,line_total,gst_percent,line_kind,source_record_id,source_line_id,order_item_id) values($1,$2,$3,\'Sliding track\',$4,$4,\'kg\',$5,$6,18,\'goods\',$7,$8,$9)",[i.company,invoiceId,i.profile2,kg,rate,value,dispatch,packed,o.line]);'
    ].join('\n');
    const corrected=source.replace('const f = await createBatch8Fixture();',
      'const f = await createBatch8Fixture(); await f.db.exec("set time zone \'Asia/Kolkata\'");');
    return {format:'module',source:corrected.replace(legacy,replacement),shortCircuit:true};
  }
  if(!targets.has(url))return nextLoad(url,context);
  let source=readFileSync(new URL(url),'utf8');
  const declaration=/export const migrationFiles = \(\) => [^\n]+;/;
  if(!declaration.test(source)||!source.includes('readFileSync(new URL(file, supabaseDir), "utf8")'))throw Error('Migration replay helper changed; inspect overlay contract');
  source=source.replace(declaration,`export const migrationFiles = () => ${JSON.stringify(combinedFiles)};`)
    .replace('readFileSync(new URL(file, supabaseDir), "utf8")',`readFileSync((${JSON.stringify(sourceMap)})[file], "utf8")`);
  return {format:'module',source,shortCircuit:true};
}});
