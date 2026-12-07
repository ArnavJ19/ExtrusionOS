begin;
set local lock_timeout='5s';

-- Branches are operating sites; inventory locations are racks/bins at a site.
create unique index if not exists fs_stock_branch_company_key on public.branches(company_id,id);
alter table public.inventory_locations add constraint fs_stock_rack_site_fk
  foreign key(company_id,branch_id) references public.branches(company_id,id) not valid;
alter table public.profile_stock_batches add column stock_location_id uuid,
  add constraint fs_stock_bundle_rack_fk foreign key(company_id,stock_location_id) references public.inventory_locations(company_id,id);
create index fs_stock_bundle_rack_idx on public.profile_stock_batches(company_id,stock_location_id,status);
create index fs_stock_locations_lookup on public.inventory_locations(company_id,lower(location_name));

create function private.fs_sync_bundle_location() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare rack public.inventory_locations; target uuid;
begin
  if new.status='in_transit' then
    new.stock_location_id:=null;
    new.inventory_location_id:=null;
    return new;
  end if;
  if tg_op='UPDATE' and old.status='in_transit' then
    select case when l.state='returned_to_source' then l.source_rack_id else t.to_location_id end into target
    from public.stock_transfer_lines l join public.stock_transfers t on (t.company_id,t.id)=(l.company_id,l.transfer_id)
    where l.company_id=new.company_id and l.batch_id=new.id and l.state in ('received','damaged','returned_to_source')
      and l.resolved_at>=transaction_timestamp() order by l.resolved_at desc limit 1;
  elsif tg_op='INSERT' then
    if new.stock_location_id is not null and new.inventory_location_id is not null
      and new.stock_location_id<>new.inventory_location_id then
      raise exception 'The recorded bundle locations disagree' using errcode='23514';
    end if;
    target:=coalesce(new.stock_location_id,new.inventory_location_id);
  elsif new.stock_location_id is distinct from old.stock_location_id
    and new.inventory_location_id is distinct from old.inventory_location_id
    and new.stock_location_id is distinct from new.inventory_location_id then
    raise exception 'The recorded bundle locations disagree' using errcode='23514';
  elsif new.stock_location_id is distinct from old.stock_location_id then
    target:=new.stock_location_id;
  elsif new.inventory_location_id is distinct from old.inventory_location_id then
    target:=new.inventory_location_id;
  elsif new.location is not distinct from old.location and new.branch_id is not distinct from old.branch_id then
    return new;
  end if;
  if target is not null then
    select * into rack from public.inventory_locations where company_id=new.company_id and id=target and is_active
      and dealer_id is not distinct from new.dealer_id;
    if not found then raise exception 'The bundle rack must belong to its company and custody' using errcode='23514'; end if;
  else
    select r.* into rack from public.inventory_locations r where r.company_id=new.company_id and r.is_active
      and r.dealer_id is not distinct from new.dealer_id and lower(r.location_name)=lower(btrim(new.location))
      and (new.branch_id is null or r.branch_id=new.branch_id)
      and 1=(select count(*) from public.inventory_locations other where other.company_id=r.company_id and other.is_active
        and other.dealer_id is not distinct from r.dealer_id and lower(other.location_name)=lower(r.location_name)
        and (new.branch_id is null or other.branch_id=new.branch_id));
  end if;
  new.stock_location_id:=rack.id;
  new.inventory_location_id:=rack.id;
  if rack.id is not null then new.location:=rack.location_name; new.branch_id:=coalesce(rack.branch_id,new.branch_id); end if;
  return new;
end $$;

alter table public.stock_transfer_lines add column source_rack_id uuid,
  add constraint fs_stock_transfer_source_rack_fk foreign key(company_id,source_rack_id) references public.inventory_locations(company_id,id);
alter table public.stock_transfers add column from_branch_id uuid, add column to_branch_id uuid,
  add column movement_document_type text check (movement_document_type in ('delivery_challan','tax_invoice')),
  add column movement_document_ref text check (length(movement_document_ref) between 1 and 120),
  add column document_confirmed_by uuid, add column document_confirmed_at timestamptz,
  add constraint fs_stock_transfer_from_site_fk foreign key(company_id,from_branch_id) references public.branches(company_id,id),
  add constraint fs_stock_transfer_to_site_fk foreign key(company_id,to_branch_id) references public.branches(company_id,id);

create trigger zz_fs_sync_bundle_location before insert or update of location,stock_location_id,inventory_location_id,branch_id,status on public.profile_stock_batches
  for each row execute function private.fs_sync_bundle_location();

create function private.fs_stock_transfer_scope() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare b public.profile_stock_batches; t public.stock_transfers; src uuid; dst uuid; source_count integer;
begin
  if tg_table_name='stock_transfer_lines' then
    select * into b from public.profile_stock_batches where (company_id,id)=(new.company_id,new.batch_id) for share;
    select r.id into new.source_rack_id from public.inventory_locations r where r.company_id=new.company_id and r.is_active and r.dealer_id is null
      and (r.id=b.stock_location_id or (r.branch_id is not distinct from b.branch_id and lower(r.location_name)=lower(btrim(b.location))))
    order by (r.id=b.stock_location_id) desc nulls last,r.id limit 1;
    select * into t from public.stock_transfers where (company_id,id)=(new.company_id,new.transfer_id);
    select branch_id into dst from public.inventory_locations where (company_id,id)=(t.company_id,t.to_location_id);
    select coalesce(r.branch_id,b.branch_id) into src from (values (1)) x(n)
      left join public.inventory_locations r on (r.company_id,r.id)=(new.company_id,new.source_rack_id);
    if exists(select 1 from public.stock_transfer_lines l join public.profile_stock_batches other on (other.company_id,other.id)=(l.company_id,l.batch_id)
      left join public.inventory_locations r on (r.company_id,r.id)=(l.company_id,l.source_rack_id)
      where (l.company_id,l.transfer_id)=(new.company_id,new.transfer_id) and coalesce(r.branch_id,other.branch_id) is distinct from src) then
      raise exception 'Request one transfer per source site' using errcode='23514';
    end if;
    update public.stock_transfers set from_branch_id=src,to_branch_id=dst where (company_id,id)=(new.company_id,new.transfer_id);
    return new;
  end if;
  if new.status='in_transit' and old.status='requested' and new.to_branch_id is not null then
    select count(*) into source_count from public.stock_transfer_lines where (company_id,transfer_id)=(new.company_id,new.id) and state='in_transit';
    if source_count=0 or new.from_branch_id is null then raise exception 'Verify every bundle source site before issue' using errcode='23514'; end if;
    if new.from_branch_id<>new.to_branch_id and new.document_confirmed_by is null then
      raise exception 'Finance must confirm the transfer document before an inter-site issue' using errcode='23514';
    end if;
  end if;
  return new;
end $$;
create trigger fs_stock_transfer_source before insert on public.stock_transfer_lines for each row execute function private.fs_stock_transfer_scope();
create trigger fs_stock_transfer_issue before update of status on public.stock_transfers for each row execute function private.fs_stock_transfer_scope();

create or replace function private.specialist_read_allowed(p_role text,p_view text) returns boolean language sql immutable set search_path=public,private as $$
  select coalesce(case
    when p_role not in ('owner','admin','sales_manager','sales','production_manager','production','factory_manager','dispatch_manager','dispatch','inventory_manager','accounts','quality','viewer') then false
    when p_view is null then true
    when p_view='intake' then p_role in ('owner','admin','sales_manager','sales')
    when p_view='automation' then p_role in ('owner','admin','factory_manager','accounts')
    when p_view='lab' then p_role in ('owner','admin','quality','factory_manager','production_manager','inventory_manager')
    when p_view='shades' then p_role in ('owner','admin','quality','sales_manager','sales','factory_manager','production_manager','dispatch_manager','dispatch','viewer')
    when p_view='agreements' then p_role in ('owner','admin','sales_manager','sales','accounts')
    when p_view='tooling' then p_role in ('owner','admin','sales_manager','accounts')
    when p_view='transfers' then p_role in ('owner','admin','inventory_manager','factory_manager','dispatch_manager','dispatch','quality','viewer','accounts')
    when p_view='treatment' then p_role in ('owner','admin','production_manager','production','quality','factory_manager','viewer')
    when p_view='tolling' then p_role in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts','quality')
    when p_view='weighing' then p_role in ('owner','admin','dispatch_manager','dispatch','inventory_manager','factory_manager','viewer')
    else false end,false)
$$;

create function public.get_stock_transfer_document(p_transfer uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare a record; result jsonb;
begin
  select * into a from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','dispatch_manager','dispatch','accounts']);
  select jsonb_build_object('status',status,'from_branch_id',from_branch_id,'to_branch_id',to_branch_id,
    'movement_document_type',movement_document_type,'movement_document_ref',movement_document_ref) into result
  from public.stock_transfers where (company_id,id)=(a.company_id,p_transfer);
  return result;
end $$;
revoke all on function public.get_stock_transfer_document(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_stock_transfer_document(uuid) to authenticated;

create table private.stock_count_schedules (
  company_id uuid not null, rack_id uuid not null, interval_days integer not null check(interval_days between 1 and 365),
  priority text not null check(priority in ('high_value','standard')), next_due date not null, scheduled_by uuid not null,
  primary key(company_id,rack_id), foreign key(company_id,rack_id) references public.inventory_locations(company_id,id)
);
alter table private.stock_count_schedules enable row level security;
alter table public.cycle_counts add column scheduled_rack_id uuid, add column if not exists scheduled_for date,
  drop constraint fs_cycle_count_schedule_complete,
  add constraint fs_cycle_count_rack_fk foreign key(company_id,scheduled_rack_id) references public.inventory_locations(company_id,id),
  add constraint fs_cycle_count_schedule_complete check (
    (schedule_id is null and schedule_reason is null and
      ((scheduled_rack_id is null and scheduled_for is null) or (scheduled_rack_id is not null and scheduled_for is not null)))
    or (schedule_id is not null and schedule_reason is not null and scheduled_for is not null and scheduled_rack_id is null)
  );
create unique index fs_cycle_count_rack_due on public.cycle_counts(company_id,scheduled_rack_id,scheduled_for) where scheduled_rack_id is not null;

create function private.fs_open_stock_counts(p_company uuid,p_day date) returns integer
language plpgsql set search_path=pg_catalog as $$
declare s record; mutation jsonb; inputs jsonb; count_id uuid; opened integer:=0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company||':assurance',0));
  for s in
    select sc.*,r.location_name from private.stock_count_schedules sc
    join public.inventory_locations r on (r.company_id,r.id)=(sc.company_id,sc.rack_id)
    join public.app_users u on (u.company_id,u.id)=(sc.company_id,sc.scheduled_by)
    where sc.company_id=p_company and sc.next_due<=p_day and r.is_active and r.dealer_id is null
      and u.is_active and u.dealer_id is null and private.assurance_action_allowed(u.role,'count.open')
      and not exists (select 1 from public.cycle_counts c where c.company_id=p_company and c.status='open' and lower(c.location)=lower(r.location_name))
      and (select count(*) from public.profile_stock_batches b where b.company_id=p_company and b.dealer_id is null
        and b.status in ('available','reserved') and lower(btrim(b.location))=lower(r.location_name)) between 1 and 200
    order by (sc.priority='high_value') desc,sc.next_due,sc.rack_id limit 3 for update of sc
  loop
    count_id:=gen_random_uuid();
    mutation:=jsonb_build_object('action','count.open','location',s.location_name,'blind',true,'note','Scheduled blind rack count');
    inputs:=private.assurance_context(p_company,s.scheduled_by,mutation,true);
    perform private.assurance_apply(p_company,s.scheduled_by,count_id,mutation,inputs);
    update public.cycle_counts set scheduled_rack_id=s.rack_id,scheduled_for=p_day where (company_id,id)=(p_company,count_id);
    update private.stock_count_schedules set next_due=p_day+s.interval_days where (company_id,rack_id)=(p_company,s.rack_id);
    opened:=opened+1;
  end loop;
  return opened;
end $$;

-- The scoped count RPC already hides the expected values from counters.
-- Remove direct access to the open blind snapshot for floor roles as well.
alter policy assurance_tenant_read on public.cycle_count_lines using (
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null
  and private.assurance_read_allowed((select private.get_current_user_role()),'counts')
  and ((select private.get_current_user_role()) in ('owner','admin','factory_manager','accounts') or not exists (
    select 1 from public.cycle_counts c where (c.company_id,c.id)=(cycle_count_lines.company_id,cycle_count_lines.count_id)
      and c.blind and c.status='open'
  ))
);

alter function private.assurance_context(uuid,uuid,jsonb,boolean) rename to assurance_context_before_stock_counts;
create function private.assurance_context(p_company uuid,p_actor uuid,p_mutation jsonb,p_lock boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare context jsonb; line public.cycle_count_lines; older numeric; latest numeric; actor_role text;
begin
  context:=private.assurance_context_before_stock_counts(p_company,p_actor,p_mutation,p_lock);
  if p_mutation->>'action' not in ('count.record','count.review') then return context; end if;
  select l.* into line from public.cycle_count_lines l join public.cycle_counts c on (c.company_id,c.id)=(l.company_id,l.count_id)
  where (l.company_id,l.id)=(p_company,(p_mutation->>'line_id')::uuid) and c.scheduled_rack_id is not null;
  if not found then return context; end if;
  if p_mutation->>'action'='count.record' then
    if p_mutation->>'counted_kg' is null then raise exception 'Enter the weighed kg for the scheduled count' using errcode='23514'; end if;
    select role into actor_role from public.app_users where (company_id,id)=(p_company,p_actor);
    if line.status='recount' and actor_role not in ('owner','admin','factory_manager') then
      raise exception 'An independent supervisor must record the scheduled recount' using errcode='42501';
    end if;
  elsif p_mutation->>'decision'='adjust' then
    latest:=(context #>> '{source,observations,0,kg}')::numeric;
    older:=(context #>> '{source,observations,1,kg}')::numeric;
    if latest is null or older is null or abs(latest-older)>greatest(older*0.005,0.5) then
      raise exception 'The initial count and independent recount weights must agree' using errcode='23514';
    end if;
  end if;
  return context;
end $$;

create view private.fs_stock_bundles with (security_invoker=true) as
select b.company_id,b.id,b.bundle_number label,b.profile_id,p.profile_code,p.profile_name,b.finish,b.temper,b.piece_length_m,
  b.quantity_pieces pieces,r.ledger_quantity actual_kg,b.status,b.qc_status,b.created_at,
  coalesce(b.stock_location_id,(r.placement->>'rack_id')::uuid) rack_id,
  (r.placement->>'site_id')::uuid site_id,r.placement->>'location' location,
  greatest(0,private.business_today()-(b.created_at at time zone 'Asia/Kolkata')::date) age_days,
  case when p.base_rate_per_kg>0 then round(r.ledger_quantity*p.base_rate_per_kg,2) end reference_value,
  b.origin_type,b.origin_reference,
  (private.weight_compare(b.quantity_pieces,b.piece_length_m,p.section_weight_kg_per_m,r.ledger_quantity,p.weight_tolerance_percent)->>'theoretical_kg')::numeric theoretical_kg
from public.profile_stock_batches b join private.fs_stock_reconciliation r
  on (r.company_id,r.material_kind,r.material_id)=(b.company_id,'finished_profile',b.id)
join public.aluminium_profiles p on (p.company_id,p.id)=(b.company_id,b.profile_id)
where b.dealer_id is null and r.ledger_quantity>0 and r.state<>'difference';

create table private.stock_reconciliation_runs (
  company_id uuid not null references public.companies(id), business_date date not null,
  counts jsonb not null, recorded_at timestamptz not null default clock_timestamp(), primary key(company_id,business_date)
);
alter table private.stock_reconciliation_runs enable row level security;
create trigger fs_stock_reconciliation_run_immutable before update or delete on private.stock_reconciliation_runs
  for each row execute function private.fs_guard_append_only();

create view private.fs_packaging_balance_checks with (security_invoker=true) as
select x.company_id,x.id,x.material_code label,x.unit,x.current_stock packaging_quantity,i.current_stock inventory_quantity,
  case when i.id is null then 'missing_inventory' when x.unit<>i.unit then 'unit_mismatch'
    when count(*) over(partition by x.company_id,i.id)>1 then 'ambiguous_mapping'
    when i.current_stock<>x.current_stock then 'balance_mismatch' else 'matched' end state
from public.packaging_materials x left join public.inventory_items i on i.company_id=x.company_id
  and i.item_code=concat('PKG-',upper(regexp_replace(coalesce(x.material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')));

create function public.get_stock_workspace(p_view text,p_page integer default 1,p_search text default '',p_site uuid default null,p_rack uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor record; rows jsonb; total bigint; summary jsonb:='{}'; sites jsonb; racks jsonb;
begin
  select * into actor from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','production_manager','accounts']);
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search)>100 then
    raise exception 'Invalid stock filter' using errcode='22023';
  end if;
  if p_view in ('warehouse','offcuts') then
    with selected as materialized (
      select id,label,profile_code,profile_name,profile_id,finish,temper,piece_length_m,pieces,actual_kg,theoretical_kg,
        status,qc_status,age_days,reference_value,rack_id,site_id,location,origin_type,origin_reference
      from private.fs_stock_bundles b where b.company_id=actor.company_id and (p_site is null or b.site_id=p_site)
        and (p_rack is null or b.rack_id=p_rack)
        and (p_view='warehouse' or b.origin_type='cutting_remnant')
    ), filtered as (
      select * from selected where position(lower(p_search) in lower(concat_ws(' ',label,profile_code,profile_name,finish,temper,location,piece_length_m)))>0
    ), page as (
      select * from filtered order by age_days desc,label,id limit 10 offset (p_page-1)*10
    ), ageing as (
      select bucket,count(*) bundles,sum(actual_kg) kg,sum(reference_value) value,
        coalesce(sum(actual_kg) filter(where reference_value is null),0) unpriced_kg
      from (select *,case when age_days<=30 then 0 when age_days<=90 then 1 when age_days<=180 then 2 else 3 end bucket from filtered) a
      group by bucket
    )
    select (select count(*) from filtered),coalesce((select jsonb_agg(to_jsonb(x)) from page x),'[]'),
      jsonb_build_object('ageing',coalesce((select jsonb_agg(to_jsonb(a) order by a.bucket) from ageing a),'[]'))
    into total,rows,summary;
  elsif p_view='ledger' then
    with scope as materialized (
      select id,material_kind,material_id,label,unit,source_quantity,ledger_quantity,source_pieces,ledger_pieces,placement,state
      from private.fs_stock_reconciliation r where r.company_id=actor.company_id
        and (p_site is null or r.placement->>'site_id'=p_site::text)
        and position(lower(p_search) in lower(concat_ws(' ',r.label,r.material_kind,r.placement->>'location',r.state)))>0
    ), page as (
      select * from scope order by case state when 'difference' then 0 when 'opening_count_due' then 1 else 2 end,label,id
      limit 10 offset (p_page-1)*10
    )
    select (select count(*) from scope),coalesce((select jsonb_agg(to_jsonb(x)) from page x),'[]'),
      jsonb_build_object('runs',coalesce((select jsonb_agg(to_jsonb(x)) from (
        select business_date,counts,recorded_at from private.stock_reconciliation_runs where company_id=actor.company_id order by business_date desc limit 7
      ) x),'[]'))
    into total,rows,summary;
  elsif p_view='counts' then
    select count(*) into total from private.stock_count_schedules where company_id=actor.company_id;
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows from (
      select sc.rack_id,r.location_name,sc.interval_days,sc.priority,sc.next_due,latest.id count_id,latest.status
      from private.stock_count_schedules sc join public.inventory_locations r on (r.company_id,r.id)=(sc.company_id,sc.rack_id)
      left join lateral (select id,status from public.cycle_counts where company_id=sc.company_id and scheduled_rack_id=sc.rack_id order by scheduled_for desc,id limit 1) latest on true
      where sc.company_id=actor.company_id order by sc.next_due,r.location_name,sc.rack_id limit 10 offset (p_page-1)*10
    ) x;
    select jsonb_build_object('accuracy',coalesce(jsonb_agg(to_jsonb(x) order by x.month_start desc),'[]')) into summary from (
      select date_trunc('month',c.scheduled_for::timestamp)::date as month_start,count(*) observed,
        count(*) filter(where o.counted_pieces=l.expected_pieces and abs(o.counted_kg-l.expected_kg)<=greatest(l.expected_kg*0.005,0.5)) matched
      from public.cycle_counts c join public.cycle_count_lines l on (l.company_id,l.count_id)=(c.company_id,c.id)
      join public.cycle_count_observations o on (o.company_id,o.line_id)=(l.company_id,l.id) and o.round=1
      where c.company_id=actor.company_id and c.status='closed' and c.scheduled_rack_id is not null
        and l.profile_stock_batch_id is not null and l.status not in ('accepted','not_counted','moved') and o.counted_kg is not null
      group by 1 order by 1 desc limit 12
    ) x;
  elsif p_view='packaging' then
    select count(*) into total from private.fs_packaging_balance_checks where company_id=actor.company_id and label ilike '%'||p_search||'%';
    select coalesce(jsonb_agg(to_jsonb(x)-'company_id'),'[]') into rows from (
      select * from private.fs_packaging_balance_checks where company_id=actor.company_id and label ilike '%'||p_search||'%'
      order by label,id limit 10 offset (p_page-1)*10
    ) x;
  else raise exception 'Unknown stock view' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',branch_name,'type',branch_type) order by branch_name),'[]') into sites
  from public.branches where company_id=actor.company_id and is_active;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into racks from (
    select l.id,l.location_code code,l.location_name name,l.branch_id site_id,
      (select count(*) from private.fs_stock_bundles b where b.company_id=actor.company_id and b.rack_id=l.id) bundles
    from public.inventory_locations l where l.company_id=actor.company_id and l.is_active and l.dealer_id is null
      and l.location_type in ('factory','warehouse','branch') and (p_site is null or l.branch_id=p_site)
    order by l.location_code,l.id limit 250
  ) x;
  return jsonb_build_object('rows',rows,'total',total,'page',p_page,'summary',summary,'sites',sites,'racks',racks);
end $$;

create function public.stock_workspace_command(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor record; rack public.inventory_locations; b public.profile_stock_batches; a public.stock_ledger_accounts;
  t public.stock_transfers; last_id uuid; evidence text; idempotency uuid; existing uuid; date_due date; interval_days integer;
  op text; code text; name text; site uuid; value numeric; pieces integer;
begin
  select * into actor from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','accounts']);
  if p_command='move' then
    perform private.ap4_need(actor.role,array['owner','admin','inventory_manager','factory_manager']);
    perform private.ap_keys(p_payload,array['batch','rack','expected_location','request','operation']);
    op:=p_payload->>'operation';
    if op not in ('putaway','pick') or op is null then raise exception 'Choose putaway or pick' using errcode='22023'; end if;
    idempotency:=private.ap_uuid(p_payload,'request');
    select * into b from public.profile_stock_batches where company_id=actor.company_id and id=private.ap_uuid(p_payload,'batch') and dealer_id is null for update;
    if not found then raise exception 'This bundle is unavailable' using errcode='23514'; end if;
    select id into existing from public.stock_movements where company_id=actor.company_id and source_type='rack_scan' and source_id=idempotency limit 1;
    if found then
      if exists (select 1 from public.stock_movements m join public.stock_ledger_accounts s on (s.company_id,s.id)=(m.company_id,m.account_id)
        where m.id=existing and s.material_id=b.id and m.note=op||' '||(p_payload->>'rack')) then
        return jsonb_build_object('message','Rack scan already recorded','id',b.id);
      end if;
      raise exception 'This scan identity was used on another movement' using errcode='23514';
    end if;
    select * into rack from public.inventory_locations where company_id=actor.company_id and is_active and dealer_id is null
      and location_type in ('factory','warehouse','branch')
      and (id::text=p_payload->>'rack' or lower(location_code)=lower(p_payload->>'rack'));
    if not found or b.status not in ('available','reserved','rejected') or b.total_weight_kg<=0 then
      raise exception 'Scan an active rack and a bundle physically held in the warehouse' using errcode='23514';
    end if;
    if coalesce(b.location,'')<>coalesce(p_payload->>'expected_location','') then raise exception 'The bundle location changed; reload before moving it' using errcode='23514'; end if;
    if b.stock_location_id=rack.id or (b.stock_location_id is null and lower(btrim(b.location))=lower(rack.location_name)) then
      raise exception 'This bundle is already at the scanned rack' using errcode='23514';
    end if;
    if b.branch_id is not null and rack.branch_id is distinct from b.branch_id then
      raise exception 'Issue and receive a warehouse transfer for another site' using errcode='23514';
    end if;
    if exists (select 1 from public.stock_transfer_lines where (company_id,batch_id)=(b.company_id,b.id) and state in ('requested','in_transit')) then
      raise exception 'This bundle is on an open transfer' using errcode='23514';
    end if;
    if op='pick' and b.qc_status not in ('released','not_required') then raise exception 'Clear the quality hold before picking' using errcode='23514'; end if;
    perform set_config('app.stock_rack_scan',idempotency::text,true);
    perform set_config('app.stock_rack_note',op||' '||(p_payload->>'rack'),true);
    update public.profile_stock_batches set stock_location_id=rack.id,updated_at=clock_timestamp() where (company_id,id)=(b.company_id,b.id);
    perform set_config('app.stock_rack_scan','',true);
    perform set_config('app.stock_rack_note','',true);
    return jsonb_build_object('message',case when op='pick' then 'Pick recorded' else 'Putaway recorded' end,'id',b.id);
  elsif p_command='rack' then
    perform private.ap4_need(actor.role,array['owner','admin','inventory_manager','factory_manager']);
    perform private.ap_keys(p_payload,array['site','code','name']);
    site:=private.ap_uuid(p_payload,'site'); code:=upper(btrim(p_payload->>'code')); name:=btrim(p_payload->>'name');
    if code is null or code!~'^[A-Z0-9][A-Z0-9-]{1,29}$' or name is null or length(name) not between 2 and 80
      or not exists(select 1 from public.branches where (company_id,id)=(actor.company_id,site) and is_active) then
      raise exception 'Choose an active site and enter a rack code and name' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(actor.company_id||':stock-racks',0));
    if exists(select 1 from public.inventory_locations where company_id=actor.company_id and (lower(location_name)=lower(name) or upper(location_code)=code)) then
      raise exception 'The rack code or name is already registered' using errcode='23505';
    end if;
    insert into public.inventory_locations(company_id,branch_id,location_code,location_name,location_type) values(actor.company_id,site,code,name,'warehouse')
    returning * into rack;
    return jsonb_build_object('message','Rack registered','id',rack.id);
  elsif p_command='schedule' then
    perform private.ap4_need(actor.role,array['owner','admin','inventory_manager','factory_manager']);
    perform private.ap_keys(p_payload,array['rack','interval','priority','due']);
    select * into rack from public.inventory_locations where (company_id,id)=(actor.company_id,private.ap_uuid(p_payload,'rack'))
      and is_active and dealer_id is null and location_type in ('factory','warehouse','branch');
    date_due:=private.assurance_date(p_payload,'due'); interval_days:=(p_payload->>'interval')::integer; op:=p_payload->>'priority';
    if rack.id is null or date_due>private.business_today()+365 or interval_days is null or interval_days not between 1 and 365
      or op is null or op not in ('high_value','standard') then raise exception 'Enter a rack, interval, priority and first count date' using errcode='22023'; end if;
    if exists (select 1 from public.inventory_locations where company_id=actor.company_id and id<>rack.id and is_active
      and dealer_id is null and lower(location_name)=lower(rack.location_name)) then raise exception 'Use a distinct rack name for blind counting' using errcode='23514'; end if;
    insert into private.stock_count_schedules(company_id,rack_id,interval_days,priority,next_due,scheduled_by)
    values(actor.company_id,rack.id,interval_days,op,date_due,actor.actor_id)
    on conflict(company_id,rack_id) do update set interval_days=excluded.interval_days,priority=excluded.priority,
      next_due=excluded.next_due,scheduled_by=excluded.scheduled_by;
    return jsonb_build_object('message','Count schedule saved','id',rack.id);
  elsif p_command='counts.open' then
    perform private.ap4_need(actor.role,array['owner','admin','inventory_manager','factory_manager']);
    perform private.ap_keys(p_payload,array[]::text[]);
    return jsonb_build_object('message',format('%s blind counts opened',private.fs_open_stock_counts(actor.company_id,private.business_today())));
  elsif p_command='opening.sign' then
    perform private.ap4_need(actor.role,array['owner','admin','factory_manager']);
    perform private.ap_keys(p_payload,array['account','quantity','pieces','evidence']);
    evidence:=private.assurance_text(p_payload,'evidence',8,240);
    value:=private.assurance_number(p_payload,'quantity',0,1000000000,3);
    if p_payload?'pieces' then pieces:=private.assurance_number(p_payload,'pieces',0,1000000000,0); end if;
    select * into a from public.stock_ledger_accounts where (company_id,id)=(actor.company_id,private.ap_uuid(p_payload,'account')) for update;
    select id into last_id from public.stock_movements where (company_id,account_id)=(a.company_id,a.id) order by recorded_at desc,id desc limit 1;
    if not exists (select 1 from private.fs_stock_reconciliation r where (r.company_id,r.id)=(a.company_id,a.id)
      and r.state='opening_count_due' and r.ledger_quantity=value and (r.material_kind<>'finished_profile' or r.ledger_pieces=pieces)) then
      raise exception 'The opening count must match the current ledger and its bundle pieces' using errcode='23514';
    end if;
    insert into private.stock_opening_reviews(company_id,account_id,counted_quantity,counted_pieces,latest_movement_id,evidence,reviewed_by)
    values(a.company_id,a.id,value,pieces,last_id,evidence,actor.actor_id);
    return jsonb_build_object('message','Physical opening count signed','id',a.id);
  elsif p_command='transfer.document' then
    perform private.ap4_need(actor.role,array['owner','admin','accounts']);
    perform private.ap_keys(p_payload,array['transfer','type','reference']);
    op:=p_payload->>'type'; evidence:=private.assurance_text(p_payload,'reference',1,120);
    select * into t from public.stock_transfers where (company_id,id)=(actor.company_id,private.ap_uuid(p_payload,'transfer')) for update;
    if not found or t.status<>'requested' or op is null or op not in ('delivery_challan','tax_invoice') then
      raise exception 'Choose a requested transfer and record the approved document reference' using errcode='23514';
    end if;
    update public.stock_transfers set movement_document_type=op,movement_document_ref=evidence,
      document_confirmed_by=actor.actor_id,document_confirmed_at=clock_timestamp() where (company_id,id)=(t.company_id,t.id);
    return jsonb_build_object('message','Transfer document confirmed','id',t.id);
  end if;
  raise exception 'Unknown stock command' using errcode='22023';
end $$;

revoke all on private.stock_count_schedules,private.stock_reconciliation_runs,private.fs_stock_bundles,private.fs_packaging_balance_checks from public,anon,authenticated,service_role;
revoke all on function private.fs_sync_bundle_location(),private.fs_stock_transfer_scope(),private.fs_open_stock_counts(uuid,date),
  private.assurance_context(uuid,uuid,jsonb,boolean),private.assurance_context_before_stock_counts(uuid,uuid,jsonb,boolean) from public,anon,authenticated,service_role;
revoke all on function public.get_stock_workspace(text,integer,text,uuid,uuid),public.stock_workspace_command(text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.get_stock_workspace(text,integer,text,uuid,uuid),public.stock_workspace_command(text,jsonb) to authenticated;
commit;
