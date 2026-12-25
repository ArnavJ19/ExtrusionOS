-- Dealer inventory system (10): what the earlier system could do and this one could not yet.
--   * A delivery that is right in every line is received in one step. Lines with a difference are still entered one by one, first.
--   * An alert is given to a named person, and a task can be written for one. Only the people of that dealer and site can be chosen.
--   * Accessories are imported from a list: checked as a whole, and saved as a whole or not at all.
--   * The files of a dealer can be listed and compared with the storage. Nothing is deleted.
begin;
set local lock_timeout = '5s';

alter table public.trade_alerts add column assigned_to uuid references public.app_users(id), add column assigned_by uuid references public.app_users(id), add column assigned_at timestamptz, add column assign_note text check (length(assign_note) <= 500);
create index trade_alerts_person on public.trade_alerts(assigned_to, status) where assigned_to is not null;
insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) select company_id, id, 'task', 'Task for a person', array['unit_admin'], 'normal', array['unit_admin'] from public.trade_units on conflict (unit_id, event_key) do nothing;

-- ------------------------------------------------------------------ people who can be given work, and who may give it
create function private.trade_can_assign(c private.trade_ctx, p_site uuid default null) returns boolean language sql stable security definer set search_path = public, private as $$
  select c.super or exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active and (p_site is null or s.site_id is null or s.site_id = p_site)
    and s.role in ('unit_admin', 'director', 'inventory_manager', 'warehouse_manager', 'store_supervisor', 'sales_manager', 'procurement_manager', 'finance_manager')) $$;
create function private.trade_people(p_unit uuid) returns table (user_id uuid, name text, roles text[], sites uuid[]) language sql stable security definer set search_path = public, private as $$
  -- sites is null for a person who works at every site.
  select u.id, coalesce(nullif(btrim(u.full_name), ''), u.username, 'Employee'), case when u.role = 'dealer_admin' then array['unit_admin'] else array_agg(distinct s.role) filter (where s.role is not null) end,
    case when u.role = 'dealer_admin' or bool_or(s.site_id is null) then null else array_agg(distinct s.site_id) end
  from public.trade_units t join public.app_users u on u.company_id = t.company_id and u.is_active and (u.dealer_id = t.dealer_id or u.dealer_id is null) left join public.trade_staff s on s.unit_id = t.id and s.user_id = u.id and s.is_active
  where t.id = p_unit and (s.id is not null or (u.role = 'dealer_admin' and u.dealer_id = t.dealer_id)) group by u.id, u.full_name, u.username, u.role $$;
create function private.trade_give(c private.trade_ctx, p_alert uuid, p_user uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare a public.trade_alerts;
begin
  select * into a from public.trade_alerts where id = p_alert;
  if not exists (select 1 from private.trade_people(c.unit_id) x where x.user_id = p_user and (x.sites is null or a.site_id is null or a.site_id = any(x.sites))) then raise exception 'Choose a person who works at this site' using errcode = '42501'; end if;
  update public.trade_alerts set assigned_to = p_user, assigned_by = c.actor_id, assigned_at = clock_timestamp(), status = case when acknowledged_by = p_user then status else 'open' end, acknowledged_by = case when acknowledged_by = p_user then acknowledged_by end, acknowledged_at = case when acknowledged_by = p_user then acknowledged_at end, updated_at = clock_timestamp() where id = a.id;
  if p_user <> c.actor_id then
    insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, action_link, condition_key, entity_reference, created_by)
    values (a.company_id, p_user, 'trade_task', case a.priority when 'critical' then 'critical' when 'high' then 'warning' else 'info' end, left('For you: ' || a.title, 200), left(coalesce(a.assign_note, a.body), 1000), '/ims/alerts?status=mine', 'trade:' || a.id || ':' || p_user || ':given:' || floor(extract(epoch from clock_timestamp()) * 1000), 'trade:' || a.id, c.actor_id);
  end if;
end $$;

-- ------------------------------------------------------------------ commands
create function private.trade_cmd_work(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; r public.trade_doc_lines; pr public.trade_products; a public.trade_alerts; e jsonb; v_id uuid; v_user uuid; v_day date; v_left numeric; v_size numeric; v_bundles jsonb; v_errors jsonb := '[]'::jsonb; v_seen text[] := '{}'; v_n integer := 0; v_new integer := 0; v_old integer := 0; v_sku text; v_check boolean; v_text text;
begin
  if p_command = 'receipt.arrived' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a receipt'), array['receipt']); perform private.trade_need(c, 'receive', d.site_id);
    if d.status not in ('expected', 'verifying') then raise exception '% is %', d.doc_no, d.status using errcode = '23514'; end if;
    if not coalesce((p ->> 'counted')::boolean, false) then raise exception 'Confirm that every bundle was counted' using errcode = '22023'; end if;
    if exists (select 1 from public.trade_sop_rules where unit_id = c.unit_id and op_key = 'physical_verification' and enforced) then raise exception 'This dealer checks every line by itself. Verify the lines one by one.' using errcode = '23514'; end if;
    for r in select * from public.trade_doc_lines where doc_id = d.id and status = 'expected' order by line_no loop
      e := r.data -> 'expected'; pr := private.trade_product_row(c, r.product_id); v_left := (e ->> 'qty')::numeric; v_bundles := '[]'::jsonb; v_n := v_n + 1;
      -- An Omalco bundle stays one bundle. Other material is laid out in the usual bundles of the product.
      v_size := case when r.data ? 'omalco_bundle' or pr.pieces_per_bundle is null or v_left > pr.pieces_per_bundle * 300::numeric then v_left else pr.pieces_per_bundle end;
      while v_left > 0 loop v_bundles := v_bundles || jsonb_build_object('qty', least(v_left, v_size)); v_left := v_left - v_size; end loop;
      perform private.trade_cmd_receipt(c, 'receipt.verify', jsonb_strip_nulls(jsonb_build_object('id', d.id, 'line_id', r.id, 'length_mm', r.length_mm, 'bundles', v_bundles)));
    end loop;
    if v_n = 0 then raise exception 'Every line is already verified. Submit the receipt.' using errcode = '23514'; end if;
    update public.trade_docs set data = data || jsonb_build_object('one_step', v_n) where id = d.id;
    return private.trade_cmd_receipt(c, 'receipt.submit', p);

  elsif p_command = 'alert.assign' then
    select * into a from public.trade_alerts where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'an alert') for update; if not found or (a.site_id is not null and not a.site_id = any(private.trade_sites_visible(c))) then raise exception 'That alert is not available to you' using errcode = '42501'; end if;
    if not private.trade_can_assign(c, a.site_id) then raise exception 'Only a manager gives work to a person' using errcode = '42501'; end if;
    if a.status = 'resolved' then raise exception 'This alert is already closed' using errcode = '23514'; end if;
    v_user := private.trade_uid(p, 'user_id', 'a person'); v_day := private.trade_date(p, 'due_on', 'Due date', false); if v_day < private.business_today() then raise exception 'The due date cannot be in the past' using errcode = '22023'; end if;
    update public.trade_alerts set assign_note = private.trade_txt(p, 'note', 'Note', 2, 500, false), due_at = case when v_day is null then due_at else ((v_day + 1)::timestamp at time zone 'Asia/Kolkata') - interval '1 minute' end, escalated_at = case when v_day is null then escalated_at end where id = a.id;
    perform private.trade_give(c, a.id, v_user);
    return jsonb_build_object('id', a.id, 'message', 'Given to ' || (select name from private.trade_people(c.unit_id) where user_id = v_user));

  elsif p_command = 'task.create' then
    if p ->> 'site_id' is not null then v_id := (private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site'))).id; if not v_id = any(private.trade_sites_visible(c)) then raise exception 'Choose a site you work at' using errcode = '42501'; end if; end if;
    if not private.trade_can_assign(c, v_id) then raise exception 'Only a manager gives work to a person' using errcode = '42501'; end if;
    v_user := private.trade_uid(p, 'user_id', 'a person'); v_day := private.trade_date(p, 'due_on', 'Due date', false); if v_day < private.business_today() then raise exception 'The due date cannot be in the past' using errcode = '22023'; end if;
    v_text := coalesce(private.trade_txt(p, 'priority', 'Priority', 3, 10, false), 'normal'); if v_text not in ('low', 'normal', 'high', 'critical') then raise exception 'Choose the priority' using errcode = '22023'; end if;
    insert into public.trade_alerts(company_id, unit_id, site_id, event_key, alert_key, title, body, priority, roles, due_at) values (c.company_id, c.unit_id, v_id, 'task', 'task:' || gen_random_uuid(), private.trade_txt(p, 'title', 'What to do', 3, 160), private.trade_txt(p, 'note', 'Note', 2, 500, false), v_text, array['unit_admin'], ((v_day + 1)::timestamp at time zone 'Asia/Kolkata') - interval '1 minute') returning * into a;
    perform private.trade_give(c, a.id, v_user);
    return jsonb_build_object('id', a.id, 'message', 'Given to ' || (select name from private.trade_people(c.unit_id) where user_id = v_user));

  elsif p_command = 'product.import' then
    perform private.trade_need(c, 'master'); v_check := coalesce((p ->> 'check')::boolean, false);
    if jsonb_typeof(p -> 'rows') is distinct from 'array' or jsonb_array_length(p -> 'rows') not between 1 and 500 then raise exception 'A list holds 1 to 500 rows' using errcode = '22023'; end if;
    begin
      for e in select value from jsonb_array_elements(p -> 'rows') loop
        v_n := v_n + 1;
        begin
          if jsonb_typeof(e) <> 'object' then raise exception 'The row is not readable' using errcode = '22023'; end if;
          v_sku := private.trade_txt(e, 'sku', 'Code', 1, 60); if upper(v_sku) = any(v_seen) then raise exception 'The code % is in the list twice', v_sku using errcode = '22023'; end if; v_seen := v_seen || upper(v_sku);
          pr := null; select * into pr from public.trade_products where unit_id = c.unit_id and upper(sku) = upper(v_sku);
          if pr.id is not null and pr.kind <> 'accessory' then raise exception '% is a section, not an accessory', pr.sku using errcode = '23514'; end if;
          if pr.id is not null and not coalesce((p ->> 'update')::boolean, false) then raise exception '% is already saved', pr.sku using errcode = '23514'; end if;
          if pr.id is null then perform private.trade_txt(e, 'name', 'Name', 2, 160); end if;
          if pr.id is not null and nullif(btrim(e ->> 'uom'), '') is not null and e ->> 'uom' <> pr.uom then raise exception '% is kept in %; its unit cannot change', pr.sku, pr.uom using errcode = '23514'; end if;
          if pr.id is null and private.trade_txt(e, 'uom', 'Unit', 2, 10) not in ('piece', 'set', 'box', 'metre', 'roll', 'packet', 'kg') then raise exception 'Choose a listed unit' using errcode = '22023'; end if;
          perform private.trade_cmd_setup(c, 'product.save', (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(e) x(k, v) where k in ('sku', 'name', 'uom', 'category', 'series', 'finish', 'colour', 'manufacturer', 'pack_size', 'hsn_code', 'gst_percent', 'min_stock', 'reorder_level', 'max_stock', 'lead_time_days', 'purchase_rate', 'description') and nullif(btrim(v #>> '{}'), '') is not null)
            || jsonb_build_object('kind', 'accessory') || case when pr.id is null then '{}'::jsonb else jsonb_build_object('id', pr.id, 'sku', pr.sku) end);
          if pr.id is null then v_new := v_new + 1; else v_old := v_old + 1; end if;
        exception when sqlstate '22023' or sqlstate '23514' or sqlstate '23505' or sqlstate '22P02' then
          v_errors := v_errors || jsonb_build_object('row', v_n, 'sku', left(e ->> 'sku', 60), 'error', case when sqlerrm ~ 'violates|duplicate key|invalid input' then 'Check the HSN code, GST rate and numbers of this row' else sqlerrm end);
        end;
      end loop;
      if v_check or v_errors <> '[]'::jsonb then raise exception 'undo' using errcode = 'TI001'; end if;
    exception when sqlstate 'TI001' then null; end;   -- nothing of the list stays when it is only checked, or when one row is wrong
    return jsonb_build_object('checked', v_check or v_errors <> '[]'::jsonb, 'errors', v_errors, 'new', v_new, 'changed', v_old, 'message', case when v_errors <> '[]'::jsonb then jsonb_array_length(v_errors) || ' rows need a correction. Nothing was saved.' when v_check then 'The list is right: ' || v_new || ' new, ' || v_old || ' to change' else v_new || ' accessories added, ' || v_old || ' changed' end);
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ reads
create function private.trade_read_work(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 10), 100)); v_status text := nullif(p ->> 'status', ''); v_q text := lower(left(btrim(coalesce(p ->> 'search', '')), 80)); v_give boolean; r jsonb;
begin
  if p_view = 'alerts' then
    v_give := private.trade_can_assign(c);
    with g as (select x.* from public.trade_alerts x where x.unit_id = c.unit_id and (x.site_id is null or x.site_id = any(p_sites)) and case when v_status is null then x.status <> 'resolved' when v_status = 'mine' then x.status <> 'resolved' and x.assigned_to = c.actor_id else x.status = v_status end)
    select jsonb_build_object('total', (select count(*) from g), 'page', v_page, 'size', v_size, 'can_give', v_give, 'people', case when v_give then (select coalesce(jsonb_agg(jsonb_build_object('id', z.user_id, 'name', z.name, 'roles', to_jsonb(z.roles), 'sites', to_jsonb(z.sites)) order by z.name), '[]'::jsonb) from private.trade_people(c.unit_id) z) else '[]'::jsonb end,
      'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'event_key', z.event_key, 'event', q.label, 'title', z.title, 'body', z.body, 'priority', z.priority, 'status', z.status, 'doc_id', z.doc_id, 'dispatch_id', case when z.event_key = 'omalco_dispatched' then split_part(z.alert_key, ':', 2) end, 'site', s.name, 'site_id', z.site_id, 'due_at', z.due_at, 'escalated_at', z.escalated_at, 'created_at', z.created_at, 'roles', z.roles, 'resolution', z.resolution, 'evidence', z.evidence_ref,
        'assigned_to', z.assigned_to, 'assigned_name', (select coalesce(nullif(btrim(full_name), ''), username) from public.app_users where id = z.assigned_to), 'assigned_by', (select coalesce(nullif(btrim(full_name), ''), username) from public.app_users where id = z.assigned_by), 'assign_note', z.assign_note, 'taken_by', (select coalesce(nullif(btrim(full_name), ''), username) from public.app_users where id = z.acknowledged_by), 'mine', z.assigned_to = c.actor_id) order by array_position(array['critical', 'high', 'normal', 'low'], z.priority), z.created_at desc), '[]'::jsonb)
        from (select * from g order by array_position(array['critical', 'high', 'normal', 'low'], priority), created_at desc limit v_size offset (v_page - 1) * v_size) z join public.trade_alert_rules q on q.unit_id = z.unit_id and q.event_key = z.event_key left join public.trade_sites s on s.id = z.site_id)) into r;
    return r;
  end if;

  -- Files: what is kept, where it belongs, and whether the storage holds it.
  if not private.trade_can(c, 'audit') then raise exception 'The file list needs an audit or administrator role' using errcode = '42501'; end if;
  with g as (select w.*, d.doc_no, d.doc_type, l.lot_code, s.id sid, s.name site, exists (select 1 from storage.objects o where o.bucket_id = 'trade-evidence' and o.name = w.storage_path) kept from public.trade_evidence w left join public.trade_docs d on d.id = w.doc_id left join public.trade_lots l on l.id = w.lot_id join public.trade_sites s on s.id = coalesce(d.site_id, l.site_id) where w.unit_id = c.unit_id and s.id = any(p_sites)),
  h as (select * from g where (nullif(p ->> 'site_id', '') is null or sid = (p ->> 'site_id')::uuid) and (v_status is null or (v_status = 'missing' and not kept) or (v_status = 'photo' and mime_type like 'image/%') or (v_status = 'pdf' and mime_type = 'application/pdf')) and (v_q = '' or strpos(lower(concat_ws(' ', caption, doc_no, lot_code, added_by_name)), v_q) > 0))
  select jsonb_build_object('total', (select count(*) from h), 'page', v_page, 'size', v_size, 'files', (select count(*) from g), 'bytes', (select coalesce(sum(size_bytes), 0) from g), 'missing', (select count(*) from g where not kept),
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('site', site, 'files', n, 'bytes', b) order by b desc), '[]'::jsonb) from (select site, count(*) n, sum(size_bytes) b from g group by site) y),
    -- A file in the storage that no record names: an upload that was cut off before it was recorded.
    'loose', case when c.super then (select count(*) from storage.objects o where o.bucket_id = 'trade-evidence' and split_part(o.name, '/', 1) = c.company_id::text and (exists (select 1 from public.trade_docs d where d.unit_id = c.unit_id and d.id::text = split_part(o.name, '/', 2)) or exists (select 1 from public.trade_lots l where l.unit_id = c.unit_id and l.id::text = split_part(o.name, '/', 2))) and not exists (select 1 from public.trade_evidence w where w.storage_path = o.name)) end,
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'caption', z.caption, 'mime', z.mime_type, 'bytes', z.size_bytes, 'by', z.added_by_name, 'at', z.added_at, 'doc_id', z.doc_id, 'doc_no', z.doc_no, 'doc_type', z.doc_type, 'lot_id', z.lot_id, 'lot_code', z.lot_code, 'site', z.site, 'kept', z.kept) order by z.added_at desc), '[]'::jsonb) from (select * from h order by added_at desc limit v_size offset (v_page - 1) * v_size) z)) into r;
  return r;
end $$;

-- Each function is changed at one exact place; one that reads differently stops the migration.
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when p_command in (''receipt.arrived'', ''alert.assign'', ''task.create'', ''product.import'') then private.trade_cmd_work(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''alerts'', ''files'') then return private.trade_read_work(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    -- The person an alert was given to may work on it, whatever role it was first meant for.
    ['private.trade_cmd_control', 'if not c.super and not exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active and (s.role = any(a.roles)', 'if not c.super and a.assigned_to is distinct from c.actor_id and not exists (select 1 from public.trade_staff s where s.unit_id = c.unit_id and s.user_id = c.actor_id and s.is_active and (s.role = any(a.roles)'],
    ['private.trade_seed_unit', '(''unauthorized_attempt'', ''Unauthorised transaction attempted'',', '(''task'', ''Task for a person'', array[''unit_admin''], ''normal'', array[''unit_admin'']), (''unauthorized_attempt'', ''Unauthorised transaction attempted'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%)', x[1], v_hits; end if; execute replace(v_def, x[2], x[3]); end loop;
end $$;

do $$ declare f record; r record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name = 'trade_alerts' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
