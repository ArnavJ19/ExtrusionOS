begin;
set local lock_timeout = '5s';
-- Dealer inventory system, what the system checks by itself:
--   * Every night at 02:00 IST the stock is compared with its ledger. Every run is kept; the owner hears only of a difference.
--   * Patterns that may be innocent but deserve a look: raised once with their evidence, closed only by the owner with a note. They change nothing.
--   * Work that is late: seen in one list, raised as an alert, and sent at 09:00 IST to the managers of the site. The limits belong to the dealer.

-- ------------------------------------------------------------------ tables
create table public.trade_stock_checks (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, day date not null, ran_at timestamptz not null default clock_timestamp(), bundles integer not null check (bundles >= 0), findings integer not null check (findings >= 0), details jsonb not null default '[]'::jsonb check (jsonb_typeof(details) = 'array'),
  unique (unit_id, day), unique (company_id, id), foreign key (company_id, unit_id) references public.trade_units(company_id, id)
);
create table public.trade_flags (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid, kind text not null check (kind in ('corrections_by_person', 'rack_differences', 'large_sale_line', 'label_reprints')), subject_key text not null, title text not null check (length(title) <= 300), evidence jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'reviewed', 'dismissed')), created_at timestamptz not null default clock_timestamp(), decided_by uuid, decided_by_name text, decided_at timestamptz, note text check (length(note) between 5 and 500),
  unique (unit_id, kind, subject_key), unique (company_id, id), check ((status = 'open') = (decided_at is null)), check (status = 'open' or (note is not null and decided_by is not null)), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, site_id) references public.trade_sites(company_id, id), foreign key (company_id, decided_by) references public.app_users(company_id, id)
);
create index trade_flags_list on public.trade_flags(unit_id, status, created_at desc);
-- A flag keeps what was seen. Only the decision is added, once.
create function private.trade_flag_guard() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'DELETE' or old.status <> 'open' or new.status = 'open' or (to_jsonb(new) - array['status', 'decided_by', 'decided_by_name', 'decided_at', 'note']) <> (to_jsonb(old) - array['status', 'decided_by', 'decided_by_name', 'decided_at', 'note']) then raise exception 'A flag is kept as it was raised. Only its decision is added, once.' using errcode = '23514'; end if;
  return new;
end $$;
create trigger a_trade_flag_guard before update or delete on public.trade_flags for each row execute function private.trade_flag_guard();

create or replace function private.trade_floor_rules() returns table (event_key text, label text, roles text[], priority text, escalate_roles text[]) language sql immutable set search_path = pg_catalog as $$
  select * from (values ('bundle_missing', 'Bundle not on its rack', array['warehouse_manager', 'store_supervisor'], 'high', array['inventory_manager']), ('floor_problem', 'Problem reported from the floor', array['warehouse_manager', 'store_supervisor'], 'high', array['inventory_manager']),
    ('stock_check', 'Nightly stock check found differences', array['unit_admin'], 'critical', '{}'::text[]), ('worth_a_look', 'Something is worth a look', array['unit_admin'], 'normal', '{}'::text[]),
    ('transfer_late', 'Transfer late', array['warehouse_manager', 'store_supervisor'], 'high', array['inventory_manager']), ('dispatch_unreceived', 'Omalco dispatch not received', array['warehouse_manager', 'store_supervisor'], 'high', array['inventory_manager']), ('bundles_off_rack', 'Bundles without a rack', array['warehouse_manager', 'store_supervisor'], 'normal', '{}'::text[]), ('dispute_old', 'Dispute open for long', array['procurement_manager', 'inventory_manager'], 'normal', array['director'])) v(k, l, r, p, e) $$;
insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) select u.company_id, u.id, f.* from public.trade_units u cross join private.trade_floor_rules() f on conflict (unit_id, event_key) do nothing;

-- ------------------------------------------------------------------ late work
-- `watched` rows already have their own alert elsewhere; they are listed here and not raised a second time.
create function private.trade_late_rows(p_unit uuid, p_now timestamptz default now()) returns table (kind text, k text, site_id uuid, doc_id uuid, dispatch_id uuid, title text, since timestamptz, watched boolean) language sql stable security definer set search_path = public, private as $$
  -- Expected on a day means by 18:00 of that day.
  select 'transfer_late', d.id::text, d.to_site_id, d.id, null::uuid, d.doc_no || ' has not arrived', x.due, false from public.trade_docs d cross join lateral (select case when d.due_at is not null then ((d.due_at at time zone 'Asia/Kolkata')::date + time '18:00') at time zone 'Asia/Kolkata' + make_interval(hours => private.trade_threshold(p_unit, 'transfer_hours')::integer) else coalesce((d.data ->> 'dispatched_at')::timestamptz, d.created_at) + make_interval(hours => private.trade_threshold(p_unit, 'transfer_undated_hours')::integer) end due) x
    where d.unit_id = p_unit and d.doc_type = 'transfer' and d.status = 'in_transit' and x.due < p_now
  union all select 'receipt_open', d.id::text, d.site_id, d.id, null, d.doc_no || ' was started and is not finished', d.created_at, true from public.trade_docs d where d.unit_id = p_unit and d.doc_type = 'receipt' and d.status in ('verifying', 'approval') and d.created_at < p_now - make_interval(hours => private.trade_threshold(p_unit, 'unverified_hours')::integer)
  union all select 'dispatch_unreceived', x.id::text, z.site_id, null, x.id, x.dispatch_number || ' left Omalco and is not received', x.actual_dispatched_at, false from public.trade_units u cross join lateral private.trade_dispatch_rows(private.trade_system_ctx(u.id), (select coalesce(array_agg(s.id), '{}') from public.trade_sites s where s.unit_id = u.id)) z join public.dispatches x on x.id = z.dispatch_id
    where u.id = p_unit and z.stage in ('on_the_way', 'delayed', 'delivered') and x.actual_dispatched_at < p_now - make_interval(hours => private.trade_threshold(p_unit, 'dispatch_hours')::integer) and x.actual_dispatched_at >= u.onboarded_at and not exists (select 1 from public.trade_docs d where d.unit_id = u.id and d.doc_type = 'receipt' and d.source_id = x.id and d.status = 'posted')
  union all select 'bundles_off_rack', s.id::text, s.id, null, null, case when count(*) = 1 then 'One bundle has no rack at ' else count(*) || ' bundles have no rack at ' end || s.name, min(m.at), false from public.trade_lots l join public.trade_sites s on s.id = l.site_id left join public.trade_locations t on t.id = l.location_id cross join lateral (select coalesce(max(v.posted_at), l.created_at) at from public.trade_movements v where v.company_id = l.company_id and v.lot_id = l.id and v.to_location_id is not distinct from l.location_id and v.from_location_id is distinct from v.to_location_id) m
    where l.unit_id = p_unit and l.qty > 0 and l.status = 'available' and (t.id is null or t.purpose = 'receiving') and m.at < p_now - make_interval(days => private.trade_threshold(p_unit, 'rack_days')::integer) group by s.id, s.name
  union all select 'dispute_old', d.id::text, d.site_id, d.id, null, d.doc_no || ' with ' || coalesce(d.party_name, 'the supplier') || ' is still open', d.created_at, false from public.trade_docs d where d.unit_id = p_unit and d.doc_type = 'dispute' and d.status <> 'closed' and d.created_at < p_now - make_interval(days => private.trade_threshold(p_unit, 'dispute_days')::integer)
  union all select 'order_late', d.id::text, d.site_id, d.id, null, d.doc_no || ' for ' || coalesce(d.party_name, 'a customer') || ' is past its date', d.due_at, true from public.trade_docs d where d.unit_id = p_unit and d.doc_type = 'order' and d.status in ('confirmed', 'partly_fulfilled') and (d.due_at at time zone 'Asia/Kolkata')::date < (p_now at time zone 'Asia/Kolkata')::date
  union all select 'approval_waiting', a.id::text, a.site_id, a.doc_id, null, a.subject, a.requested_at, true from public.trade_approvals a where a.unit_id = p_unit and a.status = 'pending' and a.requested_at < p_now - make_interval(hours => private.trade_threshold(p_unit, 'approval_hours')::integer) $$;
create function private.trade_late(u public.trade_units, p_now timestamptz default now()) returns void language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx := private.trade_system_ctx(u.id); r record; v_keys text[] := '{}';
begin
  for r in select * from private.trade_late_rows(u.id, p_now) x where not x.watched loop
    v_keys := v_keys || ('late:' || r.kind || ':' || r.k);
    perform private.trade_alert(c, r.kind, r.site_id, r.doc_id, r.title, case r.kind when 'transfer_late' then 'Ask the driver, then receive it or change its expected arrival.' when 'dispatch_unreceived' then 'Receive it, or report what is missing.' when 'bundles_off_rack' then 'Put each bundle on a rack and scan the rack.' else 'Settle it or write down what is being done.' end, 'late:' || r.kind || ':' || r.k); end loop;
  for r in select a.alert_key from public.trade_alerts a where a.unit_id = u.id and a.status <> 'resolved' and a.alert_key like 'late:%' and not a.alert_key = any(v_keys) loop perform private.trade_alert_clear(u.id, r.alert_key); end loop;
end $$;
-- One note a day for each manager of a site with late work. Names of customers stay out of it.
create function private.trade_late_note(u public.trade_units, p_now timestamptz default now()) returns integer language plpgsql security definer set search_path = public, private as $$
declare n integer; v_day date := (p_now at time zone 'Asia/Kolkata')::date;
begin
  with g as (select x.site_id, s.name, count(*) n, string_agg(case x.kind when 'dispute_old' then 'A dispute is still open' when 'order_late' then 'An order is past its date' else x.title end, '; ' order by x.since) lines from private.trade_late_rows(u.id, p_now) x join public.trade_sites s on s.id = x.site_id where x.kind <> 'approval_waiting' group by x.site_id, s.name),
  who as (select distinct g.site_id, s.user_id from g join public.trade_staff s on s.unit_id = u.id and s.is_active and s.role in ('warehouse_manager', 'store_supervisor') and (s.site_id is null or s.site_id = g.site_id) join public.app_users y on y.id = s.user_id and y.is_active
    union select g.site_id, y.id from g join public.app_users y on y.company_id = u.company_id and y.dealer_id = u.dealer_id and y.role = 'dealer_admin' and y.is_active where not exists (select 1 from public.trade_staff s join public.app_users z on z.id = s.user_id and z.is_active where s.unit_id = u.id and s.is_active and s.role in ('warehouse_manager', 'store_supervisor') and (s.site_id is null or s.site_id = g.site_id)))
  insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, action_link, condition_key, entity_reference, created_by)
  select u.company_id, who.user_id, 'trade_late', 'warning', 'Late work at ' || g.name || ': ' || g.n, left(g.lines, 900), '/ims/late?site_id=' || g.site_id, 'trade_late:' || g.site_id || ':' || v_day || ':' || who.user_id, 'trade_late:' || u.id, u.created_by from g join who on who.site_id = g.site_id
    where not exists (select 1 from public.notifications q where q.company_id = u.company_id and q.condition_key = 'trade_late:' || g.site_id || ':' || v_day || ':' || who.user_id);
  get diagnostics n = row_count; return n;
end $$;

-- ------------------------------------------------------------------ patterns that are worth a look
create function private.trade_flag_scan(u public.trade_units, p_now timestamptz default now()) returns integer language plpgsql security definer set search_path = public, private as $$
declare n integer := 0; k integer; v_week text := to_char(p_now at time zone 'Asia/Kolkata', 'IYYY-"W"IW'); v_open integer;
begin
  -- Three or more corrections asked for by one person in 7 days.
  insert into public.trade_flags(company_id, unit_id, site_id, kind, subject_key, title, evidence)
    select u.company_id, u.id, case when count(distinct d.site_id) = 1 then min(d.site_id::text)::uuid end, 'corrections_by_person', d.created_by || ':' || v_week, coalesce(nullif(btrim(y.full_name), ''), y.username, 'An employee') || ' asked for ' || count(*) || ' stock corrections in 7 days', jsonb_build_object('user_id', d.created_by, 'count', count(*), 'docs', jsonb_agg(jsonb_build_object('id', d.id, 'no', d.doc_no) order by d.created_at))
    from public.trade_docs d left join public.app_users y on y.id = d.created_by where d.unit_id = u.id and d.doc_type = 'adjustment' and d.status <> 'cancelled' and d.created_at > p_now - interval '7 days' and d.created_at <= p_now group by d.created_by, y.full_name, y.username having count(*) >= 3 on conflict (unit_id, kind, subject_key) do nothing; get diagnostics k = row_count; n := n + k;
  -- A rack where two or more counts found differences in 60 days. Bins belong to their rack.
  insert into public.trade_flags(company_id, unit_id, site_id, kind, subject_key, title, evidence)
    select u.company_id, u.id, r.site_id, 'rack_differences', r.id || ':' || v_week, 'Rack ' || r.code || ': counts found differences ' || count(distinct d.id) || ' times in 60 days', jsonb_build_object('location_id', r.id, 'count', count(distinct d.id), 'net', sum(q.diff), 'docs', jsonb_agg(distinct jsonb_build_object('id', d.id, 'no', d.doc_no)))
    from public.trade_docs d join public.trade_doc_lines l on l.doc_id = d.id cross join lateral (select coalesce((l.data ->> 'recount_qty')::numeric, (l.data ->> 'counted_qty')::numeric) - l.qty diff) q cross join lateral (with recursive up(id, parent_id, site_id, code, kind) as (select t.id, t.parent_id, t.site_id, t.code, t.kind from public.trade_locations t where t.id = l.location_id union all select t.id, t.parent_id, t.site_id, t.code, t.kind from public.trade_locations t join up on up.parent_id = t.id and up.kind <> 'rack') select * from up order by (up.kind = 'rack') desc, (up.id = l.location_id) desc limit 1) r
    where d.unit_id = u.id and d.doc_type = 'count' and d.status = 'posted' and d.created_at > p_now - interval '60 days' and q.diff <> 0 group by r.id, r.site_id, r.code having count(distinct d.id) >= 2 on conflict (unit_id, kind, subject_key) do nothing; get diagnostics k = row_count; n := n + k;
  -- A sale line above three times the usual line of that product at that site, once there are five earlier lines in 90 days.
  insert into public.trade_flags(company_id, unit_id, site_id, kind, subject_key, title, evidence)
    select u.company_id, u.id, d.site_id, 'large_sale_line', l.id::text, d.doc_no || ': ' || trim_scale(l.qty) || ' of ' || y.sku || ', the usual line is about ' || trim_scale(round(h.usual)), jsonb_build_object('qty', l.qty, 'usual', round(h.usual, 1), 'lines', h.n, 'docs', jsonb_build_array(jsonb_build_object('id', d.id, 'no', d.doc_no)))
    from public.trade_docs d join public.trade_doc_lines l on l.doc_id = d.id and l.product_id is not null and l.qty > 0 join public.trade_products y on y.id = l.product_id cross join lateral (select avg(b.qty) usual, count(*) n from public.trade_doc_lines b join public.trade_docs a on a.id = b.doc_id where a.unit_id = u.id and a.doc_type = 'invoice' and a.status = 'posted' and a.site_id = d.site_id and b.product_id = l.product_id and b.qty > 0 and a.posted_at < d.posted_at and a.posted_at > d.posted_at - interval '90 days') h
    where d.unit_id = u.id and d.doc_type = 'invoice' and d.status = 'posted' and d.posted_at > p_now - interval '7 days' and h.n >= 5 and l.qty > 3 * h.usual on conflict (unit_id, kind, subject_key) do nothing; get diagnostics k = row_count; n := n + k;
  -- One label printed again twice or more in 30 days. The first print is not recorded there.
  insert into public.trade_flags(company_id, unit_id, site_id, kind, subject_key, title, evidence)
    select u.company_id, u.id, l.site_id, 'label_reprints', l.id || ':' || v_week, 'Bundle ' || l.lot_code || ': label printed again ' || count(*) || ' times in 30 days', jsonb_build_object('lot_id', l.id, 'count', count(*), 'reasons', jsonb_agg(a.metadata_json ->> 'reason' order by a.created_at))
    from public.audit_logs a join public.trade_lots l on l.id = a.entity_id where a.company_id = u.company_id and l.unit_id = u.id and a.entity_type = 'trade_lot' and a.action in ('trade_label.printed', 'trade_label.replaced') and a.created_at > p_now - interval '30 days' group by l.id, l.site_id, l.lot_code having count(*) >= 2 on conflict (unit_id, kind, subject_key) do nothing; get diagnostics k = row_count; n := n + k;
  select count(*) into v_open from public.trade_flags where unit_id = u.id and status = 'open';
  if v_open > 0 then perform private.trade_alert(private.trade_system_ctx(u.id), 'worth_a_look', null, null, 'Some patterns are worth a look', 'They are often innocent. Write what you found and close each one.', 'flags'); else perform private.trade_alert_clear(u.id, 'flags'); end if; return n;
end $$;

-- ------------------------------------------------------------------ the night run
create function private.trade_stock_check(u public.trade_units, p_day date) returns integer language plpgsql security definer set search_path = public, private as $$
declare v_rows jsonb := coalesce(private.trade_report(private.trade_system_ctx(u.id), 'integrity', '{}'::jsonb) -> 'rows', '[]'::jsonb); n integer := jsonb_array_length(v_rows);
begin
  insert into public.trade_stock_checks(company_id, unit_id, day, bundles, findings, details) values (u.company_id, u.id, p_day, (select count(*) from public.trade_lots where unit_id = u.id and qty > 0), n, (select coalesce(jsonb_agg(z.value order by z.ordinality), '[]'::jsonb) from jsonb_array_elements(v_rows) with ordinality z where z.ordinality <= 200)) on conflict (unit_id, day) do nothing;
  if n > 0 then perform private.trade_alert(private.trade_system_ctx(u.id), 'stock_check', null, null, 'The nightly stock check found differences', 'Open the check, count the bundles named there and ask for a correction.', 'stockcheck'); else perform private.trade_alert_clear(u.id, 'stockcheck'); end if; return n;
end $$;
-- Runs at the full hour and again with the hourly sweep. Each part happens once a day, whoever calls first.
create function private.trade_clock_unit(u public.trade_units, p_now timestamptz default now()) returns void language plpgsql security definer set search_path = public, private as $$
declare v_at timestamp := p_now at time zone 'Asia/Kolkata';
begin
  if u.onboarded_at is null then return; end if; perform pg_advisory_xact_lock(hashtextextended('trade_clock:' || u.id, 0));
  if v_at::time >= time '02:00' and not exists (select 1 from public.trade_stock_checks where unit_id = u.id and day = v_at::date) then perform private.trade_stock_check(u, v_at::date); perform private.trade_flag_scan(u, p_now); end if;
  if v_at::time >= time '09:00' then perform private.trade_late_note(u, p_now); end if;
end $$;
create function private.trade_clock(p_now timestamptz default now()) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare u public.trade_units; v_out jsonb := '[]'::jsonb;
begin
  for u in select * from public.trade_units where is_active loop
    begin perform private.trade_clock_unit(u, p_now); v_out := v_out || jsonb_build_object('unit', u.code); exception when others then v_out := v_out || jsonb_build_object('unit', u.code, 'error', sqlerrm); raise warning 'The clock run of dealer % failed: %', u.code, sqlerrm; end; end loop; return v_out;
end $$;

-- ------------------------------------------------------------------ commands and reads
create function private.trade_cmd_watch(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare f public.trade_flags; d public.trade_docs; v_status text; v_day date;
begin
  if p_command = 'flag.decide' then
    perform private.trade_need(c, '*'); v_status := p ->> 'status'; if v_status is null or v_status not in ('reviewed', 'dismissed') then raise exception 'Choose reviewed or not a problem' using errcode = '22023'; end if;
    select * into f from public.trade_flags where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'an entry') for update; if not found then raise exception 'That entry is not available to you' using errcode = '42501'; end if;
    if f.status <> 'open' then raise exception 'This was already closed by %', f.decided_by_name using errcode = '23514'; end if;
    update public.trade_flags set status = v_status, note = private.trade_txt(p, 'note', 'What you found', 5, 500), decided_by = c.actor_id, decided_by_name = c.actor_name, decided_at = clock_timestamp() where id = f.id;
    if not exists (select 1 from public.trade_flags where unit_id = c.unit_id and status = 'open') then perform private.trade_alert_clear(c.unit_id, 'flags'); end if;
    return jsonb_build_object('id', f.id, 'message', 'Closed with your note');
  elsif p_command = 'transfer.arrival' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a transfer'), array['transfer']); perform private.trade_need(c, 'transfer', d.site_id); if d.status not in ('approval', 'approved', 'in_transit') then raise exception '% has arrived or was cancelled', d.doc_no using errcode = '23514'; end if;
    v_day := private.trade_date(p, 'expected_on', 'Expected arrival'); if v_day < private.business_today() then raise exception 'The expected arrival cannot be in the past' using errcode = '22023'; end if;
    update public.trade_docs set due_at = v_day::timestamptz, updated_at = clock_timestamp() where id = d.id; perform private.trade_alert_clear(c.unit_id, 'late:transfer_late:' || d.id);
    return jsonb_build_object('id', d.id, 'message', d.doc_no || ' is expected on ' || to_char(v_day, 'DD Mon YYYY'));
  end if;
  raise exception 'Unknown control command' using errcode = '22023';
end $$;
create function private.trade_read_watch(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 10), 100)); v_status text := nullif(p ->> 'status', ''); v_kind text := nullif(p ->> 'kind', ''); v_site uuid := private.trade_uid(p, 'site_id', 'a site', false); v_boss boolean := private.trade_can(c, '*'); r jsonb;
begin
  if p_view = 'late' then
    with a as (select x.*, s.name site from private.trade_late_rows(c.unit_id) x left join public.trade_sites s on s.id = x.site_id where (x.kind <> 'approval_waiting' or v_boss) and (case when x.site_id is null then v_boss else x.site_id = any(p_sites) end) and (v_site is null or x.site_id = v_site)), g as (select * from a where v_kind is null or a.kind = v_kind)
    select jsonb_build_object('total', (select count(*) from g), 'page', v_page, 'size', v_size, 'kinds', (select coalesce(jsonb_object_agg(z.kind, z.n), '{}'::jsonb) from (select a.kind, count(*) n from a group by a.kind) z), 'limits', case when v_boss then (select jsonb_agg(jsonb_build_object('key', l.key, 'label', l.label, 'unit', l.unit, 'standard', l.standard, 'value', t.value) order by l.label) from private.trade_threshold_list() l left join public.trade_thresholds t on t.unit_id = c.unit_id and t.key = l.key where l.key in ('transfer_hours', 'transfer_undated_hours', 'unverified_hours', 'dispatch_hours', 'rack_days', 'dispute_days', 'approval_hours')) end,
      'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.kind || ':' || z.k, 'kind', z.kind, 'title', z.title, 'site', z.site, 'since', z.since, 'link', case z.kind when 'approval_waiting' then '/ims/approvals' when 'bundles_off_rack' then '/ims/stock?view=lots&status=putaway&site_id=' || z.site_id when 'dispatch_unreceived' then '/ims/incoming/' || z.dispatch_id else '/ims/documents/' || z.doc_id end) order by z.since), '[]'::jsonb) from (select * from g order by g.since, g.k limit v_size offset (v_page - 1) * v_size) z)) into r; return r;
  end if;
  perform private.trade_need(c, '*');
  if p_view = 'checks' then return jsonb_build_object('runs', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'day', z.day, 'at', z.ran_at, 'bundles', z.bundles, 'findings', z.findings) order by z.day desc), '[]'::jsonb) from (select * from public.trade_stock_checks where unit_id = c.unit_id order by day desc limit 14) z), 'latest', (select jsonb_build_object('id', z.id, 'day', z.day, 'at', z.ran_at, 'bundles', z.bundles, 'findings', z.findings, 'details', (select coalesce(jsonb_agg(e.value || jsonb_build_object('lot_id', (select l.id from public.trade_lots l where l.unit_id = c.unit_id and l.lot_code = e.value ->> 'record')) order by e.ordinality), '[]'::jsonb) from jsonb_array_elements(z.details) with ordinality e)) from public.trade_stock_checks z where z.unit_id = c.unit_id and (p ->> 'id' is null or z.id = private.trade_uid(p, 'id', 'a check')) order by z.day desc limit 1)); end if;
  with g as (select x.*, s.name site from public.trade_flags x left join public.trade_sites s on s.id = x.site_id where x.unit_id = c.unit_id and (v_kind is null or x.kind = v_kind) and (case when v_status = 'closed' then x.status <> 'open' else x.status = 'open' end))
  select jsonb_build_object('total', (select count(*) from g), 'page', v_page, 'size', v_size, 'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'kind', z.kind, 'title', z.title, 'evidence', z.evidence, 'site', z.site, 'status', z.status, 'at', z.created_at, 'by', z.decided_by_name, 'decided_at', z.decided_at, 'note', z.note) order by coalesce(z.decided_at, z.created_at) desc), '[]'::jsonb) from (select * from g order by coalesce(g.decided_at, g.created_at) desc, g.id limit v_size offset (v_page - 1) * v_size) z)) into r; return r;
end $$;

-- ------------------------------------------------------------------ connections
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when p_command in (''flag.decide'', ''transfer.arrival'') then private.trade_cmd_watch(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''late'', ''checks'', ''flags'') then return private.trade_read_watch(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    ['private.trade_threshold_list', E'(''order_cost'', ''Cost of placing one purchase order'', ''rupees'', 0)', E'(''order_cost'', ''Cost of placing one purchase order'', ''rupees'', 0),\n    (''transfer_hours'', ''A transfer is late this many hours after its expected arrival'', ''hours'', 2), (''transfer_undated_hours'', ''A transfer without a date is late this many hours after it left'', ''hours'', 48), (''dispatch_hours'', ''An Omalco dispatch not received after this many hours is late'', ''hours'', 48), (''rack_days'', ''A bundle without a rack after this many days is late'', ''days'', 2), (''dispute_days'', ''A dispute open longer than this is late'', ''days'', 7)'],
    ['private.trade_report', E'      union all select ''Unbalanced accounting entry''', E'      union all select ''In transit on no open transfer'', l.lot_code, coalesce((select d.doc_no || '' is '' || d.status from public.trade_docs d where d.id = l.transit_doc_id), ''No transfer'') from public.trade_lots l where l.unit_id = v_u and l.qty > 0 and l.status = ''in_transit'' and not exists (select 1 from public.trade_docs d where d.id = l.transit_doc_id and d.status in (''in_transit'', ''exception''))\n      union all select ''Unbalanced accounting entry'''],
    ['private.trade_sweep_unit', E'  for r in select a.*, q.escalate_roles from public.trade_alerts a', E'  if u.onboarded_at is not null then perform private.trade_late(u); perform private.trade_clock_unit(u); end if;\n  for r in select a.*, q.escalate_roles from public.trade_alerts a'],
    ['private.trade_dealer_used', 'if exists (select 1 from public.trade_docs where unit_id = p_unit)', 'if exists (select 1 from public.trade_docs where unit_id = p_unit) or exists (select 1 from public.trade_flags where unit_id = p_unit)'],
    ['private.trade_cmd_dealer', '''trade_report_runs'', ''trade_report_schedules'',', '''trade_stock_checks'', ''trade_report_runs'', ''trade_report_schedules'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop;
  -- 30 minutes past every UTC hour is the full hour in India.
  if to_regprocedure('cron.schedule(text,text,text)') is not null then execute $sql$select cron.schedule('trade-clock', '30 * * * *', 'select private.trade_clock()')$sql$; end if;
end $$;

do $$ declare f record; r record; t text; begin
  foreach t in array array['trade_stock_checks', 'trade_flags'] loop execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t); end loop;
  create trigger zz_trade_history after insert or update on public.trade_flags for each row execute function private.audit_row_change('trade');
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name like 'trade\_%' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
