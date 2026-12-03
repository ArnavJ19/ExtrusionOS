-- FS-109 expand: concrete physical lot keys are derived only from reviewed
-- identity links. Unmapped historical lots remain explicitly unresolved.
begin;
set local lock_timeout='5s';
do $$ declare table_name text; begin
  foreach table_name in array array['lab_requests','incoming_stock_releases'] loop
    execute format('alter table public.%I add column canonical_foundry_batch_id uuid, add column canonical_outsourced_batch_id uuid',table_name);
    execute format('alter table public.%I add constraint %I foreign key(company_id,canonical_foundry_batch_id) references public.foundry_batches(company_id,id) on delete restrict',table_name,'fs_'||table_name||'_physical_foundry_fk');
    execute format('alter table public.%I add constraint %I foreign key(company_id,canonical_outsourced_batch_id) references public.outsourced_billet_batches(company_id,id) on delete restrict',table_name,'fs_'||table_name||'_physical_outsourced_fk');
    execute format('alter table public.%I add constraint %I check(canonical_foundry_batch_id is null or canonical_outsourced_batch_id is null)',table_name,'fs_'||table_name||'_one_physical_source');
    execute format('create index %I on public.%I(company_id,canonical_foundry_batch_id) where canonical_foundry_batch_id is not null','fs_'||table_name||'_physical_foundry_idx',table_name);
    execute format('create index %I on public.%I(company_id,canonical_outsourced_batch_id) where canonical_outsourced_batch_id is not null','fs_'||table_name||'_physical_outsourced_idx',table_name);
  end loop;
end $$;
create function private.fs_bind_canonical_billet_lot() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare link public.billet_lot_identity_links;
begin
  if new.billet_batch_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.company_id::text||':fs-lot-quality:'||new.billet_batch_id::text,0));
    select * into link from public.billet_lot_identity_links where company_id=new.company_id and legacy_billet_batch_id=new.billet_batch_id;
  end if;
  if (new.canonical_foundry_batch_id is not null and new.canonical_foundry_batch_id is distinct from link.foundry_batch_id)
    or (new.canonical_outsourced_batch_id is not null and new.canonical_outsourced_batch_id is distinct from link.outsourced_batch_id) then
    raise exception 'Physical lot keys must come from the reviewed legacy identity link' using errcode='23514'; end if;
  if tg_op='UPDATE' and (old.canonical_foundry_batch_id is not null or old.canonical_outsourced_batch_id is not null)
    and row(new.company_id,new.billet_batch_id) is distinct from row(old.company_id,old.billet_batch_id) then
    raise exception 'A laboratory or incoming release cannot be reassigned after physical identity is established' using errcode='23514'; end if;
  new.canonical_foundry_batch_id:=link.foundry_batch_id;
  new.canonical_outsourced_batch_id:=link.outsourced_batch_id;
  return new;
end $$;
revoke all on function private.fs_bind_canonical_billet_lot() from public,anon,authenticated;
create trigger zz_fs_canonical_billet_lot before insert or update on public.lab_requests for each row execute function private.fs_bind_canonical_billet_lot();
create trigger zz_fs_canonical_billet_lot before insert or update on public.incoming_stock_releases for each row execute function private.fs_bind_canonical_billet_lot();
update public.lab_requests r set canonical_foundry_batch_id=l.foundry_batch_id,canonical_outsourced_batch_id=l.outsourced_batch_id
  from public.billet_lot_identity_links l where (r.company_id,r.billet_batch_id)=(l.company_id,l.legacy_billet_batch_id);
update public.incoming_stock_releases r set canonical_foundry_batch_id=l.foundry_batch_id,canonical_outsourced_batch_id=l.outsourced_batch_id
  from public.billet_lot_identity_links l where (r.company_id,r.billet_batch_id)=(l.company_id,l.legacy_billet_batch_id);
create function private.fs_propagate_billet_identity() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  -- Laboratory edits acquire their row before the shared quality lock. Let
  -- these updates do the same in their BEFORE trigger; taking the quality
  -- lock first here would invert that order during a concurrent edit.
  update public.lab_requests set canonical_foundry_batch_id=new.foundry_batch_id,canonical_outsourced_batch_id=new.outsourced_batch_id
    where company_id=new.company_id and billet_batch_id=new.legacy_billet_batch_id;
  update public.incoming_stock_releases set canonical_foundry_batch_id=new.foundry_batch_id,canonical_outsourced_batch_id=new.outsourced_batch_id
    where company_id=new.company_id and billet_batch_id=new.legacy_billet_batch_id;
  return new;
end $$;
revoke all on function private.fs_propagate_billet_identity() from public,anon,authenticated;
create trigger zz_fs_billet_identity_consumers after insert on public.billet_lot_identity_links for each row execute function private.fs_propagate_billet_identity();

-- Keep the existing audited reconciliation implementation behind one public
-- entry point. Lock its consumers before the shared quality key and before
-- the legacy/physical source rows; laboratory writes use the same row/key
-- order. New laboratory inserts wait on the key and see the committed link.
alter function public.reconcile_billet_lot_identity(uuid,uuid,uuid,text) set schema private;
revoke all on function private.reconcile_billet_lot_identity(uuid,uuid,uuid,text) from public,anon,authenticated;
create function public.reconcile_billet_lot_identity(p_legacy uuid,p_foundry uuid,p_outsourced uuid,p_reason text) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id();
begin
  if c is null or auth.uid() is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager') then
    raise exception 'Only stores management can reconcile billet identity' using errcode='42501'; end if;
  perform 1 from public.lab_requests where company_id=c and billet_batch_id=p_legacy order by id for update;
  perform 1 from public.incoming_stock_releases where company_id=c and billet_batch_id=p_legacy order by id for update;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-lot-quality:'||p_legacy::text,0));
  return private.reconcile_billet_lot_identity(p_legacy,p_foundry,p_outsourced,p_reason);
end $$;
revoke all on function public.reconcile_billet_lot_identity(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.reconcile_billet_lot_identity(uuid,uuid,uuid,text) to authenticated;

-- FS-113: changing an order-line key after metal or output exists rewrites
-- genealogy. Retain legitimate scheduling/notes and pre-issue replanning.
create function private.fs_protect_started_job_source() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if row(new.company_id,new.order_id,new.profile_id,new.source_record_id,new.source_line_id)
    is not distinct from row(old.company_id,old.order_id,old.profile_id,old.source_record_id,old.source_line_id) then return new; end if;
  if exists(select 1 from public.production_billet_issues where company_id=old.company_id and production_job_id=old.id)
    or exists(select 1 from public.profile_stock_batches where company_id=old.company_id and production_job_id=old.id)
    or exists(select 1 from public.quality_inspections where company_id=old.company_id and production_job_id=old.id) then
    raise exception 'This job has physical or inspection history. Its source order line cannot be reassigned' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_protect_started_job_source() from public,anon,authenticated;
create trigger aa_fs_started_job_source before update on public.production_jobs for each row execute function private.fs_protect_started_job_source();

create function public.get_production_line_link_health(p_page integer default 1,p_search text default '',p_direction text default 'asc') returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); result jsonb; total bigint;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','production_manager','factory_manager') then raise exception 'Production source review is restricted to management' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or p_search is null or length(p_search)>100 or p_direction is null or p_direction not in ('asc','desc') then raise exception 'Invalid source review page'; end if;
  select count(*) into total from public.production_jobs j where company_id=c and job_number ilike '%'||p_search||'%' and not exists(
    select 1 from public.production_job_lines l where l.company_id=c and l.production_job_id=j.id);
  select coalesce(jsonb_agg(x),'[]') into result from (select j.id,j.job_number,j.order_id,j.source_line_id,j.status
    from public.production_jobs j where company_id=c and job_number ilike '%'||p_search||'%' and not exists(
      select 1 from public.production_job_lines l where l.company_id=c and l.production_job_id=j.id)
    order by case when p_direction='asc' then j.job_number end asc,case when p_direction='desc' then j.job_number end desc,j.id limit 10 offset(p_page-1)*10) x;
  return jsonb_build_object('rows',result,'total',total,'page',p_page,'page_size',10);
end $$;
revoke all on function public.get_production_line_link_health(integer,text,text) from public,anon;
grant execute on function public.get_production_line_link_health(integer,text,text) to authenticated;
commit;
