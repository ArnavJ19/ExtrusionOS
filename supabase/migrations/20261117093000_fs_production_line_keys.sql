-- FS-113 expand stage: exact line keys and bounded split planning. Multi-line
-- output attribution is not exposed while legacy readers use one source line.
begin;
set local lock_timeout='5s';
create unique index if not exists fs_order_line_identity_key on public.order_items(company_id,order_id,profile_id,id);
alter table public.production_jobs add constraint fs_job_order_line_fk
  foreign key(company_id,order_id,profile_id,source_line_id)
  references public.order_items(company_id,order_id,profile_id,id) on delete restrict not valid;
create unique index if not exists fs_job_line_parent_key on public.production_jobs(company_id,id);
create table public.production_job_lines (
  company_id uuid not null references public.companies(id) on delete restrict,
  production_job_id uuid not null, order_item_id uuid not null,
  planned_quantity_kg numeric(14,3) not null check(planned_quantity_kg>=0),
  linked_at timestamptz not null default now(), linked_by uuid references public.app_users(id) on delete restrict,
  primary key(company_id,production_job_id,order_item_id),
  foreign key(company_id,production_job_id) references public.production_jobs(company_id,id) on delete restrict,
  foreign key(company_id,order_item_id) references public.order_items(company_id,id) on delete restrict
);
create index fs_job_lines_order_idx on public.production_job_lines(company_id,order_item_id,production_job_id);
alter table public.production_job_lines enable row level security;
revoke all on public.production_job_lines from public,anon,authenticated;
grant select on public.production_job_lines to authenticated;
create policy fs_job_lines_read on public.production_job_lines for select to authenticated
  using(company_id=(select private.get_current_user_company_id())
    and (select private.get_current_user_role()) in ('owner','admin','production_manager','factory_manager','production','quality','dispatch_manager','dispatch','accounts','sales_manager','sales','inventory_manager','viewer'));
insert into public.production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg,linked_at,linked_by)
select j.company_id,j.id,i.id,greatest(coalesce(j.planned_quantity_kg,0),0),j.created_at,
  case when exists(select 1 from public.app_users u where u.id=j.created_by and u.company_id=j.company_id) then j.created_by end
from public.production_jobs j join public.order_items i
  on (i.company_id,i.order_id,i.profile_id,i.id)=(j.company_id,j.order_id,j.profile_id,j.source_line_id);

create function private.fs_validate_job_line() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare line public.order_items;
begin
  if tg_op='UPDATE' and row(new.company_id,new.order_id,new.profile_id,new.source_line_id,new.source_record_id,new.planned_quantity_kg)
    is not distinct from row(old.company_id,old.order_id,old.profile_id,old.source_line_id,old.source_record_id,old.planned_quantity_kg) then
    return new; -- Scheduling and notes remain usable on unresolved historical jobs.
  end if;
  if new.source_line_id is null then
    if (tg_op='INSERT' or new.planned_quantity_kg is distinct from old.planned_quantity_kg or new.source_line_id is distinct from old.source_line_id)
      and exists(select 1 from public.order_items where company_id=new.company_id and order_id=new.order_id) then
      raise exception 'Select the exact order line before planning production' using errcode='23514';
    end if;
    return new;
  end if;
  select * into line from public.order_items where (company_id,order_id,profile_id,id)=(new.company_id,new.order_id,new.profile_id,new.source_line_id) for update;
  if not found then raise exception 'The production source line must match this company, order and profile' using errcode='23503'; end if;
  if new.source_record_id is not null and new.source_record_id<>new.order_id then raise exception 'Production source record must be the source order' using errcode='23514'; end if;
  -- The existing production commitment guard owns remaining-quantity arithmetic,
  -- including stock coverage and completed actuals. Do not duplicate that policy.
  return new;
end $$;
revoke all on function private.fs_validate_job_line() from public,anon,authenticated;
create trigger zz_fs_job_line before insert or update on public.production_jobs
  for each row execute function private.fs_validate_job_line();

create function private.fs_sync_job_line() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if tg_op='UPDATE' and new.source_line_id is not distinct from old.source_line_id
    and new.planned_quantity_kg is not distinct from old.planned_quantity_kg then return new; end if;
  delete from public.production_job_lines where company_id=new.company_id and production_job_id=new.id;
  if new.source_line_id is not null then
    insert into public.production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg,linked_by)
      values(new.company_id,new.id,new.source_line_id,greatest(coalesce(new.planned_quantity_kg,0),0),auth.uid());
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
revoke all on function private.fs_sync_job_line() from public,anon,authenticated;
create trigger zz_fs_job_line_projection after insert or update on public.production_jobs
  for each row execute function private.fs_sync_job_line();
do $$ begin
  if not exists(select 1 from public.production_jobs j where j.source_line_id is not null and not exists(
    select 1 from public.order_items i where (i.company_id,i.order_id,i.profile_id,i.id)=(j.company_id,j.order_id,j.profile_id,j.source_line_id))) then
    alter table public.production_jobs validate constraint fs_job_order_line_fk;
  else raise notice 'FS-113: unresolved job source IDs preserved; reconcile before validating'; end if;
end $$;
commit;
