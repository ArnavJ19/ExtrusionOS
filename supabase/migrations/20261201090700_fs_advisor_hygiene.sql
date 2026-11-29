-- FS-103. Proven redundant indexes, indexes for hot FK children, and cached identity predicates.
begin;
set local lock_timeout = '5s';

do $indexes$
declare candidate text;
begin
  foreach candidate in array array[
    'assurance_return_packing_idx','idx_data_retention_settings_company','dispatches_company_number_idx',
    'lifecycle_dispatch_order_idx','factory_finishing_lead_times_company_idx','lifecycle_finishing_order_idx',
    'order_delivery_short_closures_company_order_idx','orders_company_number_idx','commercial_order_quote_idx',
    'specialist_packing_dispatch_idx','production_input_exceptions_company_job_idx','push_events_job_idx',
    'quotes_company_number_idx','reorder_policies_company_idx','supplier_purchase_bill_lines_bill_idx'
  ] loop
    if exists (
      select 1 from pg_index drop_index
      join pg_class dc on dc.oid = drop_index.indexrelid
      join pg_index keep_index on keep_index.indrelid = drop_index.indrelid and keep_index.indexrelid <> drop_index.indexrelid
      join pg_class kc on kc.oid = keep_index.indexrelid and kc.relam = dc.relam
      where dc.relnamespace = 'public'::regnamespace and dc.relname = candidate
        and not drop_index.indisunique and not drop_index.indisreplident and not drop_index.indisclustered
        and not exists(select 1 from pg_constraint where conindid = drop_index.indexrelid)
        and keep_index.indisvalid and keep_index.indisready
        and drop_index.indkey = keep_index.indkey and drop_index.indnkeyatts = keep_index.indnkeyatts
        and drop_index.indclass = keep_index.indclass and drop_index.indoption = keep_index.indoption
        and drop_index.indcollation = keep_index.indcollation
        and drop_index.indexprs::text is not distinct from keep_index.indexprs::text
        and drop_index.indpred::text is not distinct from keep_index.indpred::text
    ) then
      execute format('drop index public.%I',candidate);
    end if;
  end loop;
end
$indexes$;

do $foreign_keys$
declare fk record; cols text;
begin
  for fk in
    select c.conrelid, c.conkey, t.relname
    from pg_constraint c join pg_class t on t.oid = c.conrelid
    where c.contype = 'f' and t.relnamespace = 'public'::regnamespace
      and t.relname in (
        'inventory_movements','stock_movements','profile_stock_movements','scrap_stock_movements',
        'production_job_events','production_push_events','packing_list_items','payments','audit_logs','audit_logs_enterprise'
      )
    order by t.relname, c.conname
  loop
    if exists (
      select 1 from pg_index i join pg_class idx on idx.oid = i.indexrelid join pg_am a on a.oid = idx.relam
      where i.indrelid = fk.conrelid and i.indisvalid and i.indpred is null and a.amname = 'btree'
        and i.indnkeyatts >= cardinality(fk.conkey)
        and array(select i.indkey[n] from generate_series(0, cardinality(fk.conkey)-1) n) @> fk.conkey
    ) then continue; end if;
    select string_agg(quote_ident(a.attname), ', ' order by k.ordinality) into cols
    from unnest(fk.conkey) with ordinality k(attnum,ordinality)
    join pg_attribute a on a.attrelid = fk.conrelid and a.attnum = k.attnum;
    execute format('create index %I on public.%I (%s)',
      'fs_fk_' || substr(md5(fk.relname || ':' || cols),1,16),fk.relname,cols);
  end loop;
end
$foreign_keys$;

do $policies$
declare policy record; old_using text; old_check text; new_using text; new_check text;
  identity_call constant text := '(?<![[:alnum:]_.])(?<!select )((auth\.(uid|jwt)|((public|private)\.)?get_current_user_(company_id|role|dealer_id))\(\))';
begin
  for policy in
    select p.polname,t.relname,p.polrelid,p.polqual,p.polwithcheck
    from pg_policy p join pg_class t on t.oid = p.polrelid
    where t.relnamespace = 'public'::regnamespace and t.relname in (
      'app_users','customers','dies','aluminium_profiles','orders','quotes','production_jobs','dispatches','invoices',
      'payments','inventory_movements','packing_list_items','audit_logs','audit_logs_enterprise','outbound_messages'
    )
  loop
    old_using := pg_get_expr(policy.polqual,policy.polrelid);
    old_check := pg_get_expr(policy.polwithcheck,policy.polrelid);
    new_using := regexp_replace(old_using,identity_call,'(select \1)','gi');
    new_check := regexp_replace(old_check,identity_call,'(select \1)','gi');
    if new_using is distinct from old_using or new_check is distinct from old_check then
      execute format('alter policy %I on public.%I%s%s',policy.polname,policy.relname,
        case when new_using is not null then format(' using (%s)',new_using) else '' end,
        case when new_check is not null then format(' with check (%s)',new_check) else '' end);
    end if;
  end loop;
end
$policies$;

commit;
