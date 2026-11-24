begin;
set local lock_timeout = '5s';

-- FS-08. Keep the unit on a posted inventory item's immutable account usable.
create function private.fs_guard_posted_inventory_unit()
returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if new.unit is distinct from old.unit and (
    exists (select 1 from public.stock_ledger_accounts where company_id = old.company_id and inventory_item_id = old.id)
    or exists (select 1 from public.inventory_movements where company_id = old.company_id and inventory_item_id = old.id)
  ) then
    raise exception 'This item already has stock evidence in %. Retain its base unit.', old.unit using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_posted_inventory_unit() from public, anon, authenticated;
create trigger fs_guard_posted_inventory_unit before update of unit on public.inventory_items
for each row execute function private.fs_guard_posted_inventory_unit();

create function public.get_stock_ledger_entries(p_item uuid, p_page integer default 1)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_company uuid := private.get_current_user_company_id();
  v_item public.inventory_items;
  v_account uuid;
  v_total bigint;
  v_rows jsonb;
begin
  if v_company is null or coalesce(private.get_current_user_role(), '') not in
    ('owner','admin','inventory_manager','factory_manager','production_manager','accounts') then
    raise exception 'Stock ledger evidence is restricted to stores and management' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 or p_item is null then
    raise exception 'Invalid stock movement page' using errcode = '22023';
  end if;
  select * into v_item from public.inventory_items where company_id = v_company and id = p_item;
  if not found then
    return null;
  end if;
  select id into v_account from public.stock_ledger_accounts where company_id = v_company and inventory_item_id = p_item;
  select count(*) into v_total from public.stock_movements where company_id = v_company and account_id = v_account;
  select coalesce(jsonb_agg(to_jsonb(m) order by m.occurred_on desc, m.recorded_at desc, m.id desc), '[]'::jsonb)
    into v_rows from (
      select id, occurred_on, recorded_at, quantity::text, unit, movement_type, source_type, source_id, source_movement_id
      from public.stock_movements where company_id = v_company and account_id = v_account
      order by occurred_on desc, recorded_at desc, id desc limit 10 offset (p_page - 1) * 10
    ) m;
  return jsonb_build_object('item_code', v_item.item_code, 'item_name', v_item.item_name, 'account_captured', v_account is not null,
    'rows', v_rows, 'total', v_total);
end;
$$;
revoke all on function public.get_stock_ledger_entries(uuid, integer) from public, anon;
grant execute on function public.get_stock_ledger_entries(uuid, integer) to authenticated;

-- FS-109. The operator sees the same linked-lot decision used during issue.
create function private.fs_linked_billet_quality_state(p_legacy_status text, p_lab_status text, p_lab_decision text)
returns text
language sql immutable set search_path = pg_catalog
as $$
  select case
    when p_legacy_status is distinct from 'available' then 'incoming_hold'
    when p_lab_status is not null and (p_lab_status <> 'reviewed' or p_lab_decision is distinct from 'release') then 'laboratory_hold'
    else 'linked_checks_clear'
  end
$$;
revoke all on function private.fs_linked_billet_quality_state(text, text, text) from public, anon, authenticated;

create or replace function private.fs_linked_billet_lab_gate()
returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_link public.billet_lot_identity_links;
  v_legacy_status text;
  v_lab_status text;
  v_lab_decision text;
  v_state text;
begin
  if new.status not in ('allocated','issued','consumed') or
    (tg_op = 'UPDATE' and new.status = old.status and new.order_id is not distinct from old.order_id
      and new.production_job_id is not distinct from old.production_job_id) then
    return new;
  end if;
  select * into v_link from public.billet_lot_identity_links where company_id = new.company_id
    and (foundry_batch_id = new.foundry_batch_id or outsourced_batch_id = new.outsourced_batch_id);
  if not found then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text || ':fs-lot-quality:' || v_link.legacy_billet_batch_id::text, 0));
  select status into v_legacy_status from public.billet_batches where company_id = new.company_id and id = v_link.legacy_billet_batch_id;
  select status, decision into v_lab_status, v_lab_decision from public.lab_requests
    where company_id = new.company_id and billet_batch_id = v_link.legacy_billet_batch_id and status <> 'cancelled'
    order by created_at desc, id desc limit 1;
  v_state := private.fs_linked_billet_quality_state(v_legacy_status, v_lab_status, v_lab_decision);
  if v_state = 'incoming_hold' then
    raise exception 'Physical billet is held by the linked incoming lot' using errcode = '23514';
  elsif v_state = 'laboratory_hold' then
    raise exception 'Physical billet is held by its linked laboratory request' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.get_billet_identity_reconciliation(p_page integer default 1, p_search text default '')
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_company uuid := private.get_current_user_company_id();
  v_rows jsonb;
  v_total bigint;
begin
  if v_company is null or coalesce(private.get_current_user_role(), '') not in
    ('owner','admin','inventory_manager','production_manager','factory_manager','quality') then
    raise exception 'Billet reconciliation is restricted to stores and quality' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search) > 100 then
    raise exception 'Invalid billet reconciliation page' using errcode = '22023';
  end if;
  select count(*) into v_total from public.billet_batches where company_id = v_company and batch_number ilike '%' || p_search || '%';
  select coalesce(jsonb_agg(to_jsonb(x) order by x.batch_number, x.id), '[]'::jsonb) into v_rows from (
    select b.id, b.batch_number, b.alloy, b.temper, b.total_weight_kg, b.available_weight_kg as historical_available_kg,
      l.foundry_batch_id, l.outsourced_batch_id, l.reconciled_at,
      case when l.id is not null then physical.stores_kg end as physical_available_kg,
      case when l.id is not null then physical.unallocated_kg end as physical_unallocated_kg,
      case when l.id is null then 'unmapped'
        else private.fs_linked_billet_quality_state(b.status, latest.status, latest.decision) end as linked_quality_state,
      latest.id as latest_lab_request_id,
      (select count(*) from public.lab_requests where company_id = v_company and billet_batch_id = b.id) as laboratory_requests,
      (select count(*) from public.incoming_stock_releases where company_id = v_company and billet_batch_id = b.id) as incoming_releases
    from public.billet_batches b
    left join public.billet_lot_identity_links l on l.company_id = b.company_id and l.legacy_billet_batch_id = b.id
    left join lateral (
      select coalesce(sum(coalesce(f.measured_weight_kg, f.weight_kg)), 0) as stores_kg,
        coalesce(sum(coalesce(f.measured_weight_kg, f.weight_kg)) filter (where f.status = 'cast'), 0) as unallocated_kg
      from public.foundry_billets f where f.company_id = b.company_id and f.status in ('cast','allocated')
        and (f.foundry_batch_id = l.foundry_batch_id or f.outsourced_batch_id = l.outsourced_batch_id)
    ) physical on true
    left join lateral (
      select id, status, decision from public.lab_requests where company_id = b.company_id and billet_batch_id = b.id and status <> 'cancelled'
      order by created_at desc, id desc limit 1
    ) latest on true
    where b.company_id = v_company and b.batch_number ilike '%' || p_search || '%'
    order by b.batch_number, b.id limit 10 offset (p_page - 1) * 10
  ) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', p_page, 'page_size', 10,
    'scope', 'Stores weight includes allocated billets. Unallocated weight counts cast billets. The linked incoming and lab checks are one part of the release checks.');
end;
$$;

-- FS-113. Explain which part of a job's legacy source and the keyed projection disagrees.
create or replace function public.get_production_line_link_health(p_page integer default 1, p_search text default '', p_direction text default 'asc')
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_company uuid := private.get_current_user_company_id();
  v_total bigint;
  v_rows jsonb;
begin
  if v_company is null or coalesce(private.get_current_user_role(), '') not in ('owner','admin','production_manager','factory_manager') then
    raise exception 'Production source review is restricted to management' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search) > 100
    or p_direction is null or p_direction not in ('asc','desc') then
    raise exception 'Invalid source review page' using errcode = '22023';
  end if;
  with checked as (
    select j.id, j.job_number, j.order_id, j.source_line_id, j.status,
      case
        when j.source_line_id is null then 'missing_source_line'
        when j.source_record_id is not null and j.source_record_id is distinct from j.order_id then 'source_order_mismatch'
        when i.id is null then 'invalid_order_line'
        when l.production_job_id is null then 'missing_projection'
        when l.planned_quantity_kg <> greatest(coalesce(j.planned_quantity_kg, 0), 0) then 'quantity_mismatch'
      end as issue
    from public.production_jobs j
    left join public.order_items i on (i.company_id, i.order_id, i.profile_id, i.id) = (j.company_id, j.order_id, j.profile_id, j.source_line_id)
    left join public.production_job_lines l on (l.company_id, l.production_job_id, l.order_item_id) = (j.company_id, j.id, j.source_line_id)
    where j.company_id = v_company and (j.order_id is not null or j.source_line_id is not null)
      and j.job_number ilike '%' || p_search || '%'
  ), flagged as (
    select * from checked where issue is not null
  )
  select (select count(*) from flagged),
    (select coalesce(jsonb_agg(to_jsonb(page) order by
        case when p_direction = 'asc' then page.job_number end asc,
        case when p_direction = 'desc' then page.job_number end desc, page.id), '[]'::jsonb)
      from (select * from flagged order by case when p_direction = 'asc' then job_number end asc,
        case when p_direction = 'desc' then job_number end desc, id limit 10 offset (p_page - 1) * 10) page)
    into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', p_page, 'page_size', 10);
end;
$$;
revoke all on function public.get_production_line_link_health(integer, text, text) from public, anon;
grant execute on function public.get_production_line_link_health(integer, text, text) to authenticated;

-- FS-116. Retain all legacy rows and let the reviewer inspect beyond the first ten examples.
create function public.get_fs_reference_orphans(p_constraint text, p_page integer default 1)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_company uuid := private.get_current_user_company_id();
  v_child text;
  v_reference text;
  v_parent text;
  v_filter text;
  v_total bigint;
  v_rows jsonb;
begin
  if v_company is null or coalesce(private.get_current_user_role(), '') not in ('owner','admin') then
    raise exception 'Reference reconciliation is restricted to owner and admin' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 then
    raise exception 'Invalid reference reconciliation page' using errcode = '22023';
  end if;
  if p_constraint = 'fs_unmapped_maintenance_reference' then
    v_child := 'expense_ledger';
    v_reference := 'maintenance_record_id';
  else
    select child_table, child_column, parent_table into v_child, v_reference, v_parent
      from private.fs_reference_targets where constraint_name = p_constraint;
    if not found then
      raise exception 'Unknown structural reference' using errcode = '22023';
    end if;
  end if;
  v_filter := format('from public.%I item where item.company_id = $1 and item.%I is not null', v_child, v_reference);
  if v_parent is not null then
    v_filter := v_filter || format(' and not exists (select 1 from public.%I parent where parent.company_id = item.company_id and parent.id = item.%I)',
      v_parent, v_reference);
  end if;
  execute format('select count(*) %s', v_filter) into v_total using v_company;
  execute format('select coalesce(jsonb_agg(to_jsonb(page) order by page.id), ''[]''::jsonb)
    from (select item.id, item.%I as missing_parent_id %s order by item.id limit 10 offset $2) page', v_reference, v_filter)
    into v_rows using v_company, (p_page - 1) * 10;
  return jsonb_build_object('table', v_child, 'column', v_reference, 'parent', v_parent, 'rows', v_rows, 'total', v_total);
end;
$$;
revoke all on function public.get_fs_reference_orphans(text, integer) from public, anon;
grant execute on function public.get_fs_reference_orphans(text, integer) to authenticated;

-- FS-117. Canonical routes for the physical and quality evidence used in this review.
insert into public.entity_types(type_key, table_name, display_label, page_url_pattern) values
  ('outsourced_billet_batch','outsourced_billet_batches','Purchased billet lot','/foundry/outsourced-billets/{id}'),
  ('lab_request','lab_requests','Laboratory request','/tasks/specialist/lab/{id}'),
  ('weighing_session','weighing_sessions','Weighing session','/tasks/specialist/weighing/{id}');

commit;
