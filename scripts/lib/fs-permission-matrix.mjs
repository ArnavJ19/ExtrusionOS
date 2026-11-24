import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
export const fsPermissionMatrix=JSON.parse(readFileSync(new URL('../../tests/fixtures/fs-permission-matrix.json',import.meta.url),'utf8'));

export async function verifyFsMutationMatrix({identities,asUser,columnFor}) {
  let refused=0,reads=0,writes=0;
  for(const {id,role,active=true} of identities){
    for(const [table,operations] of Object.entries(fsPermissionMatrix.direct_mutations)){
      const column=await columnFor(table);
      assert.match(column,/^[a-z_][a-z0-9_]*$/);
      for(const operation of operations){
        const statement=operation==='insert'?`insert into public.${table} default values`:operation==='update'?`update public.${table} set ${column}=${column} where false`:`delete from public.${table} where false`;
        await assert.rejects(()=>asUser(statement,[],id),/permission denied/i,`${role} ${table} ${operation}`);refused++;
      }
    }
    for(const rpc of fsPermissionMatrix.rpc_reads){
      if(active&&rpc.allowed.includes(role))await asUser(rpc.sql,[],id);
      else await assert.rejects(()=>asUser(rpc.sql,[],id),/restricted|Only|denied|not permitted|authentication required/i,`${role} ${rpc.sql}`);
      reads++;
    }
    for(const rpc of fsPermissionMatrix.rpc_write_boundaries){
      const refusal = active && rpc.allowed.includes(role) ? new RegExp(rpc.invalid_input, 'i') : /restricted|Only|denied|not permitted/i;
      await assert.rejects(() => asUser(rpc.sql, [], id), refusal, `${role} ${rpc.sql}`);
      writes++;
    }
  }
  return {identities:identities.length,direct_mutation_refusals:refused,rpc_role_checks:reads,rpc_input_and_role_checks:writes};
}
