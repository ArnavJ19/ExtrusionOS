begin;

create or replace function public.fs_complete_loading(p_session_id uuid, p_dispatch jsonb, p_items jsonb)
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

  -- A pending dispatch must survive for finance review; completing the session would roll it back.
  if exists (select 1 from public.dispatches d
    where (d.company_id, d.id) = (actor.company_id, dispatch) and d.delivery_status = 'pending') then
    return dispatch;
  end if;
  perform public.ap_dispatch('complete', jsonb_build_object('id', load.id, 'dispatch_id', dispatch));
  return dispatch;
end;
$$;

revoke all on function public.fs_complete_loading(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.fs_complete_loading(uuid, jsonb, jsonb) to authenticated;

commit;
