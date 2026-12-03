begin;
set local lock_timeout='5s';

create table public.toll_profile_returns (
  id uuid primary key, company_id uuid not null, customer_id uuid not null, production_job_id uuid not null,
  quantity_kg numeric(14,3) not null check(quantity_kg>0), challan_ref text not null,
  returned_by uuid not null, returned_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,customer_id) references public.customers(company_id,id),
  foreign key(company_id,returned_by) references public.app_users(company_id,id),
  foreign key(production_job_id) references public.production_jobs(id)
);
create unique index fs_toll_profile_challan on public.toll_profile_returns(company_id,production_job_id,lower(challan_ref));
create index fs_toll_profile_customer on public.toll_profile_returns(company_id,customer_id,returned_at);
alter table public.toll_profile_returns enable row level security;
create trigger fs_toll_profile_returns_immutable before update or delete on public.toll_profile_returns
  for each row execute function private.fs_guard_append_only();
revoke all on public.toll_profile_returns from public,anon,authenticated,service_role;

create function private.fs_toll_ledger_event(p_company uuid,p_customer uuid,p_source uuid,p_kind text,p_kg numeric,p_receipt uuid,
  p_job uuid,p_reference text,p_actor uuid,p_at timestamptz,p_reverse boolean default false)
returns void language plpgsql set search_path=pg_catalog as $$
declare
  account public.stock_ledger_accounts; receipt jsonb; job jsonb;
  src text; dst text; placement jsonb; note text; effective_date date; direction integer;
begin
  insert into public.stock_ledger_accounts(company_id,material_kind,material_id,unit,observed_opening_quantity,opened_with_source,opening_position)
  values(p_company,'customer_metal',p_customer,'kg',0,true,jsonb_build_object('owner_type','customer','owner_id',p_customer))
  on conflict(company_id,material_kind,(coalesce(material_id,inventory_item_id,foundry_billet_id,maintenance_spare_part_id))) do nothing;
  select * into account from public.stock_ledger_accounts where company_id=p_company and material_kind='customer_metal' and material_id=p_customer for update;
  select to_jsonb(r) into receipt from public.toll_receipts r where (r.company_id,r.id)=(p_company,p_receipt);
  select jsonb_build_object('branch_id',j.branch_id,'location',j.job_number) into job from public.production_jobs j where (j.company_id,j.id)=(p_company,p_job);
  src:=case p_kind when 'issue' then 'customer_raw' when 'return_metal' then 'customer_raw'
    when 'output' then 'customer_wip' when 'scrap' then 'customer_wip' when 'explained_loss' then 'customer_wip'
    when 'return_scrap' then 'customer_scrap' when 'return_profile' then 'customer_output' end;
  dst:=case p_kind when 'receipt' then 'customer_raw' when 'issue' then 'customer_wip'
    when 'output' then 'customer_output' when 'scrap' then 'customer_scrap' end;
  if src is null and dst is null then raise exception 'Unknown customer metal movement' using errcode='23514'; end if;
  note:=nullif(p_reference,''); effective_date:=(p_at at time zone 'Asia/Kolkata')::date;
  direction:=case when p_reverse then -1 else 1 end;
  if src is not null then
    placement:=private.fs_stock_position(p_company,case src when 'customer_raw' then receipt when 'customer_scrap' then '{}'::jsonb else job end,
      'customer',p_customer,src);
    perform private.fs_post_stock(account,-p_kg*direction,0,placement,case when p_reverse then 'reversal' else p_kind end,
      'customer_metal',p_source,note,null,p_actor,effective_date,p_at);
  end if;
  if dst is not null then
    placement:=private.fs_stock_position(p_company,case dst when 'customer_raw' then receipt when 'customer_scrap' then '{}'::jsonb else job end,
      'customer',p_customer,dst);
    perform private.fs_post_stock(account,p_kg*direction,0,placement,case when p_reverse then 'reversal' else p_kind end,
      'customer_metal',p_source,note,null,p_actor,effective_date,p_at);
  end if;
end $$;

lock table public.toll_receipts,public.toll_movements in share row exclusive mode;
select private.fs_toll_ledger_event(company_id,customer_id,id,'receipt',received_kg,id,null,challan_ref,received_by,received_at)
from public.toll_receipts order by received_at,id;
select private.fs_toll_ledger_event(company_id,customer_id,id,kind,quantity_kg,receipt_id,production_job_id,coalesce(reference,note),recorded_by,recorded_at)
from public.toll_movements order by recorded_at,id;
select private.fs_toll_ledger_event(company_id,customer_id,id,kind,quantity_kg,receipt_id,production_job_id,reverse_note,reversed_by,reversed_at,true)
from public.toll_movements where status='reversed' order by reversed_at,id;

create function private.fs_capture_toll_stock() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare recorded_output numeric; returned_output numeric;
begin
  if tg_table_name='toll_receipts' then
    perform private.fs_toll_ledger_event(new.company_id,new.customer_id,new.id,'receipt',new.received_kg,new.id,null,new.challan_ref,new.received_by,new.received_at);
  elsif tg_table_name='toll_profile_returns' then
    perform private.fs_toll_ledger_event(new.company_id,new.customer_id,new.id,'return_profile',new.quantity_kg,null,new.production_job_id,new.challan_ref,new.returned_by,new.returned_at);
  elsif tg_op='INSERT' then
    perform private.fs_toll_ledger_event(new.company_id,new.customer_id,new.id,new.kind,new.quantity_kg,new.receipt_id,new.production_job_id,
      coalesce(new.reference,new.note),new.recorded_by,new.recorded_at);
  elsif new.status='reversed' and old.status='active' then
    if new.kind='output' then
      select coalesce(sum(quantity_kg),0) into recorded_output from public.toll_movements
      where (company_id,customer_id,production_job_id)=(new.company_id,new.customer_id,new.production_job_id) and kind='output' and status='active';
      select coalesce(sum(quantity_kg),0) into returned_output from public.toll_profile_returns
      where (company_id,customer_id,production_job_id)=(new.company_id,new.customer_id,new.production_job_id);
      if returned_output>recorded_output then raise exception 'That output already supports a return challan' using errcode='23514'; end if;
    end if;
    perform private.fs_toll_ledger_event(new.company_id,new.customer_id,new.id,new.kind,new.quantity_kg,new.receipt_id,new.production_job_id,
      new.reverse_note,new.reversed_by,new.reversed_at,true);
  end if;
  return null;
end $$;
create trigger zz_fs_toll_receipt_stock after insert on public.toll_receipts for each row execute function private.fs_capture_toll_stock();
create trigger zz_fs_toll_movement_stock after insert or update of status on public.toll_movements for each row execute function private.fs_capture_toll_stock();
create trigger zz_fs_toll_profile_stock after insert on public.toll_profile_returns for each row execute function private.fs_capture_toll_stock();

create or replace view private.fs_stock_sources with (security_invoker=true) as
select * from private.fs_stock_physical_sources
union all
select r.company_id,r.customer_id,'customer_metal',c.customer_name,'kg',
  sum(r.received_kg)-coalesce(m.out_kg,0)-coalesce(o.out_kg,0),0,
  jsonb_build_object('owner_type','customer','owner_id',r.customer_id,'custody','customer_account'),r.customer_id
from public.toll_receipts r join public.customers c on (c.company_id,c.id)=(r.company_id,r.customer_id)
left join lateral (select sum(quantity_kg) out_kg from public.toll_movements where (company_id,customer_id)=(r.company_id,r.customer_id)
  and status='active' and kind in ('return_metal','return_scrap','explained_loss')) m on true
left join lateral (select sum(quantity_kg) out_kg from public.toll_profile_returns where (company_id,customer_id)=(r.company_id,r.customer_id)) o on true
group by r.company_id,r.customer_id,c.customer_name,m.out_kg,o.out_kg;

create function public.record_toll_profile_return(p_customer uuid,p_job uuid,p_kg numeric,p_challan text,p_request uuid)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare a record; old public.toll_profile_returns; output numeric; returned numeric;
begin
  select * into a from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager']);
  if p_kg is null or p_kg::text in ('NaN','Infinity','-Infinity') or p_kg<=0 or p_kg>1000000 or p_kg<>round(p_kg,3)
    or p_request is null or length(btrim(coalesce(p_challan,''))) not between 1 and 60 then
    raise exception 'Record weighed kg and the job-work challan reference' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(a.company_id||':specialist',0));
  select * into old from public.toll_profile_returns where (company_id,id)=(a.company_id,p_request);
  if found then
    if (old.customer_id,old.production_job_id,old.quantity_kg,old.challan_ref)=(p_customer,p_job,p_kg,btrim(p_challan)) then return old.id; end if;
    raise exception 'This return identity was used for a different challan' using errcode='23514';
  end if;
  if not exists (select 1 from public.production_jobs j join public.orders o on (o.company_id,o.id)=(j.company_id,j.order_id)
    where (j.company_id,j.id,o.customer_id)=(a.company_id,p_job,p_customer)) then
    raise exception 'Choose a job for this customer' using errcode='23514';
  end if;
  select coalesce(sum(quantity_kg),0) into output from public.toll_movements where (company_id,customer_id,production_job_id)=(a.company_id,p_customer,p_job)
    and kind='output' and status='active';
  select coalesce(sum(quantity_kg),0) into returned from public.toll_profile_returns where (company_id,customer_id,production_job_id)=(a.company_id,p_customer,p_job);
  if output<returned+p_kg then raise exception 'Profile return exceeds recorded customer-owned job output' using errcode='23514'; end if;
  insert into public.toll_profile_returns(id,company_id,customer_id,production_job_id,quantity_kg,challan_ref,returned_by)
  values(p_request,a.company_id,p_customer,p_job,p_kg,btrim(p_challan),a.actor_id);
  return p_request;
end $$;

create function public.get_customer_metal_month(p_customer uuid,p_month date) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare a record; customer text; result jsonb; next_month date;
begin
  select * into a from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','production_manager','quality','accounts']);
  select customer_name into customer from public.customers where (company_id,id)=(a.company_id,p_customer);
  if customer is null then return null; end if;
  if p_month is null or not isfinite(p_month) or extract(day from p_month)<>1 or p_month>private.business_today() then
    raise exception 'Choose a current or past statement month' using errcode='22023';
  end if;
  next_month:=(p_month+interval '1 month')::date;
  with ledger as materialized (
    select m.* from public.stock_ledger_accounts s join public.stock_movements m on (s.company_id,s.id)=(m.company_id,m.account_id)
    where s.company_id=a.company_id and s.material_kind='customer_metal' and s.material_id=p_customer and m.occurred_on<next_month
  ), totals as (
    select coalesce(sum(quantity) filter(where occurred_on<p_month),0) opening_kg,
      coalesce(sum(quantity),0) closing_kg,
      coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='receipt'),0) received_kg,
      coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='issue' and custody='customer_wip'),0) issued_kg,
      -coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='return_profile'),0) profile_returned_kg,
      -coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='return_scrap'),0) scrap_returned_kg,
      -coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='return_metal'),0) raw_returned_kg,
      -coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='explained_loss'),0) agreed_loss_kg,
      coalesce(sum(quantity) filter(where occurred_on>=p_month and movement_type='reversal'),0) net_reversals_kg
    from ledger
  )
  select to_jsonb(t)||jsonb_build_object('customer',customer,'month',p_month,
    'custody',coalesce((select jsonb_object_agg(custody,kg) from (select custody,sum(quantity) kg from ledger group by custody) x),'{}'))
  into result from totals t;
  return result;
end $$;

create function public.get_stock_account_history(p_account uuid,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare a record; account jsonb; history jsonb; total integer;
begin
  select * into a from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','production_manager','accounts']);
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid ledger history page' using errcode='22023'; end if;
  select to_jsonb(r)-'company_id' into account from private.fs_stock_reconciliation r where (r.company_id,r.id)=(a.company_id,p_account);
  if account is null then return null; end if;
  select count(*) into total from public.stock_movements where (company_id,account_id)=(a.company_id,p_account);
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into history from (
    select m.id,m.quantity,m.pieces,m.unit,m.movement_type,m.custody,m.owner_type,m.location_label,m.source_type,m.source_id,m.note,
      m.occurred_on,m.recorded_at,u.full_name actor
    from public.stock_movements m left join public.app_users u on (u.company_id,u.id)=(m.company_id,m.actor_id)
    where (m.company_id,m.account_id)=(a.company_id,p_account) order by m.recorded_at desc,m.id limit 10 offset (p_page-1)*10
  ) x;
  return jsonb_build_object('account',account,'moves',history,'total',total,'page',p_page,
    'opening_evidence',(select jsonb_build_object('counted_quantity',r.counted_quantity,'evidence',r.evidence,'reviewed_at',r.reviewed_at)
      from private.stock_opening_reviews r where (r.company_id,r.account_id)=(a.company_id,p_account)));
end $$;

-- The foundry's cutting-run trigger posts the resulting measured saw scrap.
alter function public.cutting_workspace_command(text,jsonb) set schema private;
create function public.cutting_workspace_command(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare rule jsonb; min_remnant numeric; short_length numeric; short_weight numeric; waste numeric; scrap numeric;
begin
  if p_command='cut.record' then
    select r.rule into rule from public.cutting_rule_versions r
    where (r.company_id,r.id)=(private.get_current_user_company_id(),(p_payload->>'rule_id')::uuid) and r.status='approved';
    min_remnant:=(rule->>'min_remnant_mm')::numeric;
    short_length:=(p_payload->>'remnant_mm')::numeric;
    if short_length>0 and short_length<min_remnant then
      short_weight:=(p_payload->>'remnant_weight_kg')::numeric;
      waste:=(p_payload->>'waste_mm')::numeric; scrap:=(p_payload->>'scrap_weight_kg')::numeric;
      if short_length<>trunc(short_length) or short_weight is null or short_weight<=0 or short_weight>1000000
        or waste is null or waste<0 or scrap is null or scrap<0
        or not (p_payload?'remnant_mm' and jsonb_typeof(p_payload->'remnant_mm')='number' and jsonb_typeof(p_payload->'remnant_weight_kg')='number'
          and jsonb_typeof(p_payload->'waste_mm')='number' and jsonb_typeof(p_payload->'scrap_weight_kg')='number') then
        raise exception 'Weigh and measure the below-minimum offcut before recording it as scrap' using errcode='23514';
      end if;
      p_payload:=p_payload||jsonb_build_object('remnant_mm',0,'remnant_weight_kg',0,'waste_mm',waste+short_length,'scrap_weight_kg',scrap+short_weight);
    end if;
  end if;
  return private.cutting_workspace_command(p_command,p_payload);
end $$;

alter function private.ap_job_registry() rename to ap_job_registry_before_stock;
create function private.ap_job_registry() returns table(job_key text,schedule text,label text,description text)
language sql immutable set search_path=pg_catalog as $$
  select * from private.ap_job_registry_before_stock()
  union all values('stock.reconcile','nightly','Reconcile stock and open blind counts','Compares stock sources with the ledger and opens scheduled count work.')
$$;
alter function private.ap_job_execute(uuid,text,uuid) rename to ap_job_execute_before_stock;
create function private.ap_job_execute(p_company uuid,p_job text,p_run uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare snapshot jsonb; opened integer; d date:=private.business_today();
begin
  if p_job<>'stock.reconcile' then return private.ap_job_execute_before_stock(p_company,p_job,p_run); end if;
  snapshot:=jsonb_build_object(
    'balance_differences',(select count(*) from private.fs_stock_reconciliation where company_id=p_company and state='difference'),
    'opening_counts_due',(select count(*) from private.fs_stock_reconciliation where company_id=p_company and state='opening_count_due'),
    'packaging_differences',(select count(*) from private.fs_packaging_balance_checks where company_id=p_company and state<>'matched'));
  insert into private.stock_reconciliation_runs(company_id,business_date,counts) values(p_company,d,snapshot) on conflict do nothing;
  opened:=private.fs_open_stock_counts(p_company,d);
  return jsonb_build_object('examined',(select count(*) from public.stock_ledger_accounts where company_id=p_company),
    'proposals',0,'alerts',0,'details',snapshot||jsonb_build_object('counts_opened',opened));
end $$;

revoke all on function private.fs_toll_ledger_event(uuid,uuid,uuid,text,numeric,uuid,uuid,text,uuid,timestamptz,boolean),
  private.fs_capture_toll_stock(),private.cutting_workspace_command(text,jsonb),
  private.ap_job_registry(),private.ap_job_execute(uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function public.record_toll_profile_return(uuid,uuid,numeric,text,uuid),public.get_customer_metal_month(uuid,date),
  public.cutting_workspace_command(text,jsonb),public.get_stock_account_history(uuid,integer) from public,anon,authenticated;
grant execute on function public.record_toll_profile_return(uuid,uuid,numeric,text,uuid),public.get_customer_metal_month(uuid,date),
  public.cutting_workspace_command(text,jsonb),public.get_stock_account_history(uuid,integer) to authenticated;
commit;
