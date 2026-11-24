-- FS-117 expand stage: a sealed registry for core links. Unregistered legacy
-- domains are reported, not guessed or silently rebound to similarly named tables.
begin;
set local lock_timeout='5s';
create table public.entity_types (
  type_key text primary key check(type_key ~ '^[a-z][a-z0-9_]+$'),
  table_name text not null unique check(table_name ~ '^[a-z][a-z0-9_]+$'),
  display_label text not null, page_url_pattern text not null check(page_url_pattern ~ '^/[a-z0-9_/{}/-]+$')
);
insert into public.entity_types values
 ('order','orders','Order','/orders/{id}'),('quote','quotes','Quotation','/quotes/{id}'),
 ('invoice','invoices','Invoice','/invoices/{id}'),('task','tasks','Task','/tasks/{id}'),
 ('production_job','production_jobs','Production job','/production/{id}'),
 ('inventory_item','inventory_items','Inventory item','/inventory/{id}'),('die','dies','Die','/dies/{id}'),
 ('dispatch','dispatches','Dispatch','/dispatches/{id}'),('quality_inspection','quality_inspections','Quality inspection','/quality/{id}'),
 ('customer','customers','Customer','/customers/{id}'),('dealer_order','dealer_orders','Dealer order','/dealer-orders/{id}'),
 ('profile','aluminium_profiles','Profile','/profiles/{id}'),('vendor','vendors','Vendor','/vendors/{id}'),
 ('foundry_batch','foundry_batches','Foundry heat','/foundry/{id}'),
 ('purchase_receipt','purchase_receipts','Purchase receipt weighing','/inventory/weighing/purchase_receipt/{id}'),
 ('app_user','app_users','Staff access','/settings/access'),('invitation','invitations','Staff invitation','/settings/access');
alter table public.entity_types enable row level security;
revoke all on public.entity_types from public,anon,authenticated;
grant select on public.entity_types to authenticated;
create policy fs_entity_types_read on public.entity_types for select to authenticated using((select private.get_current_user_company_id()) is not null);

create function private.fs_check_entity_reference(p_company uuid,p_type text,p_id uuid,p_require_registered boolean default true) returns text
language plpgsql security definer set search_path=public,private as $$
declare entry public.entity_types; found_id uuid; live_filter text:='';
begin
  if nullif(btrim(p_type),'') is null and p_id is null then return null; end if;
  select * into entry from public.entity_types where type_key=lower(btrim(p_type)) or table_name=lower(btrim(p_type));
  if not found then
    if p_require_registered then raise exception 'This record type has not been registered; choose a supported source' using errcode='23514'; end if;
    return null;
  end if;
  if p_id is null then raise exception 'A registered record type requires its source identifier' using errcode='23514'; end if;
  if exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||entry.table_name) and attname='deleted_at' and not attisdropped) then live_filter:=' and deleted_at is null'; end if;
  execute format('select id from public.%I where company_id=$1 and id=$2%s for key share',entry.table_name,live_filter) into found_id using p_company,p_id;
  if found_id is null then raise exception 'The linked % does not exist in this company',entry.display_label using errcode='23503'; end if;
  return entry.type_key;
end $$;
revoke all on function private.fs_check_entity_reference(uuid,text,uuid,boolean) from public,anon,authenticated;
create function private.fs_validate_core_entity_link() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare canonical text;
begin
  if tg_op='UPDATE' and row(new.company_id,new.related_entity_type,new.related_entity_id)
    is not distinct from row(old.company_id,old.related_entity_type,old.related_entity_id) then return new; end if;
  select type_key into canonical from public.entity_types where type_key=lower(btrim(new.related_entity_type)) or table_name=lower(btrim(new.related_entity_type));
  if canonical is not null then
    if new.related_entity_id is null then raise exception 'A registered record type requires its source identifier' using errcode='23514'; end if;
    new.related_entity_type:=canonical;
  end if;
  return new;
end $$;
revoke all on function private.fs_validate_core_entity_link() from public,anon,authenticated;
create trigger zz_fs_core_entity_link before insert or update on public.tasks for each row execute function private.fs_validate_core_entity_link();
create trigger zz_fs_core_entity_link before insert or update on public.notifications for each row execute function private.fs_validate_core_entity_link();

-- Notifications may be created by a BEFORE trigger on their source. Validate
-- final existence at transaction end, after the parent is actually inserted.
create function private.fs_validate_final_entity_source() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare current_record record;
begin
  if tg_op='UPDATE' and row(new.company_id,new.related_entity_type,new.related_entity_id)
    is not distinct from row(old.company_id,old.related_entity_type,old.related_entity_id) then return null; end if;
  execute format('select company_id,related_entity_type,related_entity_id from public.%I where id=$1',tg_table_name) into current_record using new.id;
  if current_record is not null then
    perform private.fs_check_entity_reference(current_record.company_id,current_record.related_entity_type,current_record.related_entity_id,false);
  end if;
  return null;
end $$;
revoke all on function private.fs_validate_final_entity_source() from public,anon,authenticated;
create constraint trigger fs_core_entity_source after insert or update on public.tasks deferrable initially deferred
  for each row execute function private.fs_validate_final_entity_source();
create constraint trigger fs_core_entity_source after insert or update on public.notifications deferrable initially deferred
  for each row execute function private.fs_validate_final_entity_source();

create function public.get_entity_reference_health(p_page integer default 1,p_search text default '',p_direction text default 'desc') returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); r record; entry public.entity_types; present boolean; state text; rows jsonb:='[]'; total bigint; live_filter text;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then raise exception 'Entity reference review is restricted to owner and admin' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or p_search is null or length(p_search)>100 or p_direction is null or p_direction not in ('asc','desc') then raise exception 'Invalid reference review page'; end if;
  select count(*) into total from (
    select related_entity_type from public.tasks where company_id=c and (related_entity_type is not null or related_entity_id is not null)
    union all select related_entity_type from public.notifications where company_id=c and (related_entity_type is not null or related_entity_id is not null)
  ) x where coalesce(related_entity_type,'') ilike '%'||p_search||'%';
  for r in select * from (
      select 'tasks' source_table,id,related_entity_type entity_type,related_entity_id entity_id,created_at from public.tasks where company_id=c and (related_entity_type is not null or related_entity_id is not null)
      union all select 'notifications',id,related_entity_type,related_entity_id,created_at from public.notifications where company_id=c and (related_entity_type is not null or related_entity_id is not null)
    ) x where coalesce(entity_type,'') ilike '%'||p_search||'%' order by case when p_direction='asc' then created_at end asc,case when p_direction='desc' then created_at end desc,source_table,id limit 10 offset(p_page-1)*10 loop
    select * into entry from public.entity_types where type_key=lower(btrim(r.entity_type)) or table_name=lower(btrim(r.entity_type));
    state:='unregistered';
    if found then
      live_filter:='';
      if exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||entry.table_name) and attname='deleted_at' and not attisdropped) then live_filter:=' and deleted_at is null'; end if;
      execute format('select exists(select 1 from public.%I where company_id=$1 and id=$2%s)',entry.table_name,live_filter) into present using c,r.entity_id;
      state:=case when present then 'valid' else 'missing_source' end;
    end if;
    rows:=rows||jsonb_build_array(to_jsonb(r)||jsonb_build_object('state',state,'canonical_type',entry.type_key));
  end loop;
  return jsonb_build_object('rows',rows,'total',total,'page',p_page,'page_size',10,
    'scope','Core registered types on tasks and notifications only. Unregistered legacy domains and other polymorphic tables still require reviewed registration and migration.');
end $$;
revoke all on function public.get_entity_reference_health(integer,text,text) from public,anon;
grant execute on function public.get_entity_reference_health(integer,text,text) to authenticated;
commit;
