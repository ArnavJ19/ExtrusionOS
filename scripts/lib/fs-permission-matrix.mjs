import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
export const fsPermissionMatrix=JSON.parse(readFileSync(new URL('../../tests/fixtures/fs-permission-matrix.json',import.meta.url),'utf8'));
export function fsProtectedRelation(table) {
  return table === 'billet_batches' ? 'private.billet_batches' : `public.${table}`;
}

const literal = value => `'${value.replaceAll("'", "''")}'`;

// Run each block as authenticated. Only SQLSTATE 42501 counts as an authorization refusal.
export function buildFsRoleChecks({ actor, columns, companyWithRows }) {
  const { role, active = true } = actor;
  const allowed = roles => active && roles.includes(role);
  const denied = (statement, label) => `begin execute ${literal(statement)};
    raise exception '%', ${literal(`Unexpectedly allowed for ${role}: ${label}`)};
    exception when insufficient_privilege then null; end;`;
  const checks = [];
  const counts = { direct_mutation_refusals: 0, rpc_role_checks: 0, rpc_input_and_role_checks: 0, row_visibility_checks: 0 };

  for (const [table, operations] of Object.entries(fsPermissionMatrix.direct_mutations)) {
    const relation = fsProtectedRelation(table);
    const column = columns.get(table);
    assert.match(column, /^[a-z_][a-z0-9_]*$/);
    const statements = {
      insert: `insert into ${relation} default values`,
      update: `update ${relation} set ${column}=${column} where false`,
      delete: `delete from ${relation} where false`,
    };
    for (const operation of operations) {
      checks.push(denied(statements[operation], `${operation} ${table}`));
      counts.direct_mutation_refusals++;
    }
  }
  for (const rpc of fsPermissionMatrix.rpc_reads) {
    checks.push(allowed(rpc.allowed) ? `execute ${literal(rpc.sql)};` : denied(rpc.sql, rpc.sql));
    counts.rpc_role_checks++;
  }
  for (const rpc of fsPermissionMatrix.rpc_write_boundaries) {
    checks.push(allowed(rpc.allowed)
      ? `begin execute ${literal(rpc.sql)}; raise exception 'Invalid input was allowed'; exception when others then
          if position(${literal(rpc.invalid_input)} in lower(sqlerrm))=0 then raise; end if; end;`
      : denied(rpc.sql, rpc.sql));
    counts.rpc_input_and_role_checks++;
  }
  if (companyWithRows) {
    for (const [table, roles] of Object.entries(fsPermissionMatrix.reads)) {
      const expected = allowed(roles) && actor.company === companyWithRows;
      checks.push(`if exists(select 1 from public.${table} where company_id=${literal(companyWithRows)}) is distinct from ${expected}
        then raise exception '%', ${literal(`Incorrect row visibility for ${role}: ${table}`)}; end if;`);
      counts.row_visibility_checks++;
    }
  }
  return { sql: `do $matrix$ begin\n${checks.join('\n')}\nend $matrix$`, counts };
}
