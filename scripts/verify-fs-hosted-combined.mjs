import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { combinedFiles,migrationText,manifest,root,development } from './fs-hosted-migration-overlay.mjs';
import { platform,baselineFiles,replayMigrationChain } from './lib/migration-chain-replay.mjs';
import { localFsPostgres } from './lib/fs-postgres-client.mjs';
import { verifyFsPostgres } from './verify-fs-postgres.mjs';
import { verifyFsBatch2Postgres } from './verify-fs-batch2-postgres.mjs';

const evidence=join(development,'docs/evidence/SUPABASE_BATCH9_FS_APPLY');mkdirSync(evidence,{recursive:true});
writeFileSync(join(evidence,'source-manifest.json'),JSON.stringify({combined_migrations:combinedFiles.length,baselines:baselineFiles,requested:manifest},null,2)+'\n');
if(process.argv.includes('--native')){
  const pg=localFsPostgres(),{sql}=pg;
  const version=Number(sql("select current_setting('server_version_num')"));
  if(version<170000||version>=180000)throw Error('Native PostgreSQL 17 is required');
  if(sql("select count(*) from pg_class where relnamespace='public'::regnamespace and relkind in ('r','v','m')")!=='0')throw Error('Use an empty, local fs_replay database');
  sql(platform.replace(/create role [a-z_]+(?: [a-z]+)*;/g,statement=>`do $role$ begin ${statement} exception when duplicate_object then null; end $role$;`));
  for(const file of baselineFiles)sql(readFileSync(join(root,'supabase',file),'utf8'));
  for(const file of combinedFiles){try{sql(migrationText(file));}catch(error){throw Error(file+': '+error.message);}}
  sql(readFileSync(join(development,'sql/fs-schema-contracts.sql'),'utf8'));
  console.log(JSON.stringify({postgres_version:version,baselines:baselineFiles.length,migrations:combinedFiles.length,contracts:'PASS'}));
  const expected=sql("select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'name',p.proname,'args',pg_get_function_identity_arguments(p.oid),'body_md5',md5(regexp_replace(p.prosrc,'\\s+',' ','g')),'definer',p.prosecdef,'config',p.proconfig) order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.prokind='f'");
  writeFileSync(join(evidence,'expected-functions.json'),expected+'\n');
  await verifyFsPostgres(pg);await verifyFsBatch2Postgres(pg);
}else{
  const replay=await replayMigrationChain();try{if(replay.failures.length)throw Error(JSON.stringify(replay.failures));if(replay.applied!==combinedFiles.length+baselineFiles.length)throw Error('Load the read-only overlay with --import before the replay helper');await replay.db.exec(readFileSync(join(development,'sql/fs-schema-contracts.sql'),'utf8'));console.log(JSON.stringify({files:replay.applied,migrations:combinedFiles.length,contracts:'PASS'}));}finally{await replay.db.close();}
}
