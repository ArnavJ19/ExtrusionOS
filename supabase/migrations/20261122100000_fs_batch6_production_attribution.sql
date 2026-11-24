begin;
set local lock_timeout = '5s';

-- The line key records origin. A later reservation or sale may belong to a different order.
alter table public.profile_stock_batches add column production_order_item_id uuid;
alter table public.profile_stock_batches add constraint fs_profile_stock_job_line_fk
  foreign key(company_id,production_job_id,production_order_item_id)
  references public.production_job_lines(company_id,production_job_id,order_item_id) on delete restrict;
alter table public.profile_stock_batches add constraint fs_profile_stock_job_line_requires_job
  check(production_order_item_id is null or production_job_id is not null);
create index fs_profile_stock_job_line_idx on public.profile_stock_batches(company_id,production_job_id,production_order_item_id)
  where production_order_item_id is not null;

alter table public.packing_list_items add column production_job_id uuid;
alter table public.packing_list_items add constraint fs_packed_production_job_line_fk
  foreign key(company_id,production_job_id,order_item_id)
  references public.production_job_lines(company_id,production_job_id,order_item_id) on delete restrict;
alter table public.packing_list_items add constraint fs_packed_production_source_check
  check(production_job_id is null or
    (source_kind is not distinct from 'production' and source_line_id is not distinct from production_job_id and order_item_id is not null));
create index fs_packed_production_job_line_idx on public.packing_list_items(company_id,production_job_id,order_item_id)
  where production_job_id is not null;

create function private.fs_exact_production_order_line(p_company uuid,p_job uuid,p_profile uuid,p_order uuid default null)
returns uuid language sql stable set search_path=pg_catalog as $$
  select line.order_item_id
  from public.production_jobs job
  join public.production_job_lines line on (line.company_id,line.production_job_id,line.order_item_id) =
    (job.company_id,job.id,job.source_line_id)
  join public.order_items item on (item.company_id,item.id,item.order_id,item.profile_id) =
    (job.company_id,line.order_item_id,job.order_id,job.profile_id)
  where job.company_id=p_company and job.id=p_job and job.profile_id=p_profile
    and (p_order is null or job.order_id=p_order)
    and (job.source_record_id is null or job.source_record_id=job.order_id)
    and not exists(select 1 from public.production_job_lines other where other.company_id=p_company
      and other.production_job_id=p_job and other.order_item_id<>line.order_item_id)
$$;
revoke all on function private.fs_exact_production_order_line(uuid,uuid,uuid,uuid) from public,anon,authenticated;

create function private.fs_attribute_production_stock()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare line uuid;
begin
  if tg_op='UPDATE' then
    if old.production_order_item_id is not null and
      row(new.company_id,new.production_job_id,new.profile_id,new.production_order_item_id) is distinct from
      row(old.company_id,old.production_job_id,old.profile_id,old.production_order_item_id) then
      raise exception 'Recorded production stock attribution is immutable' using errcode='23514';
    end if;
    if row(new.company_id,new.production_job_id,new.profile_id,new.production_order_item_id) is not distinct from
      row(old.company_id,old.production_job_id,old.profile_id,old.production_order_item_id) then return new; end if;
  end if;
  line:=private.fs_exact_production_order_line(new.company_id,new.production_job_id,new.profile_id);
  if new.production_order_item_id is not null and new.production_order_item_id is distinct from line then
    raise exception 'Stock attribution must match the producing job and order line' using errcode='23514';
  end if;
  new.production_order_item_id:=line;
  return new;
end $$;
revoke all on function private.fs_attribute_production_stock() from public,anon,authenticated;
create trigger fs_attribute_production_stock before insert or update of company_id,production_job_id,profile_id,production_order_item_id
  on public.profile_stock_batches for each row execute function private.fs_attribute_production_stock();

create function private.fs_attribute_direct_packing()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare
  dispatch_order uuid;
  line uuid;
begin
  if new.source_kind is distinct from 'production' then new.production_job_id:=null; return new; end if;
  if tg_op='UPDATE' and row(new.company_id,new.dispatch_id,new.profile_id,new.source_kind,new.source_line_id,new.order_item_id) is not distinct from
    row(old.company_id,old.dispatch_id,old.profile_id,old.source_kind,old.source_line_id,old.order_item_id)
    and new.production_job_id is not distinct from old.production_job_id then return new; end if;
  select order_id into dispatch_order from public.dispatches where company_id=new.company_id and id=new.dispatch_id;
  new.production_job_id:=null;
  if dispatch_order is null then return new; end if;
  -- Commercial lineage runs first and remains the authority for order_item_id.
  line:=private.fs_exact_production_order_line(new.company_id,new.source_line_id,new.profile_id,dispatch_order);
  if line is null then return new; end if;
  if new.order_item_id is distinct from line then
    raise exception 'The bundle belongs to a different production order line' using errcode='23514';
  end if;
  new.production_job_id:=new.source_line_id;
  return new;
end $$;
revoke all on function private.fs_attribute_direct_packing() from public,anon,authenticated;
create trigger zz_fs_attribute_direct_packing before insert or update of company_id,dispatch_id,profile_id,source_kind,source_line_id,order_item_id,production_job_id
  on public.packing_list_items for each row execute function private.fs_attribute_direct_packing();

-- Preserve the referenced allocation when only the planned quantity changes.
create or replace function private.fs_sync_job_line() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' and new.source_line_id is not distinct from old.source_line_id
    and new.planned_quantity_kg is not distinct from old.planned_quantity_kg then return new; end if;
  delete from public.production_job_lines where company_id=new.company_id and production_job_id=new.id
    and order_item_id is distinct from new.source_line_id;
  if new.source_line_id is not null then
    insert into public.production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg,linked_by)
    values(new.company_id,new.id,new.source_line_id,greatest(coalesce(new.planned_quantity_kg,0),0),auth.uid())
    on conflict(company_id,production_job_id,order_item_id) do update set planned_quantity_kg=excluded.planned_quantity_kg;
  end if;
  if auth.uid() is not null then
    insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(new.company_id,auth.uid(),'production_line_linked','production_job',new.id,
      jsonb_build_object('order_item_id',new.source_line_id,'planned_quantity_kg',new.planned_quantity_kg,
        'prior_order_item_id',case when tg_op='UPDATE' then old.source_line_id end,
        'prior_planned_quantity_kg',case when tg_op='UPDATE' then old.planned_quantity_kg end));
  end if;
  return new;
end $$;

commit;
