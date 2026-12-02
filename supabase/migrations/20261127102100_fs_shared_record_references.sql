begin;
set local lock_timeout = '5s';

insert into public.entity_types(type_key, table_name, display_label, page_url_pattern) values
  ('customer_project', 'customer_projects', 'Customer project', '/customers/projects/{id}')
on conflict (type_key) do nothing;

-- Keep the existing reference sources alongside links used by staff and documents.
create or replace view private.fs_record_source_links as
select 'tasks'::text source_table,id,company_id,related_entity_type entity_type,related_entity_id entity_id,created_at
  from public.tasks where related_entity_type is not null or related_entity_id is not null
union all select 'notifications',id,company_id,related_entity_type,related_entity_id,created_at
  from public.notifications where related_entity_type is not null or related_entity_id is not null
union all select 'documents',id,company_id,related_entity_type,related_entity_id,created_at from public.documents
union all select 'technical_documents',id,company_id,linked_entity_type,linked_entity_id,created_at from public.technical_documents
union all select 'outbound_messages',id,company_id,related_entity_type,related_entity_id,created_at
  from public.outbound_messages where related_entity_id is not null or nullif(related_entity_type,'') is not null
union all select 'technical_drawings',id,company_id,related_entity_type,related_entity_id,created_at
  from public.technical_drawings where related_entity_id is not null
union all select 'stock_custody_events',id,company_id,source_type,source_id,recorded_at from public.stock_custody_events
union all select 'inventory_movements',id,company_id,reference_type,reference_id,created_at
  from public.inventory_movements where reference_type is not null or reference_id is not null
union all select 'record_subscriptions',id,company_id,entity_type,entity_id,created_at from public.record_subscriptions
union all select 'action_requests',id,company_id,entity_type,entity_id,created_at from public.action_requests where resolved_at is null
union all select 'record_discussions',id,company_id,entity_type,entity_id,recorded_at from public.record_discussions
union all select 'record_document_links',id,company_id,entity_type,entity_id,created_at from public.record_document_links;

do $$
declare source text;
begin
  foreach source in array array['record_subscriptions', 'action_requests', 'record_discussions', 'record_document_links'] loop
    execute format('create constraint trigger fs_live_record_reference
      after insert or update of company_id, entity_type, entity_id on public.%I deferrable initially deferred
      for each row execute function private.fs_validate_document_entity_source()', source);
  end loop;
end
$$;

commit;
