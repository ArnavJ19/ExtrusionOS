begin;
set local lock_timeout = '5s';
-- Dealer inventory system, the warehouse floor:
--   * A rack audit compares the labels on a rack with the system. It is kept as it was taken and never changes stock.
--   * A dealer may demand a scan of every bundle that leaves. The rule stands in trade_post, the only writer of balances.
--   * Anybody at a site reports a problem with a bundle, a receipt or the site itself. A report never changes stock.

-- ------------------------------------------------------------------ tables
create table public.trade_rack_audits (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, audit_no text not null, location_id uuid not null, location_code text not null,
  expected integer not null check (expected >= 0), found integer not null check (found >= 0), missing integer not null check (missing >= 0), misplaced integer not null check (misplaced >= 0), unknown integer not null check (unknown >= 0), audited_by uuid not null, audited_by_name text not null, audited_at timestamptz not null default clock_timestamp(),
  unique (unit_id, audit_no), unique (company_id, id), check (expected = found + missing), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, site_id) references public.trade_sites(company_id, id), foreign key (company_id, location_id) references public.trade_locations(company_id, id), foreign key (company_id, audited_by) references public.app_users(company_id, id)
);
create index trade_rack_audits_list on public.trade_rack_audits(unit_id, audited_at desc);
create table public.trade_rack_audit_lines (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, audit_id uuid not null, code text not null check (length(code) between 1 and 200), result text not null check (result in ('found', 'missing', 'misplaced', 'unknown')), lot_id uuid,
  system_location text, system_site text, system_status text, unique (audit_id, lot_id), check ((result = 'unknown') = (lot_id is null)), foreign key (company_id, audit_id) references public.trade_rack_audits(company_id, id), foreign key (company_id, lot_id) references public.trade_lots(company_id, id)
);
create table public.trade_problems (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, problem_no text not null, kind text not null check (kind in ('damaged', 'short', 'wrong_profile', 'other')), lot_id uuid, doc_id uuid, note text check (length(note) between 1 and 500),
  reported_by uuid not null, reported_by_name text not null, reported_at timestamptz not null default clock_timestamp(),
  unique (unit_id, problem_no), unique (company_id, id), check (num_nonnulls(lot_id, doc_id) <= 1), check (kind <> 'other' or length(note) >= 5), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, site_id) references public.trade_sites(company_id, id),
  foreign key (company_id, lot_id) references public.trade_lots(company_id, id), foreign key (company_id, doc_id) references public.trade_docs(company_id, id), foreign key (company_id, reported_by) references public.app_users(company_id, id)
);
create index trade_problems_list on public.trade_problems(unit_id, reported_at desc);
-- A photo belongs to one document, one bundle or one problem report.
alter table public.trade_evidence add column problem_id uuid references public.trade_problems(id);
do $$ declare v_name text; begin
  select conname into strict v_name from pg_constraint where conrelid = 'public.trade_evidence'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%num_nonnulls(doc_id, lot_id)%';
  execute format('alter table public.trade_evidence drop constraint %I', v_name);
end $$;
alter table public.trade_evidence add constraint trade_evidence_one_owner check (num_nonnulls(doc_id, lot_id, problem_id) = 1);
create index trade_evidence_problem on public.trade_evidence(company_id, problem_id) where problem_id is not null;

-- ------------------------------------------------------------------ alerts of this part
create function private.trade_floor_rules() returns table (event_key text, label text, roles text[], priority text, escalate_roles text[]) language sql immutable set search_path = pg_catalog as $$
  select * from (values ('bundle_missing', 'Bundle not on its rack', array['warehouse_manager', 'store_supervisor'], 'high', array['inventory_manager']), ('floor_problem', 'Problem reported from the floor', array['warehouse_manager', 'store_supervisor'], 'high', array['inventory_manager'])) v(k, l, r, p, e) $$;
-- Where an alert leads. Alerts without a record of their own open the list of alerts.
create function private.trade_alert_link(p_event text, p_key text, p_doc uuid) returns text language sql immutable set search_path = pg_catalog as $$
  select case when p_event = 'floor_problem' then '/ims/problems/' || split_part(p_key, ':', 2) when p_event = 'bundle_missing' then '/ims/stock/' || split_part(p_key, ':', 2) when p_event = 'omalco_dispatched' then '/ims/incoming/' || split_part(p_key, ':', 2) when p_event = 'dispatch_unreceived' then '/ims/incoming/' || split_part(p_key, ':', 3)
    when p_event in ('worth_a_look', 'stock_check') then '/ims/checks' when p_event = 'bundles_off_rack' then '/ims/late' when p_doc is not null then '/ims/documents/' || p_doc end $$;
create function private.trade_seed_floor() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) select new.company_id, new.id, f.* from private.trade_floor_rules() f on conflict (unit_id, event_key) do nothing;
  return new;
end $$;
create trigger zzz_trade_seed_floor after insert on public.trade_units for each row execute function private.trade_seed_floor();
insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) select u.company_id, u.id, f.* from public.trade_units u cross join private.trade_floor_rules() f on conflict (unit_id, event_key) do nothing;

-- ------------------------------------------------------------------ "Scan every bundle that leaves"
create function private.trade_scan_rule(p_unit uuid) returns boolean language sql stable security definer set search_path = public, private as $$ select coalesce((private.trade_setting(p_unit, 'scan_every_bundle') #>> '{}')::boolean, false) $$;
-- The printed code, or the token inside the QR code. A replaced label still says which bundle it was on.
create function private.trade_scan_lot(p_unit uuid, p_code text) returns uuid language sql stable security definer set search_path = public, private as $$
  select coalesce((select q.ref_id from public.trade_qr_tokens q where q.unit_id = p_unit and q.kind = 'lot' and q.token = v.code), (select l.id from public.trade_lots l where l.unit_id = p_unit and l.lot_code = upper(v.code)))
  from (select regexp_replace(regexp_replace(btrim(coalesce(p_code, '')), '[?#].*$', ''), '^.*/', '') code) v where v.code <> '' $$;
-- Writes on a line that its bundle was scanned. A label of another bundle is refused whether or not the rule is on.
create function private.trade_line_scan(c private.trade_ctx, p_line uuid, p_lot uuid, p_scan text, p_late boolean default false) returns void language plpgsql security definer set search_path = public, private as $$
declare v_code text := (select lot_code from public.trade_lots where id = p_lot);
begin
  if nullif(btrim(coalesce(p_scan, '')), '') is null then
    if private.trade_scan_rule(c.unit_id) then raise exception 'Scan %. This dealer sends nothing out without a scan.', coalesce('bundle ' || v_code, 'the bundle of every line') using errcode = '23514', hint = 'scan'; end if;
    return;
  end if;
  if p_lot is null then raise exception 'Choose the bundle that was scanned' using errcode = '22023', hint = 'scan'; end if;
  if private.trade_scan_lot(c.unit_id, p_scan) is distinct from p_lot then raise exception 'The scanned label is not bundle %', v_code using errcode = '23514', hint = 'scan'; end if;
  update public.trade_doc_lines set data = data || jsonb_strip_nulls(jsonb_build_object('scanned', true, 'scanned_by', c.actor_id, 'scanned_late', case when p_late then true end)) where id = p_line;
end $$;
-- The lines of a counter bill, in the order they were priced.
create function private.trade_sale_scans(c private.trade_ctx, p_doc uuid, p_lines jsonb) returns void language plpgsql security definer set search_path = public, private as $$
declare r record; e jsonb;
begin
  for r in select id, line_no, lot_id from public.trade_doc_lines where doc_id = p_doc and status <> 'charge' order by line_no loop
    e := p_lines -> (r.line_no - 1); perform private.trade_line_scan(c, r.id, r.lot_id, e ->> 'scan', coalesce((e ->> 'scan_late')::boolean, false));
  end loop;
end $$;
-- Called by trade_post for every movement that takes material off the site. An order line was scanned when it was picked.
create function private.trade_scan_need(p_unit uuid, p_code text, p_line uuid) returns void language plpgsql stable security definer set search_path = public, private as $$
begin
  if private.trade_scan_rule(p_unit) and not exists (select 1 from public.trade_doc_lines x where x.id = p_line and (coalesce((x.data ->> 'scanned')::boolean, false) or x.parent_line_id is not null)) then
    raise exception 'Scan bundle %. This dealer sends nothing out without a scan.', coalesce((select l.lot_code from public.trade_doc_lines x join public.trade_lots l on l.id = x.lot_id where x.id = p_line), p_code) using errcode = '23514', hint = 'scan'; end if;
end $$;
-- A slip written without a connection already gave the material away. The person who settles it scans or types the bundle of each line that has none, and the bill says the scan came later.
create function private.trade_offline_scans(c private.trade_ctx, p_slip uuid, p_scans jsonb) returns void language plpgsql security definer set search_path = public, private as $$
declare s public.trade_offline_slips; e jsonb; l public.trade_lots; v_lines jsonb; v_line jsonb; v_n integer;
begin
  if p_scans is null or p_scans = 'null'::jsonb then return; end if;
  if jsonb_typeof(p_scans) <> 'array' or jsonb_array_length(p_scans) > 200 then raise exception 'The scans are not readable' using errcode = '22023'; end if;
  select * into s from public.trade_offline_slips where id = p_slip; v_lines := s.payload -> 'lines';
  for e in select value from jsonb_array_elements(p_scans) loop
    v_n := private.trade_num(e, 'line_no', 'Line', 1, 200)::integer; v_line := v_lines -> (v_n - 1); if v_line is null then raise exception 'The slip has no line %', v_n using errcode = '22023'; end if;
    select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_scan_lot(c.unit_id, private.trade_txt(e, 'scan', 'Bundle code', 3, 300));
    if not found or l.site_id <> s.site_id then raise exception 'That code is no bundle of this site' using errcode = '23514', hint = 'scan'; end if;
    if l.product_id::text is distinct from v_line ->> 'product_id' or l.length_mm is distinct from (v_line ->> 'length_mm')::numeric then raise exception 'Bundle % is not the material of line %', l.lot_code, v_n using errcode = '23514', hint = 'scan'; end if;
    v_lines := jsonb_set(v_lines, array[(v_n - 1)::text], v_line || jsonb_build_object('lot_id', l.id, 'scan', l.lot_code, 'scan_late', true));
  end loop;
  update public.trade_offline_slips set payload = jsonb_set(payload, '{lines}', v_lines) where id = s.id;
end $$;

-- ------------------------------------------------------------------ commands
create function private.trade_rack_lots(p_location uuid) returns setof public.trade_lots language sql stable security definer set search_path = public, private as $$
  with recursive t(id) as (select p_location union select y.id from public.trade_locations y join t on y.parent_id = t.id) select l.* from public.trade_lots l join t on t.id = l.location_id where l.qty > 0 $$;
create function private.trade_cmd_floor(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare g public.trade_locations; s public.trade_sites; a public.trade_rack_audits; l public.trade_lots; d public.trade_docs; r public.trade_doc_lines; o public.trade_problems; x record; v_code text; v_seen uuid[] := '{}'; v_odd text[] := '{}'; v_rack uuid[]; v_id uuid; v_lines jsonb := '[]'::jsonb; v_kind text; v_note text; v_left integer;
begin
  if p_command = 'audit.rack' then
    select t.* into g from public.trade_locations t join public.trade_sites w on w.id = t.site_id where t.company_id = c.company_id and w.unit_id = c.unit_id and t.id = private.trade_uid(p, 'location_id', 'a rack'); if not found then raise exception 'Choose a rack of this dealer' using errcode = '42501'; end if;
    s := private.trade_site_row(c, g.site_id); perform private.trade_need(c, 'labels', s.id);
    if jsonb_typeof(p -> 'codes') is distinct from 'array' then raise exception 'The list of codes is not readable' using errcode = '22023'; end if;
    if jsonb_array_length(p -> 'codes') > 500 then raise exception 'One audit holds 500 codes. Finish this one and audit the shelves one by one.' using errcode = '22023'; end if;
    if jsonb_array_length(p -> 'codes') = 0 and not coalesce((p ->> 'empty')::boolean, false) then raise exception 'Scan the bundles, or confirm that the rack is empty' using errcode = '22023'; end if;
    select coalesce(array_agg(z.id), '{}') into v_rack from private.trade_rack_lots(g.id) z;
    for x in select left(btrim(value), 200) code from jsonb_array_elements_text(p -> 'codes') loop
      if x.code = '' then continue; end if;
      v_code := left(regexp_replace(regexp_replace(x.code, '[?#].*$', ''), '^.*/', ''), 200); if v_code = '' then v_code := x.code; end if;
      select * into l from public.trade_lots where id = private.trade_scan_lot(c.unit_id, x.code);
      if not found then if not upper(v_code) = any(v_odd) then v_odd := v_odd || upper(v_code); v_lines := v_lines || jsonb_build_object('code', v_code, 'result', 'unknown'); end if; continue; end if;
      if l.id = any(v_seen) then continue; end if; v_seen := v_seen || l.id;
      v_lines := v_lines || jsonb_build_object('code', l.lot_code, 'result', case when l.id = any(v_rack) then 'found' else 'misplaced' end, 'lot_id', l.id, 'system_location', (select code from public.trade_locations where id = l.location_id), 'system_site', (select name from public.trade_sites where id = l.site_id), 'system_status', l.status);
    end loop;
    for l in select z.* from private.trade_rack_lots(g.id) z where not z.id = any(v_seen) order by z.lot_code loop
      v_lines := v_lines || jsonb_build_object('code', l.lot_code, 'result', 'missing', 'lot_id', l.id, 'system_location', (select code from public.trade_locations where id = l.location_id), 'system_site', s.name, 'system_status', l.status); end loop;
    insert into public.trade_rack_audits(company_id, unit_id, site_id, audit_no, location_id, location_code, expected, found, missing, misplaced, unknown, audited_by, audited_by_name)
      select c.company_id, c.unit_id, s.id, private.trade_next_no(c.unit_id, 'ra', private.business_today()), g.id, g.code, count(*) filter (where e ->> 'result' in ('found', 'missing')), count(*) filter (where e ->> 'result' = 'found'), count(*) filter (where e ->> 'result' = 'missing'), count(*) filter (where e ->> 'result' = 'misplaced'), count(*) filter (where e ->> 'result' = 'unknown'), c.actor_id, c.actor_name from jsonb_array_elements(v_lines) e returning * into a;
    insert into public.trade_rack_audit_lines(company_id, audit_id, code, result, lot_id, system_location, system_site, system_status) select c.company_id, a.id, e ->> 'code', e ->> 'result', (e ->> 'lot_id')::uuid, e ->> 'system_location', e ->> 'system_site', e ->> 'system_status' from jsonb_array_elements(v_lines) e;
    -- A bundle that turned up needs no search any more. One that is still missing after its task was closed gets a new task.
    for x in select e ->> 'lot_id' lot, e ->> 'code' code, e ->> 'result' result from jsonb_array_elements(v_lines) e where e ->> 'lot_id' is not null loop
      if x.result = 'missing' then perform private.trade_alert(c, 'bundle_missing', s.id, null, 'Find bundle ' || x.code || ' (not on rack ' || g.code || ')', a.audit_no || ' could not find it. If it is truly gone, count the rack. Do not correct the stock by hand.', 'find:' || x.lot);
      else perform private.trade_alert_clear(c.unit_id, 'find:' || x.lot); end if; end loop;
    return jsonb_build_object('id', a.id, 'audit_no', a.audit_no, 'location', a.location_code, 'found', a.found, 'missing', a.missing, 'misplaced', a.misplaced, 'unknown', a.unknown, 'message', a.audit_no || ' of ' || a.location_code || ': ' || a.found || ' found, ' || a.missing || ' missing, ' || a.misplaced || ' misplaced, ' || a.unknown || ' unknown');

  elsif p_command in ('transfer.load', 'transfer.unload') then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a transfer'), array['transfer']); perform private.trade_need(c, 'transfer', d.site_id);
    if d.status <> 'approved' then raise exception '% is not waiting to be loaded', d.doc_no using errcode = '23514'; end if;
    if p_command = 'transfer.load' and p ->> 'scan' is not null then
      v_id := private.trade_scan_lot(c.unit_id, private.trade_txt(p, 'scan', 'Bundle code', 3, 300)); select * into r from public.trade_doc_lines where doc_id = d.id and lot_id = v_id;
      if not found then raise exception 'That bundle is not on %', d.doc_no using errcode = '23514', hint = 'scan'; end if;
    else
      select * into r from public.trade_doc_lines where doc_id = d.id and id = private.trade_uid(p, 'line_id', 'a bundle'); if not found then raise exception 'That bundle is not on %', d.doc_no using errcode = '42501'; end if;
      if p_command = 'transfer.load' and private.trade_scan_rule(c.unit_id) then raise exception 'Scan the bundle. Ticking by hand is switched off at this dealer.' using errcode = '23514', hint = 'scan'; end if;
    end if;
    v_code := (select lot_code from public.trade_lots where id = r.lot_id);
    if p_command = 'transfer.unload' then update public.trade_doc_lines set data = data - array['loaded', 'loaded_by', 'loaded_at', 'scanned', 'scanned_by'] where id = r.id;
    elsif not coalesce((r.data ->> 'scanned')::boolean, false) then
      update public.trade_doc_lines set data = data || jsonb_build_object('loaded', true, 'loaded_by', c.actor_name, 'loaded_at', clock_timestamp()) where id = r.id; if p ->> 'scan' is not null then perform private.trade_line_scan(c, r.id, r.lot_id, p ->> 'scan'); end if; end if;
    select count(*) into v_left from public.trade_doc_lines where doc_id = d.id and not coalesce((data ->> 'loaded')::boolean, false);
    return jsonb_build_object('id', d.id, 'line_id', r.id, 'left', v_left, 'message', v_code || case p_command when 'transfer.load' then ' loaded. ' else ' taken off. ' end || v_left || ' still to load.');

  elsif p_command = 'problem.report' then
    v_kind := private.trade_txt(p, 'kind', 'Kind of problem', 3, 20); if v_kind not in ('damaged', 'short', 'wrong_profile', 'other') then raise exception 'Choose the kind of problem' using errcode = '22023'; end if;
    v_note := private.trade_txt(p, 'note', 'What is wrong', case when v_kind = 'other' then 5 else 1 end, 500, v_kind = 'other');
    if p ->> 'code' is not null or p ->> 'lot_id' is not null then
      v_id := case when p ->> 'lot_id' is not null then private.trade_uid(p, 'lot_id', 'a bundle') else private.trade_scan_lot(c.unit_id, private.trade_txt(p, 'code', 'Bundle code', 3, 300)) end;
      select * into l from public.trade_lots where unit_id = c.unit_id and id = v_id; if not found or not l.site_id = any(private.trade_sites_visible(c)) then raise exception 'That bundle is not at your site' using errcode = '42501'; end if; s := private.trade_site_row(c, l.site_id);
    elsif p ->> 'doc_id' is not null then d := private.trade_doc_row(c, private.trade_uid(p, 'doc_id', 'a receipt'), array['receipt'], false); s := private.trade_site_row(c, d.site_id);
    else s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); end if;
    if not s.id = any(private.trade_sites_visible(c)) then raise exception 'Choose a site you work at' using errcode = '42501'; end if; perform private.trade_need(c, 'view', s.id);
    insert into public.trade_problems(company_id, unit_id, site_id, problem_no, kind, lot_id, doc_id, note, reported_by, reported_by_name) values (c.company_id, c.unit_id, s.id, private.trade_next_no(c.unit_id, 'pr', private.business_today()), v_kind, l.id, d.id, v_note, c.actor_id, c.actor_name) returning * into o;
    perform private.trade_alert(c, 'floor_problem', s.id, null, case v_kind when 'damaged' then 'Damage' when 'short' then 'Short quantity' when 'wrong_profile' then 'Wrong profile' else 'A problem' end || ' reported: ' || coalesce(l.lot_code, d.doc_no, s.name), v_note, 'problem:' || o.id);
    -- The person who reported it knows already.
    delete from public.notifications n using public.trade_alerts z where z.unit_id = c.unit_id and z.alert_key = 'problem:' || o.id and n.entity_reference = 'trade:' || z.id and n.recipient_user_id = c.actor_id;
    return jsonb_build_object('id', o.id, 'problem_no', o.problem_no, 'message', o.problem_no || ' was reported to the store manager. The stock did not change.');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ reads
create function private.trade_read_floor(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 10), 100)); v_status text := nullif(p ->> 'status', ''); v_q text := lower(left(btrim(coalesce(p ->> 'search', '')), 80)); v_site uuid := private.trade_uid(p, 'site_id', 'a site', false); v_kind text := nullif(p ->> 'kind', ''); r jsonb;
begin
  if p_view = 'audit.rack' then
    -- What should be here. Quantities stay out, so an open blind count is not given away.
    select jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name, 'site', s.name, 'site_id', s.id, 'expected', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'lot_code', l.lot_code, 'tokens', (select coalesce(jsonb_agg(q.token), '[]'::jsonb) from public.trade_qr_tokens q where q.unit_id = c.unit_id and q.kind = 'lot' and q.ref_id = l.id), 'sku', y.sku, 'length_mm', l.length_mm, 'bin', b.code) order by b.code, l.lot_code), '[]'::jsonb) from private.trade_rack_lots(t.id) l join public.trade_products y on y.id = l.product_id left join public.trade_locations b on b.id = l.location_id)) into r
      from public.trade_locations t join public.trade_sites s on s.id = t.site_id where t.id = private.trade_uid(p, 'location_id', 'a rack') and s.unit_id = c.unit_id and s.id = any(p_sites);
    if r is null then raise exception 'Choose a rack of your site' using errcode = '42501'; end if; perform private.trade_need(c, 'labels', (r ->> 'site_id')::uuid); return r;
  elsif p_view = 'audits' then
    with g as (select x.*, s.name site from public.trade_rack_audits x join public.trade_sites s on s.id = x.site_id where x.unit_id = c.unit_id and x.site_id = any(p_sites) and (v_site is null or x.site_id = v_site) and (v_status is null or (v_status = 'clean') = (x.missing + x.misplaced + x.unknown = 0)) and (v_q = '' or strpos(lower(concat_ws(' ', x.audit_no, x.location_code, x.audited_by_name)), v_q) > 0))
    select jsonb_build_object('total', (select count(*) from g), 'page', v_page, 'size', v_size, 'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'audit_no', z.audit_no, 'location', z.location_code, 'site', z.site, 'expected', z.expected, 'found', z.found, 'missing', z.missing, 'misplaced', z.misplaced, 'unknown', z.unknown, 'by', z.audited_by_name, 'at', z.audited_at) order by z.audited_at desc), '[]'::jsonb) from (select * from g order by audited_at desc limit v_size offset (v_page - 1) * v_size) z)) into r; return r;
  elsif p_view = 'audit.get' then
    select jsonb_build_object('id', x.id, 'audit_no', x.audit_no, 'location', x.location_code, 'location_id', x.location_id, 'site', s.name, 'expected', x.expected, 'found', x.found, 'missing', x.missing, 'misplaced', x.misplaced, 'unknown', x.unknown, 'by', x.audited_by_name, 'at', x.audited_at, 'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'code', y.code, 'result', y.result, 'lot_id', y.lot_id, 'location', y.system_location, 'site', y.system_site, 'status', y.system_status, 'task', (select z.status from public.trade_alerts z where z.unit_id = c.unit_id and z.alert_key = 'find:' || y.lot_id and y.result = 'missing' order by z.created_at desc limit 1)) order by array_position(array['missing', 'misplaced', 'unknown', 'found'], y.result), y.code), '[]'::jsonb) from public.trade_rack_audit_lines y where y.audit_id = x.id)) into r
      from public.trade_rack_audits x join public.trade_sites s on s.id = x.site_id where x.unit_id = c.unit_id and x.site_id = any(p_sites) and x.id = private.trade_uid(p, 'id', 'an audit'); if r is null then raise exception 'That audit is not available to you' using errcode = '42501'; end if; return r;
  elsif p_view in ('problems', 'problem.get') then
    with g as (select x.*, s.name site, l.lot_code, d.doc_no, coalesce(a.status, 'recorded') state, a.id alert_id, a.roles alert_roles, a.resolution, u.full_name closed_by, a.resolved_at from public.trade_problems x join public.trade_sites s on s.id = x.site_id left join public.trade_lots l on l.id = x.lot_id left join public.trade_docs d on d.id = x.doc_id left join lateral (select z.* from public.trade_alerts z where z.unit_id = x.unit_id and z.alert_key = 'problem:' || x.id order by z.created_at desc limit 1) a on true left join public.app_users u on u.id = a.resolved_by
      where x.unit_id = c.unit_id and x.site_id = any(p_sites) and (p_view = 'problems' or x.id = private.trade_uid(p, 'id', 'a report')) and (v_site is null or x.site_id = v_site) and (v_kind is null or x.kind = v_kind)),
    h as (select * from g where (p_view = 'problem.get' or v_status is null or (v_status = 'waiting' and state in ('open', 'acknowledged')) or state = v_status) and (v_q = '' or strpos(lower(concat_ws(' ', problem_no, lot_code, doc_no, note, reported_by_name)), v_q) > 0))
    select jsonb_build_object('total', (select count(*) from h), 'page', v_page, 'size', v_size, 'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'problem_no', z.problem_no, 'kind', z.kind, 'lot_id', z.lot_id, 'lot_code', z.lot_code, 'doc_id', z.doc_id, 'doc_no', z.doc_no, 'site', z.site, 'note', z.note, 'by', z.reported_by_name, 'at', z.reported_at, 'status', z.state, 'resolution', z.resolution, 'closed_by', z.closed_by, 'closed_at', z.resolved_at, 'unit_id', z.unit_id, 'alert_id', z.alert_id, 'can_close', z.alert_id is not null and (c.super or exists (select 1 from public.trade_staff q where q.unit_id = c.unit_id and q.user_id = c.actor_id and q.is_active and (q.role = any(z.alert_roles) or q.role in ('unit_admin', 'director', 'inventory_manager')))), 'photos', (select count(*) from public.trade_evidence w where w.problem_id = z.id),
      'evidence', case when p_view = 'problem.get' then (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'caption', w.caption, 'mime', w.mime_type, 'by', w.added_by_name, 'at', w.added_at) order by w.added_at), '[]'::jsonb) from public.trade_evidence w where w.problem_id = z.id) end) order by z.reported_at desc), '[]'::jsonb) from (select * from h order by reported_at desc limit v_size offset (v_page - 1) * v_size) z)) into r;
    if p_view = 'problem.get' then if (r ->> 'total')::integer = 0 then raise exception 'That report is not available to you' using errcode = '42501'; end if; return r #> '{rows,0}'; end if; return r;
  end if;
  raise exception 'Unknown view' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ the rule and the new commands in the existing functions
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when p_command in (''audit.rack'', ''transfer.load'', ''transfer.unload'', ''problem.report'') then private.trade_cmd_floor(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''audit.rack'', ''audits'', ''audit.get'', ''problems'', ''problem.get'') then return private.trade_read_floor(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    ['public.trade_read', E'''product_id'', y.id, ''uom'', case when y.kind', E'''product_id'', y.id, ''kg_per_m'', private.trade_kg_per_m(y), ''uom'', case when y.kind'],
    ['public.trade_read', E'if r ->> ''doc_id'' is not null then perform private.trade_doc_row(', E'if exists (select 1 from public.trade_evidence w join public.trade_problems y on y.id = w.problem_id where w.id = (p ->> ''id'')::uuid and w.unit_id = c.unit_id) then if not exists (select 1 from public.trade_evidence w join public.trade_problems y on y.id = w.problem_id where w.id = (p ->> ''id'')::uuid and y.site_id = any(v_sites)) then raise exception ''That report is not available to you'' using errcode = ''42501''; end if; return r; end if;\n    if r ->> ''doc_id'' is not null then perform private.trade_doc_row('],
    ['private.trade_post', E'  v_qty := l.qty + p_qty;', E'  if (p_type in (''sales_issue'', ''internal_issue'', ''inter_unit_transfer'') and p_qty < 0) or (p_type = ''warehouse_transfer'' and p_opts ->> ''status'' = ''in_transit'') then perform private.trade_scan_need(c.unit_id, l.lot_code, (p_opts ->> ''line_id'')::uuid); end if;\n  v_qty := l.qty + p_qty;'],
    ['private.trade_cmd_sale', E'    perform private.trade_put_lines(d, v_priced);', E'    perform private.trade_put_lines(d, v_priced);\n    perform private.trade_sale_scans(c, d.id, p -> ''lines'');'],
    ['private.trade_invoice_post', E'      update public.trade_doc_lines set qty_invoiced = qty_invoiced + r.qty where id = r.parent_line_id;', E'      update public.trade_doc_lines set qty_invoiced = qty_invoiced + r.qty where id = r.parent_line_id;\n      update public.trade_doc_lines set data = data || ''{"scanned": true}'' where id = r.id;   -- nothing is picked without its label'],
    ['private.trade_cmd_lot', E'v_q, pr.uom, v_kg, ''issued'') returning id into v_line;', E'v_q, pr.uom, v_kg, ''issued'') returning id into v_line;\n    perform private.trade_line_scan(c, v_line, l.id, p ->> ''scan'');'],
    ['private.trade_cmd_service', E'if p_command = ''offline.retry'' then v_kind :=', E'if p_command = ''offline.retry'' then perform private.trade_offline_scans(c, f.id, p -> ''scans''); v_kind :='],
    ['private.trade_offline_pack', E'''single_piece_always'', v_single,', E'''single_piece_always'', v_single, ''scan_rule'', private.trade_scan_rule(c.unit_id),'],
    ['private.trade_read_service', E'''length_mm'', y ->> ''length_mm'')', E'''length_mm'', y ->> ''length_mm'', ''scanned'', y ->> ''scan'' is not null)'],
    ['private.trade_settings_check', E'''single_piece_always'', ''quote_needs_approval'', ''ai_enabled'') and', E'''single_piece_always'', ''quote_needs_approval'', ''ai_enabled'', ''scan_every_bundle'') and'],
    ['private.trade_settings_check', E'''ai_enabled'', ''ai_mode'', ''charge_sac''', E'''ai_enabled'', ''scan_every_bundle'', ''ai_mode'', ''charge_sac'''],
    ['private.trade_alert_send', E'case when a.doc_id is not null then ''/ims/documents/'' || a.doc_id when a.event_key = ''omalco_dispatched'' then ''/ims/incoming/'' || split_part(a.alert_key, '':'', 2) else ''/ims/alerts'' end', E'coalesce(private.trade_alert_link(a.event_key, a.alert_key, a.doc_id), ''/ims/alerts'')'],
    ['private.trade_read_work', E'''doc_id'', z.doc_id, ''dispatch_id'', case when z.event_key', E'''doc_id'', z.doc_id, ''link'', private.trade_alert_link(z.event_key, z.alert_key, z.doc_id), ''dispatch_id'', case when z.event_key'],
    -- The list of files knows a photo of a problem report as well.
    ['private.trade_read_work', 'select w.*, d.doc_no, d.doc_type, l.lot_code, s.id sid,', 'select w.*, d.doc_no, d.doc_type, l.lot_code, y.problem_no, s.id sid,'],
    ['private.trade_read_work', 'left join public.trade_lots l on l.id = w.lot_id join public.trade_sites s on s.id = coalesce(d.site_id, l.site_id)', 'left join public.trade_lots l on l.id = w.lot_id left join public.trade_problems y on y.id = w.problem_id join public.trade_sites s on s.id = coalesce(d.site_id, l.site_id, y.site_id)'],
    ['private.trade_read_work', 'concat_ws('' '', caption, doc_no, lot_code, added_by_name)', 'concat_ws('' '', caption, doc_no, lot_code, problem_no, added_by_name)'],
    ['private.trade_read_work', '''lot_code'', z.lot_code, ''site'', z.site,', '''lot_code'', z.lot_code, ''problem_id'', z.problem_id, ''problem_no'', z.problem_no, ''site'', z.site,'],
    ['private.trade_read_work', 'or exists (select 1 from public.trade_lots l where l.unit_id = c.unit_id and l.id::text = split_part(o.name, ''/'', 2))', 'or exists (select 1 from public.trade_lots l where l.unit_id = c.unit_id and l.id::text = split_part(o.name, ''/'', 2)) or exists (select 1 from public.trade_problems y where y.unit_id = c.unit_id and y.id::text = split_part(o.name, ''/'', 2))'],
    ['private.trade_cmd_extra', E'    else select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_uid(p, ''lot_id'', ''a bundle'');', E'    elsif p ->> ''problem_id'' is not null then select z.id into v_id from public.trade_problems z where z.unit_id = c.unit_id and z.id = private.trade_uid(p, ''problem_id'', ''a report'') and z.site_id = any(private.trade_sites_visible(c)); if not found then raise exception ''That report is not available to you'' using errcode = ''42501''; end if; v_ref := v_id;\n    else select * into l from public.trade_lots where unit_id = c.unit_id and id = private.trade_uid(p, ''lot_id'', ''a bundle'');'],
    ['private.trade_cmd_extra', E'insert into public.trade_evidence(company_id, unit_id, doc_id, lot_id, caption,', E'insert into public.trade_evidence(company_id, unit_id, problem_id, doc_id, lot_id, caption,'],
    ['private.trade_cmd_extra', E'values (c.company_id, c.unit_id, d.id, l.id, private.trade_txt(p, ''caption''', E'values (c.company_id, c.unit_id, case when p ->> ''doc_id'' is null then v_id end, d.id, l.id, private.trade_txt(p, ''caption'''],
    ['private.trade_dealer_used', 'if exists (select 1 from public.trade_docs where unit_id = p_unit)', 'if exists (select 1 from public.trade_docs where unit_id = p_unit) or exists (select 1 from public.trade_rack_audits where unit_id = p_unit) or exists (select 1 from public.trade_problems where unit_id = p_unit)']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop;
end $$;

do $$ declare f record; r record; t text; begin
  foreach t in array array['trade_rack_audits', 'trade_rack_audit_lines', 'trade_problems'] loop
    execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t); execute format('create trigger a_trade_immutable before update or delete on public.%I for each row execute function private.fs_guard_append_only()', t); end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name like 'trade\_%' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
