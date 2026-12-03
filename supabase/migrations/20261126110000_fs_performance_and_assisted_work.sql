begin;

create index if not exists orders_company_open_dispatch_due_idx
  on public.orders (company_id, expected_dispatch_date, id)
  where deleted_at is null and current_stage not in ('dispatched','delivered','payment_pending','closed','cancelled');

create index if not exists orders_company_record_page_idx
  on public.orders (company_id, created_at desc, id desc);

create index if not exists production_jobs_company_die_recovery_idx
  on public.production_jobs (company_id, die_id, planned_date desc, id)
  where status = 'completed' and input_billet_weight > 0 and output_good_weight > 0;

create index if not exists production_jobs_company_profile_recovery_idx
  on public.production_jobs (company_id, profile_id, planned_date desc, id)
  where status = 'completed' and input_billet_weight > 0 and output_good_weight > 0;

create or replace function public.get_order_overview(p_today date)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with visible as materialized (
    select current_stage, priority, order_date, expected_dispatch_date, order_value, manufacturing_weight_kg,
      current_stage not in ('dispatched','delivered','payment_pending','closed','cancelled') as active
    from public.orders_authorized
    where deleted_at is null
  ),
  summary as (
    select count(*) filter (where active) as active,
      coalesce(sum(order_value) filter (where active), 0) as value,
      count(*) filter (where active and expected_dispatch_date < p_today) as delayed,
      coalesce(round(avg(greatest(0, expected_dispatch_date - order_date))
        filter (where active and order_date is not null and expected_dispatch_date is not null)), 0) as average_days,
      count(*) filter (where active and priority in ('urgent','high')) as high_priority,
      count(*) filter (where active and manufacturing_weight_kg > 0 and manufacturing_weight_kg < 700) as below_minimum,
      count(*) filter (where order_date >= date_trunc('month', p_today::timestamp)::date and current_stage <> 'cancelled') as monthly,
      array[
        count(*) filter (where order_value >= 0 and order_value < 100000),
        count(*) filter (where order_value >= 100000 and order_value < 500000),
        count(*) filter (where order_value >= 500000 and order_value < 1500000),
        count(*) filter (where order_value >= 1500000 and order_value < 5000000),
        count(*) filter (where order_value >= 5000000)
      ] as value_bands
    from visible
  ),
  stages as (select current_stage as status, count(*) as count from visible group by current_stage),
  priorities as (select priority, count(*) as count from visible where active group by priority),
  trend as (
    select order_date as date, sum(order_value) as value
    from visible where order_value is not null and current_stage <> 'cancelled'
      and order_date >= (p_today - interval '5 years')::date and order_date <= p_today
    group by order_date
  )
  select to_jsonb(summary) || jsonb_build_object(
    'stages', coalesce((select jsonb_agg(to_jsonb(stages) order by status) from stages), '[]'::jsonb),
    'priorities', coalesce((select jsonb_agg(jsonb_build_object('status', priority, 'count', count)
       order by array_position(array['urgent','high','normal','low'], priority)) from priorities), '[]'::jsonb),
    'trend', coalesce((select jsonb_agg(to_jsonb(trend) order by date) from trend), '[]'::jsonb))
  from summary;
$$;

revoke execute on function public.get_order_overview(date) from public, anon;
grant execute on function public.get_order_overview(date) to authenticated;

create or replace function public.get_factory_die_recovery(p_die uuid, p_from date, p_until date)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with measured as materialized (
    select id, job_number, planned_date, input_billet_weight, output_good_weight
    from public.production_jobs_authorized
    where die_id = p_die and planned_date >= p_from and planned_date < p_until
      and p_until - p_from between 1 and 93
      and status = 'completed' and input_billet_weight > 0 and output_good_weight > 0
  )
  select jsonb_build_object('jobs_count', count(*), 'input_kg', coalesce(sum(input_billet_weight), 0),
    'output_kg', coalesce(sum(output_good_weight), 0), 'jobs', coalesce((
      select jsonb_agg(to_jsonb(recent) order by planned_date desc, id desc)
      from (select * from measured order by planned_date desc, id desc limit 10) recent
    ), '[]'::jsonb))
  from measured;
$$;
revoke execute on function public.get_factory_die_recovery(uuid, date, date) from public, anon;
grant execute on function public.get_factory_die_recovery(uuid, date, date) to authenticated;

create table public.factory_assistant_interactions (
  company_id uuid not null references public.companies(id),
  user_id uuid not null references public.app_users(id),
  request_id uuid not null,
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  mode text not null check (mode in ('ask','signals','draft','intake','drawing')),
  provider text not null check (provider in ('local','nvidia')),
  status text not null check (status in ('completed','failed')),
  prompt text not null check (octet_length(prompt) <= 96000),
  result jsonb not null check (octet_length(result::text) <= 262144),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id, request_id)
);

alter table public.factory_assistant_interactions enable row level security;
revoke all on public.factory_assistant_interactions from public, anon, authenticated, service_role;
grant select, insert on public.factory_assistant_interactions to service_role;
create index factory_assistant_interactions_company_created_idx
  on public.factory_assistant_interactions (company_id, created_at desc);

commit;
