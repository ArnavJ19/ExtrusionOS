begin;
set local lock_timeout='5s';

create function public.get_customer_metal_return_jobs(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare a record; result jsonb;
begin
  select * into a from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager']);
  select coalesce(jsonb_agg(to_jsonb(x) order by x.label),'[]') into result from (
    select j.id,j.job_number||' · '||o.order_number label
    from public.production_jobs j join public.orders o on (o.company_id,o.id)=(j.company_id,j.order_id)
    where j.company_id=a.company_id and o.customer_id=p_customer and
      (select coalesce(sum(quantity_kg),0) from public.toll_movements where (company_id,customer_id,production_job_id)=(a.company_id,p_customer,j.id)
        and kind='output' and status='active')>
      (select coalesce(sum(quantity_kg),0) from public.toll_profile_returns where (company_id,customer_id,production_job_id)=(a.company_id,p_customer,j.id))
    order by j.created_at desc,j.id limit 100
  ) x;
  return result;
end $$;

create function private.fs_physical_billet_released(b public.foundry_billets) returns boolean
language sql stable set search_path=pg_catalog as $$
  select not exists (
    select 1 from public.billet_lot_identity_links l join public.billet_batches old on (old.company_id,old.id)=(l.company_id,l.legacy_billet_batch_id)
    left join lateral (select r.status,r.decision from public.lab_requests r where (r.company_id,r.billet_batch_id)=(l.company_id,l.legacy_billet_batch_id)
      and r.status<>'cancelled' order by r.created_at desc,r.id desc limit 1) lab on true
    where l.company_id=b.company_id and (l.foundry_batch_id=b.foundry_batch_id or l.outsourced_batch_id=b.outsourced_batch_id)
      and (old.status is distinct from 'available' or (lab.status is not null and (lab.status<>'reviewed' or lab.decision is distinct from 'release')))
  )
$$;

create or replace function private.fs_press_billet_free(p_company uuid,p_alloy text,p_diameter numeric)
returns numeric language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select sum(b.available_weight_kg) from public.billet_batches b
    where b.company_id=p_company and b.status='available' and upper(btrim(b.alloy))=p_alloy and abs(b.diameter_mm-p_diameter*25.4)<=1
      and not exists(select 1 from public.billet_lot_identity_links l where (l.company_id,l.legacy_billet_batch_id)=(b.company_id,b.id))),0)
  +coalesce((select sum(coalesce(b.measured_weight_kg,b.weight_kg)) from public.foundry_billets b
    where b.company_id=p_company and b.status='cast' and b.order_id is null and b.production_job_id is null
      and upper(btrim(b.alloy))=p_alloy and abs(b.billet_diameter_mm-p_diameter*25.4)<=1 and private.fs_physical_billet_released(b)),0)
$$;

create table private.stock_clearance_rates (
  company_id uuid not null, profile_id uuid not null, rate_per_kg numeric(14,2) not null check(rate_per_kg>0),
  approved_by uuid not null, approved_at timestamptz not null default clock_timestamp(), evidence text not null,
  primary key(company_id,profile_id),foreign key(company_id,profile_id) references public.aluminium_profiles(company_id,id),
  foreign key(company_id,approved_by) references public.app_users(company_id,id)
);
alter table private.stock_clearance_rates enable row level security;
revoke all on private.stock_clearance_rates from public,anon,authenticated,service_role;

create function public.set_stock_clearance_rate(p_profile uuid,p_rate numeric,p_evidence text) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare a record;
begin
  select * into a from private.ap_ctx(array['owner','admin']);
  if p_rate is null or p_rate<=0 or p_rate>1000000 or p_rate<>round(p_rate,2) or length(btrim(coalesce(p_evidence,''))) not between 8 and 240
    or not exists(select 1 from public.aluminium_profiles p where (p.company_id,p.id)=(a.company_id,p_profile) and p.is_active) then
    raise exception 'Choose an active profile and approve a rate per actual kg with evidence' using errcode='22023';
  end if;
  insert into private.stock_clearance_rates(company_id,profile_id,rate_per_kg,approved_by,evidence)
  values(a.company_id,p_profile,p_rate,a.actor_id,btrim(p_evidence))
  on conflict(company_id,profile_id) do update set rate_per_kg=excluded.rate_per_kg,approved_by=excluded.approved_by,
    approved_at=clock_timestamp(),evidence=excluded.evidence;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values(a.company_id,a.actor_id,'stock_clearance_rate_approved','aluminium_profile',p_profile,jsonb_build_object('rate_per_kg',p_rate,'evidence',btrim(p_evidence)));
  return p_profile;
end $$;

create view private.fs_stock_clearance_candidates with (security_invoker=true) as
select b.company_id,b.id,b.profile_code,b.profile_name,b.finish,b.temper,b.piece_length_m,b.age_days,
  (s.balance#>>'{available,pieces}')::integer pieces,(s.balance#>>'{available,weight_kg}')::numeric actual_kg,
  r.rate_per_kg,(b.origin_type='cutting_remnant') short_length
from private.fs_stock_bundles b
left join private.stock_clearance_rates r on (r.company_id,r.profile_id)=(b.company_id,b.profile_id)
join lateral (select private.profile_stock_balance(b.company_id,b.id) balance) s on true
where (b.origin_type='cutting_remnant' or b.age_days>180) and b.status in ('available','reserved') and b.qc_status in ('released','not_required')
  and (s.balance#>>'{available,pieces}')::numeric>=1 and (s.balance#>>'{available,weight_kg}')::numeric>0
  and not exists (select 1 from public.stock_transfer_lines t where (t.company_id,t.batch_id)=(b.company_id,b.id) and t.state in ('requested','in_transit'))
union all
select m.company_id,m.id,p.profile_code,p.profile_name,m.finish,m.temper,m.length_mm/1000.0,
  greatest(0,private.business_today()-(m.created_at at time zone 'Asia/Kolkata')::date),
  (m.pieces-coalesce(a.reserved,0))::integer,round((m.pieces-coalesce(a.reserved,0))*m.weight_per_piece_kg,3),r.rate_per_kg,true
from public.remnant_lots m join public.aluminium_profiles p on (p.company_id,p.id)=(m.company_id,m.profile_id)
left join private.stock_clearance_rates r on (r.company_id,r.profile_id)=(m.company_id,m.profile_id)
left join lateral (select sum(pieces) reserved from public.remnant_allocations where (company_id,lot_id)=(m.company_id,m.id) and status='reserved') a on true
where m.status='available' and m.condition='good' and m.pieces>coalesce(a.reserved,0);

create function public.get_short_length_market(p_page integer default 1,p_search text default '') returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare company uuid:=private.get_current_user_company_id(); dealer uuid:=private.get_current_user_dealer_id();
  actor_role text:=private.get_current_user_role(); total integer; rows jsonb;
begin
  if company is null or auth.uid() is null or actor_role is null
    or (dealer is null and actor_role not in ('owner','admin','sales_manager','sales','inventory_manager','factory_manager','production_manager','accounts'))
    or (dealer is not null and actor_role not in ('dealer_admin','dealer_staff')) then
    raise exception 'Short lengths require sales, stock or dealer access' using errcode='42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search)>100 then raise exception 'Invalid market filter' using errcode='22023'; end if;
  with candidates as materialized (
    select id,profile_code,profile_name,finish,temper,piece_length_m,age_days,pieces,actual_kg,rate_per_kg,short_length
    from private.fs_stock_clearance_candidates where company_id=company and (dealer is null or (short_length and rate_per_kg is not null))
      and position(lower(p_search) in lower(concat_ws(' ',profile_code,profile_name,finish,temper,piece_length_m)))>0
  )
  select (select count(*) from candidates),coalesce((select jsonb_agg(to_jsonb(x)) from (
    select * from candidates order by short_length desc,age_days desc,profile_code,id limit 10 offset (p_page-1)*10
  ) x),'[]') into total,rows;
  return jsonb_build_object('total',total,'rows',rows);
end $$;

create function private.fs_stock_clearance_notify(p_company uuid)
returns integer language plpgsql set search_path=pg_catalog as $$
declare offered integer; sent integer;
begin
  select count(*) into offered from private.fs_stock_clearance_candidates where company_id=p_company and age_days>180;
  if offered=0 then return 0; end if;
  insert into public.notifications(company_id,recipient_user_id,notification_type,severity,title,body,action_link,condition_key)
  select p_company,u.id,'stock_clearance','info','Review slow-moving aluminium stock',
    format('%s released stock records are over 180 days old. Review available stock and the approved clearance rates.',offered),
    '/dealer-inventory/short-lengths',format('stock-clearance:%s:%s',u.id,date_trunc('week',private.business_today()::timestamp)::date)
  from public.app_users u where u.company_id=p_company and u.is_active and u.dealer_id is null and u.role in ('sales_manager','sales')
  and not exists (
    select 1 from public.notifications n where n.company_id=p_company
      and n.condition_key=format('stock-clearance:%s:%s',u.id,date_trunc('week',private.business_today()::timestamp)::date)
  );
  get diagnostics sent=row_count;
  return sent;
end $$;

alter function public.configurator_engineering_command(text,jsonb) set schema private;
create function public.configurator_engineering_command(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb; company uuid;
begin
  result:=private.configurator_engineering_command(p_command,p_payload);
  if p_command<>'stock' then return result; end if;
  company:=private.get_current_user_company_id();
  return (select coalesce(jsonb_agg(case when b.id is null then source.data else source.data||'{"kind":"offcut"}'::jsonb end order by source.n),'[]')
    from jsonb_array_elements(result) with ordinality as source(data,n)
    left join public.profile_stock_batches b on b.company_id=company and b.id=(source.data->>'id')::uuid
      and b.origin_type='cutting_remnant');
end $$;

alter function private.ap_job_execute(uuid,text,uuid) rename to ap_job_execute_before_stock_clearance;
create function private.ap_job_execute(p_company uuid,p_job text,p_run uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare outcome jsonb;
begin
  outcome:=private.ap_job_execute_before_stock_clearance(p_company,p_job,p_run);
  if p_job='stock.reconcile' then outcome:=outcome||jsonb_build_object('alerts',private.fs_stock_clearance_notify(p_company)); end if;
  return outcome;
end $$;

-- Transaction history stays readable for existing dealer records.
revoke insert,update,delete on public.inventory_transactions from public,anon,authenticated;
drop policy if exists "inventory transactions tenant insert" on public.inventory_transactions;

revoke all on private.fs_stock_clearance_candidates from public,anon,authenticated,service_role;
revoke all on function public.get_customer_metal_return_jobs(uuid),public.get_short_length_market(integer,text),
  public.set_stock_clearance_rate(uuid,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.get_customer_metal_return_jobs(uuid),public.get_short_length_market(integer,text),
  public.set_stock_clearance_rate(uuid,numeric,text) to authenticated;
revoke all on function private.fs_physical_billet_released(public.foundry_billets),private.fs_stock_clearance_notify(uuid),
  private.ap_job_execute(uuid,text,uuid),private.configurator_engineering_command(text,jsonb),
  public.configurator_engineering_command(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.configurator_engineering_command(text,jsonb) to authenticated;
commit;
