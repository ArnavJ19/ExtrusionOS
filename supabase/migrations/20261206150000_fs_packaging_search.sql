begin;
set local lock_timeout = '5s';

insert into public.entity_types (
  type_key, table_name, display_label, page_url_pattern,
  search_number_fields, search_title_field, search_status_field, search_keyword_fields,
  search_read_relation, search_roles
)
select source.type_key, source.table_name, source.display_label, source.page_url_pattern,
  source.number_fields, source.title_field, source.status_field, source.keyword_fields,
  source.table_name, array['owner','admin','production_manager','production','factory_manager','dispatch_manager','dispatch']
from (values
  ('packaging_material', 'packaging_materials', 'Packaging material', '/packaging/materials/{id}',
    array['material_code'], 'material_name', 'material_type', array['location']),
  ('packaging_purchase', 'packaging_material_purchases', 'Packaging purchase receipt', '/packaging/purchases/{id}',
    array['purchase_number'], null, null, array['invoice_number'])
) as source(type_key, table_name, display_label, page_url_pattern, number_fields, title_field, status_field, keyword_fields);

do $$
declare
  source public.entity_types;
begin
  for source in
    select * from public.entity_types where type_key in ('packaging_material', 'packaging_purchase') order by table_name
  loop
    execute format('create trigger fs_sync_search_index after insert or update or delete on public.%I
      for each row execute function private.fs_sync_search_index(%L)', source.table_name, source.type_key);
    execute format('insert into public.search_index (company_id, type_key, record_id, record_number, title, status, match_number, match_text)
      select r.company_id, $2, r.id, p.* from public.%I r
      cross join lateral private.fs_search_projection($1, to_jsonb(r)) p',
      source.table_name) using source, source.type_key;
  end loop;
end
$$;

commit;
