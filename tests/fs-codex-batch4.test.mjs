import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { calculateReceiptAllocation } from '../lib/calculations/receipt-allocation.ts';
import { createCashFixture, cIds as i, nid } from '../scripts/lib/autopilot-batch3-fixture.mjs';

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { homeForHubNew, purchaseReceiptWeighingPrefill } = require('../lib/navigation/home-work.ts');

test('FS-133 receipt preview and posting round each allocation once in integer paise', () => {
  assert.deepEqual(calculateReceiptAllocation('10.00', { first: '1.005', second: '2.675', empty: '', tiny: '0.004' }), {
    success: true, received: 10, allocated: 3.69, onAccount: 6.31,
    allocations: [{ invoice_id: 'first', amount: 1.01 }, { invoice_id: 'second', amount: 2.68 }]
  });
  assert.equal(calculateReceiptAllocation('0.30', { first: '.1', second: '0.2' }).onAccount, 0);
  assert.equal(calculateReceiptAllocation('999999999999.99', { first: '999999999999.985' }).onAccount, 0);
  for (const amount of ['0', '1.005', '-1', '1e3', '1000000000000.00', 'Infinity', '']) {
    assert.equal(calculateReceiptAllocation(amount, {}).success, false, amount);
  }
  for (const value of ['-0.01', 'invalid', 'Infinity', '1e-2']) {
    assert.equal(calculateReceiptAllocation('10', { first: value }).success, false, value);
  }
  assert.match(calculateReceiptAllocation('1.00', { first: '.505', second: '.495' }).error, /more than/);
});

test('FS-115 a purchase-receipt weighing keeps the receipt context and the dispatch route remains intact', () => {
  const params = { movement_kind: 'purchase_receipt', purchase_receipt_id: i.order };
  assert.deepEqual(purchaseReceiptWeighingPrefill(params), params);
  assert.equal(homeForHubNew('specialist', 'weigh.open', params, 'owner'), null);
  assert.equal(purchaseReceiptWeighingPrefill({ ...params, dispatch_id: i.order2 }), null);
  assert.equal(purchaseReceiptWeighingPrefill({ ...params, purchase_receipt_id: 'missing' }), null);
  assert.equal(homeForHubNew('specialist', 'weigh.open', { dispatch_id: i.order }, 'owner'), `/dispatches/${i.order}/work?action=specialist%3Aweigh.open`);
});

test('Batch 4 PostgreSQL behavior after the full developer migration chain', { timeout: 300000 }, async t => {
  const f = await createCashFixture();
  const scenario = (name, run) => t.test(name, async () => {
    await f.start();
    try { await run(); } finally { await f.rollback(); }
  });
  const invoke = async (section, company, settings, actor = i.owner) =>
    (await f.asUser('select public.save_company_configuration($1,$2,$3) id', [section, company, settings], actor))[0].id;

  try {
    await scenario('FS-89 company configuration scopes each save, rolls back together and records only keys', async () => {
      const branding = { brand_primary_color: '#027B78', brand_secondary_color: '#232923', pdf_theme: 'minimal_mono', footer_text: 'Synthetic layout footer' };
      const logo = 'https://example.invalid/fs4-logo.png';
      const id = await invoke('branding', { logo_url: logo }, branding, i.admin);
      assert.equal(await invoke('branding', { logo_url: logo }, branding, i.admin), id);
      assert.deepEqual(await f.one('select logo_url from companies where id=$1', [i.company]), { logo_url: logo });

      const controls = { delivery_completion_tolerance_percent: 2.5, metal_receipt_max_kg: 40000, metal_receipt_weighbridge_threshold_kg: 10000 };
      assert.equal(await invoke('controls', {}, controls), id);
      const settings = await f.one('select brand_primary_color, delivery_completion_tolerance_percent from company_settings where id=$1', [id]);
      assert.equal(settings.brand_primary_color, branding.brand_primary_color);
      assert.equal(Number(settings.delivery_completion_tolerance_percent), 2.5);

      await assert.rejects(invoke('branding', {}, branding, i.sales), /Only an active owner or admin/i);
      await assert.rejects(invoke('branding', {}, branding, i.inactive), /Only an active owner or admin/i);
      await assert.rejects(invoke('branding', { id: i.foreignCompany }, branding), /Invalid fields/i);
      await assert.rejects(invoke('controls', {}, { ...controls, metal_receipt_max_kg: 10 }), /Check the delivery tolerance/i);
      await assert.rejects(invoke('branding', { logo_url: null }, { ...branding, brand_primary_color: 'orange' }), /Check the branding/i);

      await f.db.exec(`create function private.fs4_test_save_failure() returns trigger language plpgsql as $$
        begin raise exception 'Synthetic settings failure after the company update'; end $$;
        create trigger fs4_test_save_failure before update on public.company_settings
        for each row execute function private.fs4_test_save_failure();`);
      await assert.rejects(invoke('branding', { logo_url: null }, { ...branding, footer_text: 'This write must roll back' }), /Synthetic settings failure/i);
      const row = await f.one('select c.logo_url,s.footer_text from companies c join company_settings s on s.company_id=c.id where c.id=$1', [i.company]);
      assert.deepEqual(row, { logo_url: logo, footer_text: branding.footer_text });
      const audit = (await f.db.query("select actor_id, metadata_json from audit_logs where entity_id=$1 and action='company_configuration_saved'", [i.company])).rows;
      assert.equal(audit.length, 2);
      assert.equal(audit.find(row => row.metadata_json.section === 'branding').actor_id, i.admin);
      assert.equal(audit.some(row => JSON.stringify(row.metadata_json).includes(branding.footer_text)), false);
      await assert.rejects(f.asUser('update companies set logo_url=null where id=$1', [i.company], i.owner), /permission denied/i);
    });

    await scenario('FS-08 posted inventory units stay fixed and paginated movement evidence belongs to the item', async () => {
      const item = nid(99410);
      await f.raw("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock) values($1,$2,'FS4-LEDGER','Synthetic goods','packing_material','meter',10)", [item, i.company]);
      const directAdjustment = () => f.asUser("select public.post_inventory_adjustment($1,'out',2.345,'Synthetic verification of physical count')", [item], i.inventory);
      const { requiresReview } = await f.one('select to_regprocedure(\'public.ap_stock(text,jsonb)\') is not null "requiresReview"');
      if (requiresReview) {
        await assert.rejects(directAdjustment, /correction needs another person/i);
        const request = {
          request_id: nid(99412), item_id: item, direction: 'out', quantity: 2.345, expected_stock: 10,
          reason: 'Synthetic verification of physical count'
        };
        const decision = { id: request.request_id, decision: 'approve', reason: 'Synthetic second-person review of physical count' };
        const pending = (await f.asUser("select public.ap_stock('request_adjustment',$1) result", [request], i.inventory))[0].result;
        assert.equal(pending.status, 'requested');
        await assert.rejects(f.asUser("select public.ap_stock('decide_adjustment',$1)", [decision], i.inventory), /Another person must decide/i);
        const posted = (await f.asUser("select public.ap_stock('decide_adjustment',$1) result", [decision], i.admin))[0].result;
        assert.equal(posted.status, 'posted');
      } else {
        await directAdjustment();
      }
      await assert.rejects(f.raw("update inventory_items set unit='kg' where id=$1", [item]), /Retain its base unit/i);
      await f.raw("update inventory_items set item_name='Synthetic goods revised' where id=$1", [item]);
      const review = (await f.asUser('select public.get_stock_ledger_entries($1,1) result', [item], i.inventory))[0].result;
      assert.equal(review.total, 2);
      assert.deepEqual(review.rows.map(row => row.quantity).sort(), ['-2.345', '10.000']);
      assert.ok(review.rows.every(row => row.unit === 'meter' && row.source_movement_id));
      assert.equal((await f.asUser('select public.get_stock_ledger_entries($1,1) result', [item], i.foreign))[0].result, null);
      await assert.rejects(f.asUser('select public.get_stock_ledger_entries($1,1)', [item], i.sales), /restricted/i);
      await assert.rejects(f.asUser('select public.get_stock_ledger_entries($1,0)', [item], i.owner), /Invalid stock movement page/i);

      const unused = nid(99411);
      await f.raw("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit) values($1,$2,'FS4-UNUSED','Synthetic unused','packing_material','meter')", [unused, i.company]);
      await f.raw("update inventory_items set unit='kg' where id=$1", [unused]);
      assert.equal((await f.asUser('select public.get_stock_ledger_entries($1,1) result', [unused], i.owner))[0].result.account_captured, false);
    });

    await scenario('FS-06 access snapshot distinguishes expired invitations and binds the quarter', async () => {
      await f.asUser('select public.ensure_staff_default_roles()', [], i.owner);
      const role = await f.one("select id from roles where company_id=$1 and role_key='sales'", [i.company]);
      await f.seed(`insert into invitations(id,company_id,role_id,full_name,email,token_hash,invited_by,expires_at)
        values($1,$3,$4,'Current invite','current@fs4.invalid',$5,$6,now()+interval '1 day'),
              ($2,$3,$4,'Expired invite','expired@fs4.invalid',$7,$6,now()-interval '1 day')`,
      [nid(99415), nid(99416), i.company, role.id, 'f'.repeat(64), i.owner, 'a'.repeat(64)]);
      const review = (await f.asUser('select public.get_staff_access_review() result', [], i.owner))[0].result;
      assert.equal(review.snapshot.quarter_start, review.quarter_start);
      assert.equal(review.snapshot.pending_invitations.find(inv => inv.id === nid(99415)).redeemable, true);
      assert.equal(review.snapshot.pending_invitations.find(inv => inv.id === nid(99416)).redeemable, false);
      await f.asUser('select public.sign_staff_access_review($1,$2,$3)', [nid(99417), review.hash, 'Owner reviewed the synthetic invitations'], i.owner);
      const page = (await f.asUser('select public.get_staff_access_review_page(1) result', [], i.owner))[0].result;
      assert.equal(page.latest.quarter_start, page.quarter_start);
      assert.equal(page.latest.snapshot_hash, review.hash);
      await assert.rejects(f.asUser('select public.get_staff_access_review_page(1)', [], i.admin), /Only an owner/i);
    });

    await scenario('FS-116 unresolved legacy links paginate in company scope without changing records', async () => {
      for (let n = 0; n < 12; n++) {
        await f.seed('insert into die_health_metrics(id,company_id,die_id,total_output_kg) values($1,$2,$3,123)',
          [nid(99430 + n), i.company, nid(99450 + n)]);
      }
      const read = async (page, actor = i.owner) =>
        (await f.asUser("select public.get_fs_reference_orphans('fs_die_health_die_fk',$1) result", [page], actor))[0].result;
      const first = await read(1);
      const second = await read(2);
      assert.equal(first.total, 12);
      assert.equal(first.rows.length, 10);
      assert.deepEqual(second.rows.map(row => row.id), [nid(99440), nid(99441)]);
      assert.equal(second.rows[1].missing_parent_id, nid(99461));
      assert.equal((await read(1, i.foreign)).total, 0);
      await assert.rejects(read(1, i.sales), /restricted/i);
      await assert.rejects(f.asUser("select public.get_fs_reference_orphans('unregistered_target',1)", [], i.owner), /Unknown structural reference/i);
      assert.equal(Number((await f.one('select total_output_kg from die_health_metrics where id=$1', [nid(99441)])).total_output_kg), 123);
    });
  } finally { await f.close(); }
});
