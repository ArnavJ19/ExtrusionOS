begin;
set local lock_timeout = '5s';

create table private.fs_dispatch_manifest_approvals (
  company_id uuid not null,
  dispatch_id uuid not null,
  approved_by uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  primary key (company_id, dispatch_id),
  foreign key (company_id, dispatch_id) references public.dispatches(company_id, id),
  foreign key (company_id, approved_by) references public.app_users(company_id, id)
);

create table private.fs_dispatch_load_scans (
  company_id uuid not null,
  dispatch_id uuid not null,
  packing_id uuid not null,
  scan_id uuid not null default gen_random_uuid(),
  label_code text not null,
  qr_code_id uuid references public.qr_codes(id),
  loaded_by uuid not null,
  loaded_at timestamptz not null default clock_timestamp(),
  removed_by uuid,
  removed_at timestamptz,
  remove_reason text,
  primary key (company_id, dispatch_id, scan_id),
  foreign key (company_id, dispatch_id) references private.fs_dispatch_manifest_approvals(company_id, dispatch_id),
  foreign key (company_id, dispatch_id, packing_id) references public.packing_list_items(company_id, dispatch_id, id),
  foreign key (company_id, loaded_by) references public.app_users(company_id, id),
  foreign key (company_id, removed_by) references public.app_users(company_id, id),
  check (num_nonnulls(removed_by, removed_at, remove_reason) in (0, 3))
);
create unique index fs_dispatch_active_bundle_scan on private.fs_dispatch_load_scans(company_id, dispatch_id, packing_id)
  where removed_at is null;
create unique index fs_dispatch_active_qr_scan on private.fs_dispatch_load_scans(company_id, qr_code_id)
  where removed_at is null and qr_code_id is not null;

create table private.fs_dispatch_gate_releases (
  company_id uuid not null,
  dispatch_id uuid not null,
  weighing_session_id uuid not null,
  policy_revision integer not null,
  evidence jsonb not null,
  released_by uuid not null,
  released_at timestamptz not null default clock_timestamp(),
  primary key (company_id, dispatch_id),
  foreign key (company_id, dispatch_id) references private.fs_dispatch_manifest_approvals(company_id, dispatch_id),
  foreign key (company_id, weighing_session_id) references public.weighing_sessions(company_id, id),
  foreign key (company_id, released_by) references public.app_users(company_id, id)
);

alter table private.fs_dispatch_manifest_approvals enable row level security;
alter table private.fs_dispatch_load_scans enable row level security;
alter table private.fs_dispatch_gate_releases enable row level security;
revoke all on private.fs_dispatch_manifest_approvals, private.fs_dispatch_load_scans, private.fs_dispatch_gate_releases
  from public, anon, authenticated, service_role;
create trigger fs_manifest_approval_immutable before update or delete on private.fs_dispatch_manifest_approvals
  for each row execute function private.fs_immutable_ledger();
create trigger fs_gate_release_immutable before update or delete on private.fs_dispatch_gate_releases
  for each row execute function private.fs_immutable_ledger();

create function private.fs_dispatch_loader() returns uuid
language sql stable set search_path = pg_catalog as $$
  select private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch']);
$$;

create function private.fs_approve_dispatch_manifest(p_company uuid, p_dispatch uuid) returns uuid
language plpgsql set search_path = pg_catalog as $$
declare d public.dispatches;
begin
  select * into d from public.dispatches where (company_id, id) = (p_company, p_dispatch) for update;
  if not found or d.delivery_status <> 'pending' then
    raise exception 'Choose a pending dispatch in this company' using errcode = '23514';
  end if;
  if not exists (select 1 from private.fs_dispatch_manifest_approvals where (company_id, dispatch_id) = (p_company, p_dispatch)) then
    perform private.assert_dispatch_ready(p_dispatch);
    perform private.assert_dispatch_source_units(p_dispatch);
    insert into private.fs_dispatch_manifest_approvals(company_id, dispatch_id, approved_by)
      values (p_company, p_dispatch, auth.uid());
  end if;
  return p_dispatch;
end;
$$;

-- The original save command now approves a pending manifest. The original delivery
-- transition still activates it, validates source balances and posts dispatch stock.
create or replace function private.save_ready_dispatch_atomic(p_dispatch_id uuid, p_dispatch jsonb, p_items jsonb)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.fs_dispatch_loader();
  d public.dispatches;
  dispatch_id uuid;
  tare numeric := round(coalesce(nullif(p_dispatch->>'total_tare_weight_kg', '')::numeric, 0), 3);
begin
  if jsonb_typeof(p_dispatch) is distinct from 'object' or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items) = 0 or not (tare >= 0 and tare < 'Infinity'::numeric) then
    raise exception 'Enter a dispatch with measured physical bundles and valid tare weights' using errcode = '22023';
  end if;
  if p_dispatch_id is not null then
    select * into d from public.dispatches where (company_id, id) = (c, p_dispatch_id) for update;
    if not found or d.delivery_status <> 'pending' then
      raise exception 'Choose a pending dispatch in this company' using errcode = '23514';
    end if;
    if (p_dispatch->>'order_id')::uuid is distinct from d.order_id then
      raise exception 'Dispatch order cannot change after creation' using errcode = '23514';
    end if;
  end if;
  dispatch_id := private.save_dispatch_atomic(p_dispatch_id, p_dispatch || jsonb_build_object(
    'delivery_status', 'pending', 'number_of_bundles', jsonb_array_length(p_items)), p_items, null);
  update public.dispatches set total_tare_weight_kg = tare, updated_at = now() where (company_id, id) = (c, dispatch_id);
  return private.fs_approve_dispatch_manifest(c, dispatch_id);
end;
$$;

create function public.approve_existing_dispatch_manifest(p_dispatch uuid) returns uuid
language sql security definer set search_path = pg_catalog as $$
  select private.fs_approve_dispatch_manifest(private.fs_dispatch_loader(), p_dispatch);
$$;

create function private.fs_freeze_approved_manifest() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare d public.dispatches;
  old_id uuid;
  new_id uuid;
begin
  if tg_op <> 'INSERT' then old_id := old.dispatch_id; end if;
  if tg_op <> 'DELETE' then new_id := new.dispatch_id; end if;
  for d in select * from public.dispatches where id in (old_id, new_id) order by id for update loop
    if exists (select 1 from private.fs_dispatch_manifest_approvals where (company_id, dispatch_id) = (d.company_id, d.id)) then
      raise exception 'The approved manifest is locked for loading' using errcode = '23514';
    end if;
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger a_fs_freeze_approved_manifest before insert or update or delete on public.packing_list_items
  for each row execute function private.fs_freeze_approved_manifest();

create function private.fs_assert_dispatch_bundle_finishing(b public.packing_list_items) returns void
language plpgsql set search_path = pg_catalog as $$
declare receipt uuid;
  allocation uuid;
begin
  if b.source_kind is distinct from 'production' then
    if b.finishing_job_id is not null and private.fs_finishing_release_hold(b.company_id, b.finishing_job_id) is not null then
      raise exception 'Current quality or custody evidence holds this finishing receipt' using errcode = '23514';
    end if;
    return;
  end if;
  receipt := private.fs_resolve_packing_finishing(b.company_id, coalesce(b.production_job_id, b.source_line_id), b.source_kind, b.finishing_job_id);
  select l.allocation_id into allocation from public.finishing_jobs f join public.production_job_lines l
    on (l.company_id, l.allocation_id) = (f.company_id, f.production_allocation_id)
    where (f.company_id, f.id, l.production_job_id, l.order_item_id) = (b.company_id, receipt, b.production_job_id, b.order_item_id);
  if not private.fs_check_shared_lot(b.company_id, receipt, allocation, row(b.net_weight_kg, b.number_of_pieces, b.net_length_m), b.id, null) then
    perform private.fs_assert_packing_finishing(b.company_id, receipt, b.net_weight_kg, b.id);
  end if;
end;
$$;

create or replace function private.fs_check_finishing_at_dispatch() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare b public.packing_list_items;
begin
  for b in select * from public.packing_list_items where (company_id, dispatch_id) = (new.company_id, new.id)
    order by production_job_id, id loop
    perform private.fs_assert_dispatch_bundle_finishing(b);
  end loop;
  return new;
end;
$$;

create function public.scan_dispatch_bundle(p_dispatch uuid, p_code text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.fs_dispatch_loader();
  code text := btrim(p_code);
  qr public.qr_codes;
  b public.packing_list_items;
  match_ids uuid[];
  result uuid;
begin
  if code is null or length(code) not between 1 and 200 or code ~ '[[:cntrl:]]' or code ~* '^[a-z][a-z0-9+.-]*://' then
    raise exception 'Scan or enter an ExtrusionOS bundle label' using errcode = '22023';
  end if;
  perform 1 from public.dispatches d join private.fs_dispatch_manifest_approvals m
    on (m.company_id, m.dispatch_id) = (d.company_id, d.id)
    where (d.company_id, d.id) = (c, p_dispatch) and d.delivery_status = 'pending' for update of d;
  if not found then raise exception 'Choose an open dispatch with an approved manifest' using errcode = '23514'; end if;

  select * into qr from public.qr_codes where company_id = c and qr_value = code for share;
  if found then
    if qr.status is distinct from 'active' or qr.expires_at <= clock_timestamp() then
      raise exception 'This QR label is withdrawn or expired. Use the current label' using errcode = '23514';
    end if;
    if qr.entity_type = 'dispatch_package' then
      select * into b from public.packing_list_items where (company_id, id) = (c, qr.entity_id);
    elsif qr.entity_type = 'inventory_batch' then
      select array_agg(id order by id) into match_ids from public.packing_list_items
        where (company_id, dispatch_id, profile_stock_batch_id) = (c, p_dispatch, qr.entity_id);
      if cardinality(match_ids) > 1 then
        raise exception 'This stock QR identifies more than one bundle. Scan the specific bundle label' using errcode = '23514';
      end if;
      select p.* into b from public.packing_list_items p join public.profile_stock_batches s
        on (s.company_id, s.id) = (p.company_id, p.profile_stock_batch_id)
        where (p.company_id, p.id) = (c, match_ids[1]) and
          (p.number_of_pieces, p.net_length_m, p.net_weight_kg) = (s.quantity_pieces, s.length_m, s.total_weight_kg);
      if match_ids[1] is not null and b.id is null then
        raise exception 'Use the packed bundle label for a partial stock batch' using errcode = '23514';
      end if;
    end if;
  elsif code !~* '^EO[0-9]*:' then
    select * into b from public.packing_list_items where company_id = c and upper(bundle_number) = upper(code);
  end if;
  if b.id is null or b.dispatch_id <> p_dispatch then
    raise exception 'This bundle is outside the approved manifest for this dispatch and order' using errcode = '23514';
  end if;
  if exists (select 1 from private.fs_dispatch_load_scans where (company_id, dispatch_id, packing_id) = (c, p_dispatch, b.id)
    and removed_at is null) then
    raise exception 'This bundle is already loaded' using errcode = '23505';
  end if;
  if qr.id is not null and exists (select 1 from private.fs_dispatch_load_scans where (company_id, qr_code_id) = (c, qr.id)
    and removed_at is null) then
    raise exception 'This QR already identifies a loaded bundle' using errcode = '23505';
  end if;
  perform private.fs_assert_quality_source(c, case when b.source_kind = 'production' then coalesce(b.production_job_id, b.source_line_id) end,
    b.profile_stock_batch_id);
  perform private.fs_assert_dispatch_bundle_finishing(b);
  insert into private.fs_dispatch_load_scans(company_id, dispatch_id, packing_id, label_code, qr_code_id, loaded_by)
    values (c, p_dispatch, b.id, code, qr.id, auth.uid()) returning scan_id into result;
  insert into public.scan_events(company_id, qr_code_id, entity_type, entity_id, scanned_by, action_type, metadata_json)
    values (c, qr.id, 'dispatch_package', b.id, auth.uid(), 'loaded_for_dispatch',
      jsonb_build_object('dispatch_id', p_dispatch, 'load_scan_id', result));
  return result;
end;
$$;

create function public.remove_dispatch_bundle_scan(p_dispatch uuid, p_scan uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.fs_dispatch_loader();
begin
  if p_reason is null or length(btrim(p_reason)) not between 5 and 300 then
    raise exception 'Give the reason the bundle was unloaded' using errcode = '22023';
  end if;
  perform 1 from public.dispatches where (company_id, id) = (c, p_dispatch) and delivery_status = 'pending' for update;
  if not found then raise exception 'Choose a pending dispatch in this company' using errcode = '23514'; end if;
  update private.fs_dispatch_load_scans set removed_by = auth.uid(), removed_at = clock_timestamp(), remove_reason = btrim(p_reason)
    where (company_id, dispatch_id, scan_id) = (c, p_dispatch, p_scan) and removed_at is null;
  if not found then raise exception 'This bundle is no longer loaded on the dispatch' using errcode = '23514'; end if;
  return p_scan;
end;
$$;

create function private.fs_dispatch_load_weight(p_company uuid, p_dispatch uuid) returns jsonb
language sql stable set search_path = pg_catalog as $$
  with manifest as (
    select count(*) expected, count(s.scan_id) loaded,
      sum(b.gross_weight_kg) filter (where s.scan_id is not null) gross_kg
    from public.packing_list_items b
    left join private.fs_dispatch_load_scans s on (s.company_id, s.dispatch_id, s.packing_id) = (b.company_id, b.dispatch_id, b.id)
      and s.removed_at is null
    where (b.company_id, b.dispatch_id) = (p_company, p_dispatch)
  ), policy as (
    select * from private.fs_metal_tolerance_revisions where company_id = p_company and stage = 'dispatch' order by revision desc limit 1
  ), evidence as (
    select m.*, w.net_kg, w.id weighing_id, w.status weighing_status, w.finalized_at, p.revision,
      nullif(private.specialist_reg(d.vehicle_number), '') is not null
        and private.specialist_reg(d.vehicle_number) is distinct from w.vehicle_registration as vehicle_mismatch,
      case when p.revision is not null then greatest(p.fixed_kg, round(m.gross_kg * p.percent / 100, 3)) end tolerance_kg,
      a.id manual_approval_id, exists (select 1 from public.weighing_readings r
        where (r.company_id, r.session_id) = (w.company_id, w.id) and r.id in (w.gross_reading_id, w.tare_reading_id) and r.source = 'manual') manual
    from manifest m left join policy p on true
    join public.dispatches d on (d.company_id, d.id) = (p_company, p_dispatch)
    left join public.weighing_sessions w on (w.company_id, w.dispatch_id) = (p_company, p_dispatch)
      and w.movement_kind = 'dispatch' and w.status in ('open', 'paired', 'finalized')
    left join public.weighing_manual_approvals a on (a.company_id, a.session_id, a.source_hash) =
      (w.company_id, w.id, private.fs_weighing_evidence_hash(w))
  )
  select jsonb_build_object('expected', expected, 'loaded', loaded, 'missing', expected - loaded, 'packed_gross_kg', gross_kg,
    'weighbridge_net_kg', net_kg, 'difference_kg', case when loaded = expected then round(gross_kg - net_kg, 3) end,
    'tolerance_kg', tolerance_kg, 'policy_revision', revision, 'weighing_id', weighing_id, 'manual_approval_id', manual_approval_id,
    'state', case when expected = 0 or loaded <> expected then 'incomplete'
      when manual and manual_approval_id is null then 'manual_approval_pending'
      when weighing_status is distinct from 'finalized' or net_kg is null or finalized_at is null then 'weighing_pending'
      when vehicle_mismatch then 'weighing_vehicle_mismatch'
      when revision is null then 'tolerance_pending'
      when abs(round(gross_kg - net_kg, 3)) > tolerance_kg then 'outside_tolerance'
      else 'within_tolerance' end)
  from evidence;
$$;

create function public.get_dispatch_loading_gate(p_dispatch uuid, p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.fs_dispatch_loader();
  d public.dispatches;
  m private.fs_dispatch_manifest_approvals;
begin
  if p_page is null or p_page not between 1 and 100000 then
    raise exception 'Invalid manifest page' using errcode = '22023';
  end if;
  select * into d from public.dispatches where (company_id, id) = (c, p_dispatch);
  if not found then raise exception 'Dispatch is unavailable' using errcode = 'P0002'; end if;
  select * into m from private.fs_dispatch_manifest_approvals where (company_id, dispatch_id) = (c, p_dispatch);
  return jsonb_build_object('status', d.delivery_status, 'approved_at', m.approved_at,
    'weight', coalesce((select r.evidence from private.fs_dispatch_gate_releases r where (r.company_id, r.dispatch_id) = (c, p_dispatch)),
      private.fs_dispatch_load_weight(c, p_dispatch)),
    'rows', case when m.approved_at is not null then
      (select coalesce(jsonb_agg(to_jsonb(r) order by r.bundle_number, r.id), '[]'::jsonb) from (
        select b.id, b.bundle_number, b.gross_weight_kg, s.scan_id, s.loaded_at, u.full_name loaded_by
        from public.packing_list_items b left join private.fs_dispatch_load_scans s
          on (s.company_id, s.dispatch_id, s.packing_id) = (b.company_id, b.dispatch_id, b.id) and s.removed_at is null
        left join public.app_users u on (u.company_id, u.id) = (s.company_id, s.loaded_by)
        where (b.company_id, b.dispatch_id) = (c, p_dispatch)
        order by b.bundle_number, b.id limit 10 offset (p_page - 1) * 10
      ) r) else '[]'::jsonb end);
end;
$$;

create function private.fs_require_dispatch_gate_release() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare weight jsonb;
begin
  if not exists (select 1 from private.fs_dispatch_manifest_approvals where (company_id, dispatch_id) = (new.company_id, new.id)) then
    raise exception 'Approve this dispatch manifest before loading' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended(new.company_id || ':metal-tolerance', 0));
  perform 1 from public.weighing_sessions where (company_id, dispatch_id) = (new.company_id, new.id)
    and movement_kind = 'dispatch' and status in ('open', 'paired', 'finalized') for share nowait;
  weight := private.fs_dispatch_load_weight(new.company_id, new.id);
  case weight->>'state'
    when 'incomplete' then raise exception 'Scan every bundle on the approved manifest before dispatch' using errcode = '23514';
    when 'manual_approval_pending' then raise exception 'Obtain independent approval for the manual weighing' using errcode = '23514';
    when 'weighing_pending' then raise exception 'Finalize the linked dispatch weighing before dispatch' using errcode = '23514';
    when 'weighing_vehicle_mismatch' then raise exception 'The finalized weighing belongs to a different vehicle' using errcode = '23514';
    when 'tolerance_pending' then raise exception 'Record the company-approved dispatch weight tolerance' using errcode = '23514';
    when 'outside_tolerance' then raise exception 'The scanned load and weighbridge net differ beyond the approved tolerance' using errcode = '23514';
    else null;
  end case;
  insert into private.fs_dispatch_gate_releases(company_id, dispatch_id, weighing_session_id, policy_revision, evidence, released_by)
    values (new.company_id, new.id, (weight->>'weighing_id')::uuid, (weight->>'policy_revision')::integer, weight, auth.uid());
  return new;
end;
$$;
create trigger aa_fs_require_dispatch_gate_release before update of delivery_status on public.dispatches
  for each row when (old.delivery_status = 'pending' and new.delivery_status = 'dispatched')
  execute function private.fs_require_dispatch_gate_release();

alter function private.fs_connection_issues(uuid) rename to fs_connection_issues_before_loading_gate;
create function private.fs_connection_issues(p_company uuid) returns table(issue text, entity_type text, entity_id uuid)
language sql stable set search_path = pg_catalog as $$
  select * from private.fs_connection_issues_before_loading_gate(p_company)
  union all
  select 'dispatch_gate_' || (g.weight->>'state'), 'dispatch', d.id
  from private.fs_dispatch_manifest_approvals m join public.dispatches d on (d.company_id, d.id) = (m.company_id, m.dispatch_id)
  cross join lateral (select private.fs_dispatch_load_weight(d.company_id, d.id) weight) g
  where m.company_id = p_company and d.delivery_status = 'pending'
    and (g.weight->>'state' in ('outside_tolerance', 'tolerance_pending', 'manual_approval_pending', 'weighing_vehicle_mismatch')
      or (g.weight->>'state' = 'weighing_pending' and g.weight->>'weighing_id' is not null));
$$;

revoke all on function private.fs_dispatch_loader(), private.fs_approve_dispatch_manifest(uuid, uuid),
  private.fs_freeze_approved_manifest(), private.fs_assert_dispatch_bundle_finishing(public.packing_list_items),
  private.fs_dispatch_load_weight(uuid, uuid), private.fs_require_dispatch_gate_release(), private.fs_connection_issues(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.approve_existing_dispatch_manifest(uuid), public.scan_dispatch_bundle(uuid, text),
  public.remove_dispatch_bundle_scan(uuid, uuid, text), public.get_dispatch_loading_gate(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.approve_existing_dispatch_manifest(uuid), public.scan_dispatch_bundle(uuid, text),
  public.remove_dispatch_bundle_scan(uuid, uuid, text), public.get_dispatch_loading_gate(uuid, integer) to authenticated;

commit;
