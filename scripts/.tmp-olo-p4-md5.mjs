import { replayMigrationChain } from "./lib/migration-chain-replay.mjs";
const r = await replayMigrationChain({ syntheticCompanies: false });
if (r.failures.length) throw Error(JSON.stringify(r.failures));
const q = await r.db.query(`select n.nspname||'.'||p.proname fn, md5(p.prosrc) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname||'.'||p.proname in ('private.olo_containment_command_b2','public.quality_reversal_command','private.olo_order_supply','private.olo_qc_dispositioned_kg') order by 1`);
console.log(JSON.stringify(q.rows));
await r.db.close();
