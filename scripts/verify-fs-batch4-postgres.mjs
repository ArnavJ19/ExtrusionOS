import assert from 'node:assert/strict';

const company = 'f5170000-0000-4000-8000-000000000001';
const owner = 'f5200000-0000-4000-8000-000000000010';
const stockItem = 'f5240000-0000-4000-8000-000000000001';
const asOwner = `set local request.jwt.claim.sub = '${owner}'; set local request.jwt.claim.role = 'authenticated'; set local role authenticated;`;

async function until(check, message) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw Error(message);
}

export async function verifyFsBatch4Postgres(pg) {
  const { sql, session } = pg;
  assert.equal(sql(`select name from companies where id='${company}'`), 'FS native synthetic factory');
  assert.equal(sql(`select role from app_users where id='${owner}' and company_id='${company}'`), 'owner');
  const waiters = marker => Number(sql(`select count(distinct pid) from pg_stat_activity
    where datname=current_database() and wait_event_type='Lock' and query like '%${marker}%'`));

  const settingsGate = session();
  const saves = [session(), session()];
  const saving = Promise.allSettled(saves.map(call => call.completed));
  try {
    settingsGate.child.stdin.write(`begin; select id from companies where id = '${company}' for update;\n\\echo FS4_COMPANY_LOCKED\n`);
    await until(() => settingsGate.output().includes('FS4_COMPANY_LOCKED'), 'Settings concurrency gate did not open');
    for (const call of saves) {
      call.child.stdin.end(`begin; ${asOwner}
        select public.save_company_configuration('branding', '{}',
          '{"brand_primary_color":"#027B78","brand_secondary_color":"#232923","pdf_theme":"minimal_mono","footer_text":"FS4_NATIVE_CONCURRENT"}');
        commit;`);
    }
    await until(() => waiters('FS4_NATIVE_CONCURRENT') === 2, 'Expected two distinct settings backends waiting for the company');
  } finally {
    for (const call of saves) if (!call.child.stdin.writableEnded) call.child.stdin.end('\\q\n');
    settingsGate.child.stdin.end('rollback;\n\\q\n');
    await settingsGate.completed;
  }
  const results = await saving;
  assert.ok(results.every(result => result.status === 'fulfilled'), JSON.stringify(results));
  assert.equal(results[0].value, results[1].value);
  assert.equal(sql(`select footer_text from company_settings where company_id='${company}'`), 'FS4_NATIVE_CONCURRENT');
  assert.equal(sql(`select count(*) from audit_logs where entity_id='${company}' and action='company_configuration_saved'`), '1');

  sql(`insert into inventory_items(id,company_id,item_code,item_name,item_category,unit)
    values('${stockItem}','${company}','FS4-NATIVE-UNIT','Synthetic unit race','packing_material','meter')`);
  // Since 20261206120000 a correction above the company threshold (default 0) needs independent approval.
  // This check is about the base-unit race, so the fixture sets a threshold the 1.250 posting stays within.
  sql(`insert into stock_adjustment_policies(company_id,threshold,reason,updated_by)
    values('${company}',5,'SYNTHETIC native unit-race fixture','${owner}')
    on conflict (company_id) do update set threshold=excluded.threshold`);
  const posting = session();
  const editing = session();
  const edited = editing.completed.then(
    () => ({ success: true }),
    error => ({ success: false, error })
  );
  try {
    posting.child.stdin.write(`begin; ${asOwner}
      select public.post_inventory_adjustment('${stockItem}','in',1.250,'SYNTHETIC receipt for unit race');\n\\echo FS4_STOCK_POSTED\n`);
    await until(() => posting.output().includes('FS4_STOCK_POSTED'), 'Stock posting did not reach the transaction barrier');
    editing.child.stdin.end(`begin; ${asOwner}
      update inventory_items set unit='kg' where id='${stockItem}' /* FS4_UNIT_EDIT */;
      commit;`);
    await until(() => waiters('FS4_UNIT_EDIT') === 1, 'Unit edit should wait for the concurrent posting');
  } finally {
    if (!editing.child.stdin.writableEnded) editing.child.stdin.end('\\q\n');
    posting.child.stdin.end('commit;\n\\q\n');
    await posting.completed;
  }
  const outcome = await edited;
  assert.equal(outcome.success, false);
  assert.match(outcome.error.message, /Retain its base unit/);
  assert.equal(sql(`select i.unit || ':' || sum(m.quantity)::text
    from inventory_items i join stock_ledger_accounts a on (a.company_id,a.inventory_item_id)=(i.company_id,i.id)
    join stock_movements m on (m.company_id,m.account_id)=(a.company_id,a.id)
    where i.id='${stockItem}' group by i.unit`), 'meter:1.250');
  console.log(JSON.stringify({ fs_batch: 4, simultaneous_settings_saves: 2, settings_audits: 1, unit_edit_after_posting_refused: true }));
}
