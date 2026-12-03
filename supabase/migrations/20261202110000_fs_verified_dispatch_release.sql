begin;

alter table public.loading_sessions add column require_release_evidence boolean not null default false;

create function public.fs_complete_loading(p_session_id uuid, p_dispatch jsonb, p_items jsonb)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor record;
  load public.loading_sessions;
  dispatch uuid;
  scanned jsonb;
begin
  select * into actor from private.ap_ctx(private.ap4_dispatch_roles());
  select * into load from public.loading_sessions
    where (company_id, id) = (actor.company_id, p_session_id) for update;
  if not found then raise exception 'AP: Loading session not found.'; end if;
  if load.status = 'completed' then return load.dispatch_id; end if;
  scanned := public.ap_dispatch('bundles_for_dispatch', jsonb_build_object('id', load.id));
  dispatch := (scanned ->> 'already_dispatched')::uuid;
  if dispatch is null then
    if load.vehicle_number is null then
      raise exception 'AP: Record the number plate before completing the load.';
    end if;
    if (p_dispatch ->> 'order_id')::uuid is distinct from load.order_id
      or private.ap4_norm_vehicle(p_dispatch ->> 'vehicle_number') is distinct from private.ap4_norm_vehicle(load.vehicle_number)
      or nullif(p_dispatch ->> 'lr_number', '') is distinct from load.lr_number then
      raise exception 'AP: The vehicle or dispatch details changed. Reload and review the bundle list.';
    end if;
    if jsonb_typeof(p_items) is distinct from 'array'
      or jsonb_array_length(p_items) <> jsonb_array_length(scanned -> 'bundles')
      or exists (
        select bundle_number, source_line_id, number_of_pieces, net_length_m, gross_weight_kg, tare_weight_kg
        from jsonb_to_recordset(scanned -> 'bundles') as b(
          bundle_number text, source_line_id uuid, number_of_pieces integer,
          net_length_m numeric, gross_weight_kg numeric, tare_weight_kg numeric
        )
        except all
        select bundle_number, source_line_id, number_of_pieces, net_length_m, gross_weight_kg, tare_weight_kg
        from jsonb_to_recordset(p_items) as b(
          bundle_number text, source_line_id uuid, number_of_pieces integer,
          net_length_m numeric, gross_weight_kg numeric, tare_weight_kg numeric
        )
      ) then
      raise exception 'AP: The bundle list changed. Reload and review the scanned weights and pieces.';
    end if;
    dispatch := private.save_ready_dispatch_atomic(null, p_dispatch || jsonb_build_object(
      'vehicle_number', load.vehicle_number, 'transporter_name', load.transporter_name,
      'driver_name', load.driver_name, 'driver_phone', load.driver_phone, 'lr_number', load.lr_number,
      'eway_bill_number', null, 'packing_list_url', null, 'proof_of_delivery_url', null
    ), p_items);
    update public.loading_sessions set require_release_evidence = true where id = load.id;
  end if;
  perform public.ap_dispatch('complete', jsonb_build_object('id', load.id, 'dispatch_id', dispatch));
  return dispatch;
end;
$$;
revoke all on function public.fs_complete_loading(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.fs_complete_loading(uuid, jsonb, jsonb) to authenticated;

create table public.dispatch_weighing_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  session_id uuid not null,
  evidence_version text not null,
  approved_by uuid not null references public.app_users(id),
  approved_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(btrim(reason)) between 10 and 500),
  foreign key (company_id, session_id) references public.weighing_sessions(company_id, id),
  unique (company_id, session_id, evidence_version)
);
alter table public.dispatch_weighing_approvals enable row level security;
revoke all on public.dispatch_weighing_approvals from public, anon, authenticated;

create function private.fs_weighing_version(w public.weighing_sessions)
returns text language sql immutable set search_path = pg_catalog as $$
  select md5(jsonb_build_array(w.id, w.vehicle_registration, w.calibration_valid_until,
    w.gross_reading_id, w.tare_reading_id, w.net_kg, w.expected_kg, w.difference_kg, w.tolerance_kg)::text)
$$;

create function private.fs_weighing_has_manual(w public.weighing_sessions)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists (select 1 from public.weighing_readings r
    where (r.company_id, r.session_id) = (w.company_id, w.id)
      and r.id in (w.gross_reading_id, w.tare_reading_id) and r.source = 'manual')
$$;

create function private.fs_weighing_approval(w public.weighing_sessions)
returns uuid language sql stable set search_path = pg_catalog as $$
  select coalesce(
    (select a.id from public.dispatch_weighing_approvals a
      where (a.company_id, a.session_id, a.evidence_version) = (w.company_id, w.id, private.fs_weighing_version(w))),
    (select a.id from public.weighing_manual_approvals a
      where (a.company_id, a.session_id, a.source_hash) = (w.company_id, w.id, private.fs_weighing_evidence_hash(w)))
  )
$$;

create function public.fs_approve_document_weighing(p_session_id uuid, p_version text, p_reason text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor record;
  weighing public.weighing_sessions;
  approval uuid;
begin
  select * into actor from private.ap_ctx(array['owner', 'admin', 'factory_manager', 'dispatch_manager', 'inventory_manager']);
  select * into weighing from public.weighing_sessions
    where (company_id, id) = (actor.company_id, p_session_id) for update;
  if not found or weighing.status not in ('paired', 'finalized') or not private.fs_weighing_has_manual(weighing) then
    raise exception 'AP: Pair the gross and tare readings before approving manual weighing.';
  end if;
  if private.fs_weighing_version(weighing) is distinct from p_version then
    raise exception 'AP: The readings changed. Review the current weighing.';
  end if;
  if weighing.calibration_valid_until < private.business_today() then
    raise exception 'AP: Weighbridge calibration has expired.';
  end if;
  if weighing.opened_by = actor.actor_id or exists (
    select 1 from public.weighing_readings r where (r.company_id, r.session_id) = (weighing.company_id, weighing.id)
      and r.id in (weighing.gross_reading_id, weighing.tare_reading_id) and r.recorded_by = actor.actor_id
  ) then
    raise exception 'AP: Another manager must approve this weighing.' using errcode = '42501';
  end if;
  if weighing.status='paired' then
    perform public.approve_manual_weighing(weighing.id,private.fs_weighing_evidence_hash(weighing),p_reason);
  end if;
  approval := private.fs_weighing_approval(weighing);
  if approval is not null then return approval; end if;
  insert into public.dispatch_weighing_approvals(company_id, session_id, evidence_version, approved_by, reason)
    values (weighing.company_id, weighing.id, p_version, actor.actor_id,
      private.ap_text(p_reason, 'Manual weighing evidence', 10, 500))
    returning id into approval;
  return approval;
end;
$$;
revoke all on function public.fs_approve_document_weighing(uuid, text, text) from public, anon;
grant execute on function public.fs_approve_document_weighing(uuid, text, text) to authenticated;

create function private.fs_document_weighing_summary(w public.weighing_sessions)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select case when w.id is null then jsonb_build_object('state', 'missing') else jsonb_build_object(
    'state', w.status, 'session_id', w.id, 'session_number', w.session_number, 'vehicle', w.vehicle_registration,
    'net_kg', w.net_kg, 'expected_kg', w.expected_kg, 'difference_kg', w.difference_kg, 'tolerance_kg', w.tolerance_kg,
    'manual', private.fs_weighing_has_manual(w), 'approved', private.fs_weighing_approval(w) is not null,
    'version', private.fs_weighing_version(w)
  ) end
$$;

create function public.fs_document_weighing(p_kind text, p_document_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  actor record;
  weighing public.weighing_sessions;
begin
  select * into actor from private.ap_ctx(array['owner', 'admin', 'factory_manager', 'inventory_manager', 'dispatch_manager', 'dispatch', 'accounts']);
  if p_kind = 'dispatch' and exists (select 1 from public.dispatches where (company_id,id) = (actor.company_id,p_document_id)) then
    select * into weighing from public.weighing_sessions
      where (company_id, dispatch_id) = (actor.company_id, p_document_id) and status in ('open', 'paired', 'finalized');
  elsif p_kind = 'purchase_receipt' and exists (select 1 from public.purchase_receipts where (company_id,id) = (actor.company_id,p_document_id)) then
    select * into weighing from public.weighing_sessions
      where (company_id, purchase_receipt_id) = (actor.company_id, p_document_id) and status in ('open', 'paired', 'finalized');
  else
    raise exception 'AP: Source document not found.';
  end if;
  return private.fs_document_weighing_summary(weighing);
end;
$$;
revoke all on function public.fs_document_weighing(text, uuid) from public, anon;
grant execute on function public.fs_document_weighing(text, uuid) to authenticated;
revoke all on function private.fs_weighing_version(public.weighing_sessions),
  private.fs_weighing_has_manual(public.weighing_sessions),
  private.fs_weighing_approval(public.weighing_sessions),
  private.fs_document_weighing_summary(public.weighing_sessions) from public, anon, authenticated;

alter table public.dispatch_gate_exits
  add column weighing_session_id uuid,
  add column document_kind text check (document_kind in ('invoice', 'challan')),
  add column document_reference text,
  add foreign key (company_id, weighing_session_id) references public.weighing_sessions(company_id, id),
  add check ((document_kind is null) = (document_reference is null));
create index dispatch_gate_exits_weighing_idx on public.dispatch_gate_exits(company_id, weighing_session_id)
  where weighing_session_id is not null;

create function private.fs_guard_scanned_gate_transition()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if old.delivery_status is distinct from new.delivery_status
      and new.delivery_status in ('in_transit', 'delivered')
      and exists (select 1 from public.loading_sessions l
        where (l.company_id, l.dispatch_id) = (new.company_id, new.id) and l.require_release_evidence)
      and not exists (select 1 from public.dispatch_gate_exits g
        where (g.company_id, g.dispatch_id) = (new.company_id, new.id) and g.weighing_session_id is not null) then
    raise exception 'AP: Record verified vehicle release at the gate first.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_scanned_gate_transition() from public, anon, authenticated;
create trigger zz_fs_guard_scanned_gate_transition before update of delivery_status on public.dispatches
  for each row execute function private.fs_guard_scanned_gate_transition();

create or replace function private.ap4_gate_row(p_company uuid, d public.dispatches)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  with v as (select private.ap4_consignment_value(p_company, d.id) val, private.ap4_settings(p_company) s)
  select jsonb_build_object('dispatch_id', d.id, 'dispatch_number', d.dispatch_number, 'order_number', o.order_number,
    'customer', private.ap3_customer_name(o.customer_id), 'vehicle_number', d.vehicle_number, 'transporter_name', d.transporter_name,
    'lr_number', d.lr_number, 'eway_bill_number', d.eway_bill_number, 'bundles', d.number_of_bundles, 'net_kg', d.total_weight_kg,
    'loaded_at', d.actual_dispatched_at, 'value', v.val, 'eway_required', v.val is null or v.val > (v.s).eway_threshold,
    'eway_policy', (v.s).eway_gate_policy, 'eway_threshold', (v.s).eway_threshold,
    'verified_release', exists (select 1 from public.loading_sessions l
      where (l.company_id, l.dispatch_id) = (p_company, d.id) and l.require_release_evidence),
    'weighing', private.fs_document_weighing_summary(w))
  from public.orders o cross join v left join public.weighing_sessions w
    on (w.company_id, w.dispatch_id) = (p_company, d.id) and w.status in ('open', 'paired', 'finalized')
  where (o.company_id, o.id) = (p_company, d.order_id)
$$;

create or replace function private.ap4_gate_out(c record, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  d public.dispatches;
  w public.weighing_sessions;
  settings public.dispatch_autopilot_settings;
  plate text;
  recorded_plate text;
  vehicle_check text;
  override_reason text;
  eway_state text;
  eway_reason text;
  consignment_value numeric;
  gate_id uuid;
  document_kind text;
  document_reference text;
  packed_gross numeric;
begin
  perform private.ap_keys(p_payload, array['dispatch_id', 'vehicle_number', 'override_reason', 'eway_reason', 'document_reference']);
  select * into d from public.dispatches
    where (company_id, id) = (c.company_id, private.ap_uuid(p_payload, 'dispatch_id')) for update;
  if not found then raise exception 'AP: Dispatch not found.'; end if;
  if exists (select 1 from public.dispatch_gate_exits g where (g.company_id, g.dispatch_id) = (c.company_id, d.id)) then
    return jsonb_build_object('state', 'already_out', 'message', 'Dispatch ' || d.dispatch_number || ' has already left the gate.');
  end if;
  if d.actual_dispatched_at is null or d.delivery_status <> 'dispatched' then
    raise exception 'AP: Dispatch % is not loaded and waiting at the gate.', d.dispatch_number;
  end if;
  plate := private.ap4_norm_vehicle(p_payload ->> 'vehicle_number');
  if plate is null or length(plate) not between 4 and 12 then raise exception 'AP: Enter the vehicle number on the number plate.'; end if;
  recorded_plate := private.ap4_norm_vehicle(d.vehicle_number);
  override_reason := private.ap_text(p_payload ->> 'override_reason', 'Override reason', 10, 300, false);
  if recorded_plate is null then vehicle_check := 'filled'; override_reason := null;
  elsif recorded_plate = plate then vehicle_check := 'matched'; override_reason := null;
  elsif override_reason is not null and c.role = any(private.ap4_supervisor_roles()) then vehicle_check := 'override';
  elsif override_reason is not null then raise exception 'AP: Only a dispatch supervisor can let a different vehicle leave.';
  else raise exception 'AP: Vehicle % does not match the dispatch vehicle %. Stop the vehicle; a dispatch supervisor can record an exception with a reason.', plate, recorded_plate;
  end if;

  if exists (select 1 from public.loading_sessions l where (l.company_id, l.dispatch_id) = (c.company_id, d.id) and l.require_release_evidence) then
    select * into w from public.weighing_sessions where (company_id, dispatch_id, status) = (c.company_id, d.id, 'finalized') for share;
    if not found then raise exception 'AP: Finalize the truck weighing before gate release.'; end if;
    if w.vehicle_registration <> plate then raise exception 'AP: The finalized weighing belongs to another vehicle. Reweigh this truck.'; end if;
    if w.calibration_valid_until < private.business_today() then raise exception 'AP: Weighbridge calibration has expired.'; end if;
    packed_gross := (private.weighing_expected(c.company_id, 'dispatch', d.id, null) ->> 'expected_kg')::numeric;
    if packed_gross is null or w.expected_kg is distinct from packed_gross or abs(w.net_kg - packed_gross) > w.tolerance_kg then
      raise exception 'AP: The truck weighing must match the current packed gross weight within tolerance.';
    end if;
    if private.fs_weighing_has_manual(w) and private.fs_weighing_approval(w) is null then
      raise exception 'AP: Another manager must approve the manual weighbridge readings.';
    end if;
    document_reference := private.ap_text(p_payload ->> 'document_reference', 'Shipment document number', 1, 100);
    select 'invoice' into document_kind from public.invoices i
      where (i.company_id, i.dispatch_id) = (c.company_id, d.id) and upper(i.invoice_number) = upper(document_reference)
        and i.deleted_at is null and i.issued_at is not null and i.status in ('generated', 'sent', 'partially_paid', 'paid', 'overdue') for share;
    if document_kind is null and upper(document_reference) = upper(d.dispatch_number) then
      document_kind := 'challan';
    end if;
    if document_kind is null then raise exception 'AP: Scan the issued invoice or delivery challan number for this dispatch.'; end if;
  end if;

  settings := private.ap4_settings(c.company_id);
  consignment_value := private.ap4_consignment_value(c.company_id, d.id);
  eway_reason := private.ap_text(p_payload ->> 'eway_reason', 'E-way bill reason', 10, 300, false);
  if nullif(btrim(d.eway_bill_number), '') is not null then eway_state := 'present'; eway_reason := null;
  elsif consignment_value is not null and consignment_value <= settings.eway_threshold then eway_state := 'not_required'; eway_reason := null;
  elsif settings.eway_gate_policy = 'block' then
    raise exception 'AP: Dispatch % needs an e-way bill (value % above %). Record the e-way bill number before the vehicle leaves.',
      d.dispatch_number, coalesce(consignment_value::text, 'not priced'), settings.eway_threshold;
  elsif eway_reason is null then
    raise exception 'AP: Dispatch % has no e-way bill number (value % above %). Give a reason to let it leave without one.',
      d.dispatch_number, coalesce(consignment_value::text, 'not priced'), settings.eway_threshold;
  else eway_state := 'missing_acknowledged';
  end if;
  insert into public.dispatch_gate_exits(company_id, dispatch_id, vehicle_number, vehicle_check, override_reason,
    eway_state, eway_reason, consignment_value, recorded_by, weighing_session_id, document_kind, document_reference)
  values (c.company_id, d.id, plate, vehicle_check, override_reason, eway_state, eway_reason, consignment_value, c.actor_id,
    w.id, document_kind, document_reference) returning id into gate_id;
  update public.dispatches set vehicle_number = case when vehicle_check = 'filled' then plate else vehicle_number end,
    delivery_status = 'in_transit', updated_at = now() where id = d.id;
  return jsonb_build_object('state', 'out', 'exit_id', gate_id, 'vehicle_check', vehicle_check, 'eway_state', eway_state,
    'message', 'Vehicle ' || plate || ' left with dispatch ' || d.dispatch_number || '.' ||
    case when eway_state = 'missing_acknowledged' then ' E-way bill missing: reason recorded.' else '' end);
end;
$$;

commit;
