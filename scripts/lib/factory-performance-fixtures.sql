-- Disposable, five-year performance fixture for the complete migration replay.
-- Settings are supplied by the local runner. Every company and actor here is synthetic.
begin;

do $$
begin
  if current_database() <> 'fs_replay' or to_regclass('public.factory_assistant_interactions') is null then
    raise exception 'Factory performance fixtures require the isolated fs_replay database';
  end if;
end
$$;

-- Restore fabricated historical snapshots without firing live workflow or notification triggers.
set local session_replication_role = replica;
insert into public.companies (id, name)
values ('f5000000-0000-4000-8000-000000000001', 'Factory Performance Lab'),
       ('f5000000-0000-4000-8000-000000000002', 'Second Synthetic Factory');

insert into public.feature_flags (company_id, module_name, is_enabled)
select company, module, true
from unnest(array['f5000000-0000-4000-8000-000000000001','f5000000-0000-4000-8000-000000000002']::uuid[]) company
cross join unnest(array['ai_assistant','document_intelligence','report_builder','systems_configurator']) module
on conflict (company_id, module_name) do update set is_enabled = excluded.is_enabled;

insert into public.customers (id, company_id, customer_name, company_name, is_active)
select md5('fs-performance-customer-' || i)::uuid, 'f5000000-0000-4000-8000-000000000001',
  case when i = 1 then 'Western Window Systems' else 'Fabricator ' || lpad(i::text, 3, '0') end,
  case when i = 1 then 'Western Window Systems' else 'Fabricator ' || lpad(i::text, 3, '0') end, true
from generate_series(1, 240) i;
insert into public.customers (id, company_id, customer_name, is_active)
values ('f5000000-0000-4000-8000-000000000003','f5000000-0000-4000-8000-000000000002','Private tenant test customer',true);

insert into public.aluminium_profiles (id, company_id, profile_code, profile_name, section_weight_kg_per_m, alloy, temper, is_active)
select md5('fs-performance-profile-' || i)::uuid, 'f5000000-0000-4000-8000-000000000001',
  'PR-' || lpad(i::text, 4, '0'), case when i = 1 then 'Sliding window interlock' else 'Extrusion section ' || i end,
  0.55 + (i % 42) * 0.09, case when i % 5 = 0 then '6063' else '6061' end, 'T6', true
from generate_series(1, 180) i;

insert into public.dies (id, company_id, die_number, profile_id, total_runs, last_used_date)
select md5('fs-performance-die-' || i)::uuid, 'f5000000-0000-4000-8000-000000000001',
  'DIE-' || (213 + i), md5('fs-performance-profile-' || case when i <= 3 then 1 else i - 2 end)::uuid,
  100 + i, current_date - (i % 40)
from generate_series(1, 160) i;
insert into public.die_health_metrics (company_id, die_id, correction_count)
select 'f5000000-0000-4000-8000-000000000001', md5('fs-performance-die-' || i)::uuid,
  case when i = 1 then 24 else 3 end
from generate_series(1, 3) i;

create temporary table factory_fixture_orders on commit drop as
select i, md5('fs-performance-order-' || i)::uuid as id,
  md5('fs-performance-customer-' || (1 + (i - 1) % 240))::uuid as customer_id,
  ((current_date - interval '5 years')::date + (i % 1825))::date as booked
from generate_series(1, 24000) i;

insert into public.orders (id, company_id, order_number, customer_id, order_date, expected_dispatch_date,
  priority, current_stage, order_value, requested_weight_kg, manufacturing_weight_kg, created_at)
select id, 'f5000000-0000-4000-8000-000000000001', 'LAB-ORD-' || lpad(i::text, 6, '0'), customer_id,
  booked, booked + 14 + i % 20, case when i % 9 = 0 then 'high' else 'normal' end,
  case when booked < current_date - 45 then 'closed' when i % 3 = 0 then 'packing'
    when i % 3 = 1 then 'finishing' else 'extrusion_planned' end,
  42000 + i % 500 * 7200, 1000 + i % 2200, 1000 + i % 2200, booked::timestamptz
from factory_fixture_orders;

insert into public.orders (id, company_id, order_number, customer_id, order_date, expected_dispatch_date, priority, current_stage, order_value, manufacturing_weight_kg)
values ('f5000000-0000-4000-8000-000000000010','f5000000-0000-4000-8000-000000000001',
  'LAB-ORD-PRIORITY',md5('fs-performance-customer-1')::uuid,current_date - 55,current_date - 38,'urgent','extrusion_planned',184000,1200),
 ('f5000000-0000-4000-8000-000000000020','f5000000-0000-4000-8000-000000000002',
  'HIDDEN-OTHER-FACTORY','f5000000-0000-4000-8000-000000000003',current_date - 52,current_date - 37,'high','packing',250000,1500);

insert into public.production_jobs (id, company_id, order_id, profile_id, job_number, die_id, planned_date, status,
  planned_quantity_kg, actual_quantity_kg, input_billet_weight, output_good_weight, created_at)
select md5('fs-performance-job-' || i)::uuid, 'f5000000-0000-4000-8000-000000000001', id,
  md5('fs-performance-profile-' || (2 + i % 179))::uuid, 'LAB-JOB-' || lpad(i::text, 6, '0'), null,
  booked + 2, 'completed', 880 + i % 180, 760 + i % 180, 1000 + i % 180, 760 + i % 180, (booked + 2)::timestamptz
from factory_fixture_orders;

insert into public.production_jobs (id, company_id, order_id, profile_id, job_number, die_id, planned_date, status,
  planned_quantity_kg, actual_quantity_kg, input_billet_weight, output_good_weight, created_at)
select md5('fs-performance-recovery-' || i)::uuid, 'f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000010',
  md5('fs-performance-profile-1')::uuid, 'LAB-JOB-DIE214-' || i, md5('fs-performance-die-1')::uuid,
  current_date - i + 1, 'completed', 820, case when i = 1 then 605 else 820 end, 1000,
  case when i = 1 then 605 else 820 end, (current_date - i + 1)::timestamptz
from generate_series(1, 5) i;

insert into public.quotes (company_id, quote_number, customer_id, quote_date, valid_until, status, grand_total, created_at)
select 'f5000000-0000-4000-8000-000000000001', 'LAB-QUO-' || lpad(i::text, 5, '0'), customer_id,
  booked - 12, booked + 2, 'draft', 72000 + i % 600 * 1100, (booked - 12)::timestamptz
from factory_fixture_orders where i <= 16000;

insert into public.invoices (company_id, customer_id, order_id, invoice_number, invoice_date, due_date,
  subtotal, tax_total, grand_total, amount_paid, status, paid_date, created_at)
select 'f5000000-0000-4000-8000-000000000001', customer_id, id, 'LAB-INV-' || lpad(i::text, 5, '0'),
  booked + 18, booked + 48, 100000, 18000, 118000,
  case when booked < current_date - 75 then 118000 else 0 end,
  case when booked < current_date - 75 then 'paid' else 'sent' end,
  case when booked < current_date - 75 then booked + 46 + i % 12 end, (booked + 18)::timestamptz
from factory_fixture_orders where i % 2 = 0 and booked <= current_date - 18;

insert into public.invoices (company_id, customer_id, invoice_number, invoice_date, due_date,
  subtotal, tax_total, grand_total, amount_paid, status, paid_date)
select 'f5000000-0000-4000-8000-000000000001', md5('fs-performance-customer-1')::uuid,
  'LAB-INV-TERMS-' || i, current_date - 36 - i * 4, current_date - 18 - i * 4, 100000, 18000, 118000,
  118000, 'paid', current_date - 18 - i * 4 + case when i <= 3 then 16 else 0 end
from generate_series(1, 6) i;

insert into public.quality_inspections (id, company_id, production_job_id, profile_id, batch_number, inspection_date, quantity_checked_kg,
  dimensional_variance, surface_finish_ok, status)
values ('f5000000-0000-4000-8000-000000000030','f5000000-0000-4000-8000-000000000001',
  md5('fs-performance-recovery-1')::uuid,md5('fs-performance-profile-1')::uuid,'LAB-QC-084',now(),42,
  'Flange exceeds drawing tolerance by 0.24 mm',false,'rejected');

insert into public.inventory_items (id, company_id, item_code, item_name, item_category, unit, current_stock)
select md5('fs-performance-stock-' || i)::uuid, 'f5000000-0000-4000-8000-000000000001',
  'LAB-MAT-' || lpad(i::text, 4, '0'), 'Extrusion stock item ' || i, 'billets', 'kg', 600
from generate_series(1, 800) i;
insert into public.stock_ledger_accounts (company_id, inventory_item_id, unit, observed_opening_quantity)
select company_id, id, unit, 0 from public.inventory_items where company_id = 'f5000000-0000-4000-8000-000000000001'
on conflict (company_id, inventory_item_id) do nothing;

-- Import already closed historical events in bulk, then reconstruct the same ledger as the original stock migration.
insert into public.inventory_movements (company_id, inventory_item_id, movement_type, quantity, unit, movement_date, created_at)
select 'f5000000-0000-4000-8000-000000000001', md5('fs-performance-stock-' || (1 + i % 800))::uuid,
  case when i / 800 % 2 = 0 then 'purchase_in' else 'production_issue' end,
  case when i / 800 % 2 = 0 then 92 else 88 end, 'kg',
  (current_date - interval '5 years')::date + (i / 800 * 6), ((current_date - interval '5 years')::date + (i / 800 * 6))::timestamptz
from generate_series(0, 239999) i;

insert into public.stock_movements (company_id, account_id, source_movement_id, quantity, unit,
  movement_type, occurred_on, recorded_at)
select m.company_id, a.id, m.id, private.fs_inventory_delta(m.movement_type, m.quantity), m.unit,
  m.movement_type, m.movement_date, m.created_at
from public.inventory_movements m join public.stock_ledger_accounts a
  on (a.company_id, a.inventory_item_id) = (m.company_id, m.inventory_item_id)
where m.company_id = 'f5000000-0000-4000-8000-000000000001';

do $$
begin
  if (select count(*) from public.stock_movements where company_id = 'f5000000-0000-4000-8000-000000000001') <> 240000
    or exists (
      select 1 from public.stock_ledger_accounts a join public.inventory_items i on i.id = a.inventory_item_id
      join public.stock_movements m on m.account_id = a.id
      where a.company_id = 'f5000000-0000-4000-8000-000000000001'
      group by a.id, i.id having a.observed_opening_quantity + sum(m.quantity) <> i.current_stock
    )
  then raise exception 'Synthetic historical stock failed its reconciliation'; end if;
end
$$;

insert into public.audit_logs_enterprise (company_id, timestamp, action_type, module_name, entity_type, entity_id, change_summary)
select 'f5000000-0000-4000-8000-000000000001', booked::timestamptz + make_interval(hours => h),
  'synthetic.record_reviewed', 'orders', 'order', id, 'Generated five-year load-test record'
from factory_fixture_orders cross join generate_series(1, 10) h;

set local session_replication_role = origin;
commit;

analyze public.orders;
analyze public.production_jobs;
analyze public.quotes;
analyze public.invoices;
analyze public.stock_movements;
analyze public.audit_logs_enterprise;
