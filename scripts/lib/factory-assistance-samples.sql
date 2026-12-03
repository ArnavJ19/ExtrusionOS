-- Small workflow examples on top of the five-year performance data.
begin;
do $$
begin
  if current_database() <> 'fs_replay' or not exists (
    select 1 from public.companies where id = 'f5000000-0000-4000-8000-000000000001' and name = 'Factory Performance Lab'
  ) then raise exception 'Factory workflow examples require the synthetic fs_replay company'; end if;
end
$$;
set local session_replication_role = replica;

insert into auth.users (id, email)
values ('f5000000-0000-4000-8000-000000000101', 'fixture-history@example.invalid')
on conflict (id) do nothing;
insert into public.app_users (id, company_id, full_name, email, role, is_active, status)
values ('f5000000-0000-4000-8000-000000000101','f5000000-0000-4000-8000-000000000001',
  'Factory Lab Shift Lead','fixture-history@example.invalid','production_manager',true,'active')
on conflict (id) do nothing;

insert into public.foundry_batches (id, company_id, batch_number, production_date, alloy, temper,
  billet_length_mm, billet_diameter_mm, billet_count, furnace_efficiency_percent, furnace_number, batch_sequence, status)
values ('f5000000-0000-4000-8000-000000000040','f5000000-0000-4000-8000-000000000001',
  'LAB-HEAT-062',current_date - 1,'6063','T6',600,178,22,80,'F-02',62,'cast')
on conflict (id) do nothing;
insert into public.foundry_cast_results (company_id, foundry_batch_id, planned_billet_count, good_billet_count,
  rejected_billet_count, measured_good_weight_kg, theoretical_good_weight_kg, charged_kg, melt_loss_kg, recorded_by)
values ('f5000000-0000-4000-8000-000000000001','f5000000-0000-4000-8000-000000000040',
  22,21,1,830,845,1050,187,'f5000000-0000-4000-8000-000000000101')
on conflict (foundry_batch_id) do nothing;

insert into public.die_corrections (id, company_id, die_id, correction_date, correction_reason)
select md5('fs-performance-correction-' || d || '-' || n)::uuid, 'f5000000-0000-4000-8000-000000000001',
  md5('fs-performance-die-' || d)::uuid, current_date - n * 7, 'bearing_issue'
from generate_series(1, 3) d
cross join lateral generate_series(1, case when d = 1 then 24 else 3 end) n
on conflict (id) do nothing;

insert into public.shift_handovers (id, company_id, period_start, period_end, shift_label, summary, note, prepared_by, prepared_by_name)
select 'f5000000-0000-4000-8000-000000000050', 'f5000000-0000-4000-8000-000000000001', now() - interval '9 hours',
  now() - interval '1 hour', 'Press 2 evening shift',
  jsonb_build_object('period_start', now() - interval '9 hours', 'period_end', now() - interval '1 hour',
    'generated_at', now(), 'jobs', '[]'::jsonb, 'jobs_total', 0,
    'downtime', '[]'::jsonb, 'downtime_total', 0, 'exceptions', '[]'::jsonb, 'exceptions_total', 0,
    'quality', '[]'::jsonb, 'quality_total', 0, 'stock_holds_count', 1, 'stock_holds_kg', 42,
    'pending_loads', '[]'::jsonb, 'pending_loads_total', 0),
  'Quality to confirm disposition for the 42 kg inspection sample.', 'f5000000-0000-4000-8000-000000000101', 'Factory Lab Shift Lead'
on conflict (id) do nothing;

update public.orders set billets_short = 8, billet_allocation_status = 'partial'
where id = 'f5000000-0000-4000-8000-000000000010';

set local session_replication_role = origin;
commit;
