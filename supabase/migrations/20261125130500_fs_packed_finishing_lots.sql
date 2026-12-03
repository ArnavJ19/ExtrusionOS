begin;
set local lock_timeout = '5s';

alter table public.prepared_physical_bundles
  add column finishing_job_id uuid,
  add constraint fs_prepared_bundle_finishing_fk foreign key(company_id,finishing_job_id) references public.finishing_jobs(company_id,id),
  add constraint fs_prepared_bundle_staff_fk foreign key(company_id,recorded_by) references public.app_users(company_id,id) not valid;
alter table public.packing_list_items
  add column finishing_job_id uuid,
  add constraint fs_packing_finishing_fk foreign key(company_id,finishing_job_id) references public.finishing_jobs(company_id,id);
create index fs_packing_finishing_idx on public.packing_list_items(company_id,finishing_job_id) where finishing_job_id is not null;
create index fs_packing_production_idx on public.packing_list_items(company_id,production_job_id) where source_kind='production';
create index fs_prepared_finishing_idx on public.prepared_physical_bundles(company_id,finishing_job_id) where finishing_job_id is not null;

alter table public.production_billet_issues add constraint fs_billet_issue_staff_fk
  foreign key(company_id,issued_by) references public.app_users(company_id,id) not valid;

create function private.fs_finishing_pack_capacity(f public.finishing_jobs) returns numeric
language sql stable set search_path=pg_catalog as $$
  select case when private.fs_finishing_release_hold(f.company_id,f.id) is not null then 0 else least(
    coalesce(f.output_weight_kg,0),
    (select coalesce(sum(p.profile_weight_kg),0) from public.packaging_jobs p
      where (p.company_id,p.production_job_id,p.order_id)=(f.company_id,f.production_job_id,f.order_id) and p.status='completed'
        and (p.finishing_job_id=f.id or (p.finishing_job_id is null and not exists (select 1 from public.finishing_jobs sibling
          where (sibling.company_id,sibling.production_job_id)=(f.company_id,f.production_job_id) and sibling.id<>f.id
            and sibling.status in ('completed','rejected') and sibling.output_weight_kg>0)))
        and exists(select 1 from public.packaging_job_materials m where (m.company_id,m.job_id)=(p.company_id,p.id) and m.quantity_required>0)),
    case when coalesce((select is_enabled from public.feature_flags where company_id=f.company_id and module_name='quality_compliance'),true)
      then (select coalesce(sum(q.quantity_checked_kg),0) from public.quality_inspections q where (q.company_id,q.finishing_job_id)=(f.company_id,f.id)
        and q.status='approved') else coalesce(f.output_weight_kg,0) end
  ) end;
$$;

create function private.fs_resolve_packing_finishing(p_company uuid,p_job uuid,p_kind text,p_requested uuid) returns uuid
language plpgsql stable set search_path=pg_catalog as $$
declare v_finish text; v_receipt uuid; v_count bigint;
begin
  if p_kind='production' then
    select coalesce(finishing_type,'mill_finish') into v_finish from public.production_jobs where company_id=p_company and id=p_job;
  end if;
  if v_finish is null or v_finish='mill_finish' then
    if p_requested is not null then raise exception 'The selected material has no finishing receipt' using errcode='23514'; end if;
    return null;
  end if;
  select (array_agg(id order by id))[1],count(*) into v_receipt,v_count from public.finishing_jobs
  where company_id=p_company and production_job_id=p_job and status in ('completed','rejected') and output_weight_kg>0 and received_date is not null
    and (p_requested is null or id=p_requested);
  if v_count=0 then raise exception 'The accepted finishing receipt is unavailable for this source' using errcode='23514'; end if;
  if v_count>1 then raise exception 'Record the bundle against its exact finishing receipt before dispatch' using errcode='23514'; end if;
  return v_receipt;
end;
$$;

create function private.fs_assert_packing_finishing(p_company uuid,p_receipt uuid,p_weight numeric,p_packing_id uuid) returns void
language plpgsql set search_path=pg_catalog as $$
declare f public.finishing_jobs; v_used numeric;
begin
  if p_receipt is null then return; end if;
  select * into f from public.finishing_jobs where (company_id,id)=(p_company,p_receipt);
  if not found then raise exception 'The accepted finishing receipt is unavailable for this source' using errcode='23514'; end if;
  perform private.fs_lock_job_quality(p_company,f.production_job_id);
  if private.fs_finishing_release_hold(p_company,p_receipt) is not null then
    raise exception 'Current quality or custody evidence holds this finishing receipt' using errcode='23514';
  end if;
  if exists(select 1 from public.packing_list_items p where p.company_id=p_company and p.source_kind='production'
    and coalesce(p.production_job_id,p.source_line_id)=f.production_job_id and p.finishing_job_id is null and p.id is distinct from p_packing_id)
    and exists(select 1 from public.finishing_jobs s where (s.company_id,s.production_job_id)=(f.company_id,f.production_job_id)
      and s.id<>f.id and s.status in ('completed','rejected') and s.output_weight_kg>0) then
    raise exception 'Historical packing has no exact receipt on this production job. Reconcile it before shipping another lot.' using errcode='23514';
  end if;
  select coalesce(sum(p.net_weight_kg),0) into v_used from public.packing_list_items p
  where p.company_id=p_company and p.source_kind='production' and p.id is distinct from p_packing_id
    and (p.finishing_job_id=p_receipt or (p.finishing_job_id is null and coalesce(p.production_job_id,p.source_line_id)=f.production_job_id));
  if v_used+p_weight>private.fs_finishing_pack_capacity(f) then
    raise exception 'Measured bundle exceeds the remaining released and packed kilograms on this finishing receipt' using errcode='23514';
  end if;
end;
$$;

create function private.fs_bind_prepared_finishing() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare v_job uuid;
begin
  select production_job_id into v_job from public.production_job_lines
    where (company_id,allocation_id)=(new.company_id,new.source_line_id);
  new.finishing_job_id:=private.fs_resolve_packing_finishing(new.company_id,coalesce(v_job,new.source_line_id),
    new.source_kind,(new.payload->>'finishing_job_id')::uuid);
  perform private.fs_assert_packing_finishing(new.company_id,new.finishing_job_id,new.gross_weight_kg-new.tare_weight_kg,null);
  return new;
end;
$$;
create trigger fs_bind_prepared_finishing before insert on public.prepared_physical_bundles
  for each row execute function private.fs_bind_prepared_finishing();

create function private.fs_bind_packed_finishing() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare v_request uuid; v_receipt uuid; v_job uuid;
begin
  if new.source_kind is distinct from 'production' then
    select p.finishing_job_id into new.finishing_job_id from public.profile_stock_batches b
      join public.packaging_jobs p on (p.company_id,p.id)=(b.company_id,b.packaging_job_id)
    where (b.company_id,b.id)=(new.company_id,new.profile_stock_batch_id);
    return new;
  end if;
  if tg_op='UPDATE' then
    v_request:=old.finishing_job_id;
    if v_request is not null and new.finishing_job_id is distinct from v_request then
      raise exception 'The retained finishing lot cannot be changed' using errcode='23514';
    end if;
  else
    select finishing_job_id into v_request from public.prepared_physical_bundles
      where company_id=new.company_id and upper(bundle_number)=upper(new.bundle_number);
  end if;
  select production_job_id into v_job from public.production_job_lines where (company_id,allocation_id)=(new.company_id,new.source_line_id);
  v_receipt:=private.fs_resolve_packing_finishing(new.company_id,coalesce(new.production_job_id,v_job,new.source_line_id),new.source_kind,v_request);
  perform private.fs_assert_packing_finishing(new.company_id,v_receipt,new.gross_weight_kg-new.tare_weight_kg,new.id);
  new.finishing_job_id:=v_receipt;
  return new;
end;
$$;
create trigger zzzz_fs_bind_packed_finishing before insert or update of finishing_job_id,source_kind,source_line_id,production_job_id,
  profile_stock_batch_id,gross_weight_kg,tare_weight_kg on public.packing_list_items for each row execute function private.fs_bind_packed_finishing();

create function private.fs_check_finishing_at_dispatch() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare b public.packing_list_items; v_receipt uuid;
begin
  for b in select * from public.packing_list_items where company_id=new.company_id and dispatch_id=new.id
    and source_kind='production' order by production_job_id,id loop
    v_receipt:=private.fs_resolve_packing_finishing(new.company_id,coalesce(b.production_job_id,b.source_line_id),b.source_kind,b.finishing_job_id);
    perform private.fs_assert_packing_finishing(new.company_id,v_receipt,b.net_weight_kg,b.id);
  end loop;
  return new;
end;
$$;
create trigger ab_fs_finish_dispatch_guard before update of delivery_status on public.dispatches for each row
  when (old.delivery_status='pending' and new.delivery_status='dispatched') execute function private.fs_check_finishing_at_dispatch();

do $patch$
declare d text:=pg_get_functiondef('public.physical_bundle_command(text,jsonb)'::regprocedure);
begin
  if strpos(d,$old$'number_of_pieces','net_length_m','gross_weight_kg','tare_weight_kg']<>'{}'$old$)=0 then
    raise exception 'Bundle preparation command anchor is missing';
  end if;
  execute replace(d,$old$'number_of_pieces','net_length_m','gross_weight_kg','tare_weight_kg']<>'{}'$old$,
    $new$'number_of_pieces','net_length_m','gross_weight_kg','tare_weight_kg','finishing_job_id']<>'{}'$new$);
end;
$patch$;

create function public.get_finishing_packing_sources(p_order uuid,p_source uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch']); j uuid;
begin
  select production_job_id into j from public.production_job_lines where company_id=c and allocation_id=p_source;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.received_date,r.id),'[]') from (
    select f.id,f.received_date,coalesce(v.vendor_name,'In-house') vendor_name,
      greatest(private.fs_finishing_pack_capacity(f)-coalesce(p.used,0),0) available_kg
    from public.finishing_jobs f left join public.vendors v on (v.company_id,v.id)=(f.company_id,f.vendor_id)
    left join lateral (select sum(net_weight_kg) used from public.packing_list_items where company_id=c and finishing_job_id=f.id and source_kind='production') p on true
    where (f.company_id,f.order_id,f.production_job_id)=(c,p_order,coalesce(j,p_source))
      and f.status in ('completed','rejected') and f.output_weight_kg>0 and f.received_date is not null
    order by f.received_date,f.id limit 101) r);
end;
$$;
revoke all on function private.fs_finishing_pack_capacity(public.finishing_jobs), private.fs_resolve_packing_finishing(uuid,uuid,text,uuid),
  private.fs_assert_packing_finishing(uuid,uuid,numeric,uuid), private.fs_bind_prepared_finishing(),private.fs_bind_packed_finishing(),
  private.fs_check_finishing_at_dispatch(),public.get_finishing_packing_sources(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_finishing_packing_sources(uuid,uuid) to authenticated;

commit;
