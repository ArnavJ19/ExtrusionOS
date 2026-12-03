begin;
set local lock_timeout = '5s';

insert into public.entity_types(type_key,table_name,display_label,page_url_pattern) values
  ('machine','machines','Machine','/machines/{id}'),
  ('breakdown_log','breakdown_logs','Breakdown','/maintenance/breakdowns/{id}'),
  ('company','companies','Company','/settings');

create or replace function private.fs_check_entity_reference(p_company uuid,p_type text,p_id uuid,p_require_registered boolean default true)
returns text
language plpgsql security definer set search_path=pg_catalog as $$
declare entry public.entity_types; found_id uuid; live_filter text:='';
begin
  if nullif(btrim(p_type),'') is null and p_id is null then return null; end if;
  select * into entry from public.entity_types where type_key=lower(btrim(p_type)) or table_name=lower(btrim(p_type));
  if not found then
    if p_require_registered then raise exception 'This record type has not been registered; choose a supported source' using errcode='23514'; end if;
    return null;
  end if;
  if p_id is null then raise exception 'A registered record type requires its source identifier' using errcode='23514'; end if;
  if entry.type_key='company' then
    select id into found_id from public.companies where id=p_company and id=p_id for key share;
  else
    if exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||entry.table_name) and attname='deleted_at' and not attisdropped) then
      live_filter:=' and deleted_at is null';
    end if;
    execute format('select id from public.%I where company_id=$1 and id=$2%s for key share',entry.table_name,live_filter) into found_id using p_company,p_id;
  end if;
  if found_id is null then raise exception 'The linked % does not exist in this company',entry.display_label using errcode='23503'; end if;
  return entry.type_key;
end $$;

create view private.fs_record_source_links as
select 'tasks'::text source_table,id,company_id,related_entity_type entity_type,related_entity_id entity_id,created_at
  from public.tasks where related_entity_type is not null or related_entity_id is not null
union all select 'notifications',id,company_id,related_entity_type,related_entity_id,created_at
  from public.notifications where related_entity_type is not null or related_entity_id is not null
union all select 'documents',id,company_id,related_entity_type,related_entity_id,created_at from public.documents
union all select 'technical_documents',id,company_id,linked_entity_type,linked_entity_id,created_at from public.technical_documents;
revoke all on private.fs_record_source_links from public,anon,authenticated;

-- Validate the registered source after the producer transaction can write both
-- records. Keep the document's stored type for existing readers and imports.
create function private.fs_validate_document_entity_source() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare source private.fs_record_source_links;
begin
  select * into source from private.fs_record_source_links where source_table=tg_table_name and id=new.id and company_id=new.company_id;
  if found then
    perform private.fs_check_entity_reference(source.company_id,source.entity_type,source.entity_id,false);
  end if;
  return null;
end $$;
revoke all on function private.fs_validate_document_entity_source() from public,anon,authenticated;
create constraint trigger fs_document_entity_source after insert or update of company_id,related_entity_type,related_entity_id
  on public.documents deferrable initially deferred for each row execute function private.fs_validate_document_entity_source();
create constraint trigger fs_technical_document_entity_source after insert or update of company_id,linked_entity_type,linked_entity_id
  on public.technical_documents deferrable initially deferred for each row execute function private.fs_validate_document_entity_source();

create or replace function public.get_entity_reference_health(p_page integer default 1,p_search text default '',p_direction text default 'desc')
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare company uuid:=private.get_current_user_company_id(); src record; entry public.entity_types;
  present boolean; state text; items jsonb:='[]'; total bigint; live_filter text;
begin
  if company is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Entity reference review is restricted to owner and admin' using errcode='42501'; end if;
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search)>100 or
      p_direction is null or p_direction not in ('asc','desc') then raise exception 'Invalid reference review page' using errcode='22023'; end if;
  select count(*) into total from private.fs_record_source_links where company_id=company and coalesce(entity_type,'') ilike '%'||p_search||'%';
  for src in select source_table,id,entity_type,entity_id,created_at from private.fs_record_source_links
    where company_id=company and coalesce(entity_type,'') ilike '%'||p_search||'%'
    order by case when p_direction='asc' then created_at end asc,case when p_direction='desc' then created_at end desc,source_table,id
    limit 10 offset(p_page-1)*10 loop
    select * into entry from public.entity_types where type_key=lower(btrim(src.entity_type)) or table_name=lower(btrim(src.entity_type));
    state:='unregistered';
    if found then
      live_filter:='';
      if entry.type_key='company' then
        present:=src.entity_id is not distinct from company;
      else
        if exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||entry.table_name) and attname='deleted_at' and not attisdropped) then
          live_filter:=' and deleted_at is null';
        end if;
        execute format('select exists(select 1 from public.%I where company_id=$1 and id=$2%s)',entry.table_name,live_filter)
          into present using company,src.entity_id;
      end if;
      state:=case when present then 'valid' else 'missing_source' end;
    end if;
    items:=items||jsonb_build_array(to_jsonb(src)||jsonb_build_object('state',state,'canonical_type',entry.type_key));
  end loop;
  return jsonb_build_object('rows',items,'total',total,'page',p_page,'page_size',10,
    'scope','Registered source types on tasks, notifications and documents. Legacy source types without a registry entry remain visible for review.');
end $$;

commit;
