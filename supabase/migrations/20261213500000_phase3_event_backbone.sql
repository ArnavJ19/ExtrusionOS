-- Phase 3 (§12) durable event backbone: correlation, causation, versioning and missing-event reconciliation.
--
-- Already in place and kept: transactional outbox (private.fs_emit writes public.domain_events and one delivery per
-- subscriber in the business transaction), duplicate-event prevention (unique company + dedupe_key), one delivery per
-- event and subscriber (unique event_id + subscriber), delivery history, retry with exponential backoff, dead letter
-- after five attempts (state 'failed'), manual retry with audit (public.fs_comms 'delivery_retry'), failure and
-- emit-error visibility on /comms, scheduled-job health (system_job_runs, failing-streak alert).
--
-- Added here:
--   * event_version, correlation_id, causation_id on domain_events. Every event of one business transaction shares a
--     correlation id; an event emitted while a subscriber handles another records that event as its cause.
--     Historical rows keep null correlation/causation: they were not recorded and are not invented.
--   * Missing-event reconciliation: a source change whose emit failed is recorded in domain_event_emit_errors (the
--     business change still commits; a notification failure never blocks it). The scheduled scan now re-emits those
--     events once the source still qualifies, using the same dedupe keys, and marks the error reconciled. Only recorded
--     failures are reconciled, so records that predate the event bridge never produce late customer messages.
-- Critical effects (stock, quality holds, financial posting, authorisation) stay in their own transactions and are not
-- routed through this outbox; a failed delivery cannot release a hold or post money.
begin;
set local lock_timeout = '5s';

alter table public.domain_events
  add column if not exists event_version smallint not null default 1 check (event_version >= 1),
  add column if not exists correlation_id uuid,
  add column if not exists causation_id uuid references public.domain_events(id);
create index if not exists domain_events_correlation_idx on public.domain_events(company_id, correlation_id) where correlation_id is not null;
create index if not exists domain_events_causation_idx on public.domain_events(causation_id) where causation_id is not null;

alter table public.domain_event_emit_errors
  add column if not exists reconciled_at timestamptz,
  add column if not exists reconciled_event_id uuid references public.domain_events(id),
  add column if not exists reconcile_attempts integer not null default 0 check (reconcile_attempts >= 0);
create index if not exists domain_event_emit_errors_open_idx on public.domain_event_emit_errors(company_id, source_table, source_id)
  where reconciled_at is null;

create or replace function private.fs_emit(p_company uuid, p_type text, p_entity_type text, p_entity_id uuid, p_label text,
  p_summary text, p_payload jsonb, p_dedupe text)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare v_id uuid := gen_random_uuid(); v_subscribers text[]; v_correlation uuid; v_cause uuid;
begin
  if p_company is null then return null; end if;
  select subscribers into v_subscribers from private.fs_event_catalog() where event_type = p_type;
  if v_subscribers is null then raise exception 'Unknown event type %', p_type; end if;
  v_correlation := nullif(current_setting('extrusionos.correlation_id', true), '')::uuid;
  v_cause := nullif(current_setting('extrusionos.causation_event_id', true), '')::uuid;
  insert into public.domain_events(id, company_id, event_type, entity_type, entity_id, entity_label, summary, payload, dedupe_key, actor_id,
      event_version, correlation_id, causation_id)
    values (v_id, p_company, p_type, p_entity_type, p_entity_id, left(coalesce(nullif(btrim(p_label), ''), p_entity_type), 120), left(p_summary, 300),
      coalesce(p_payload, '{}'::jsonb), left(p_dedupe, 200), auth.uid(), 1, coalesce(v_correlation, v_id), v_cause)
    on conflict (company_id, dedupe_key) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  -- Later events of the same transaction join this correlation.
  if v_correlation is null then perform set_config('extrusionos.correlation_id', v_id::text, true); end if;
  insert into public.domain_event_deliveries(company_id, event_id, subscriber) select p_company, v_id, s from unnest(v_subscribers) s;
  return v_id;
end;
$$;
revoke all on function private.fs_emit(uuid, text, text, uuid, text, text, jsonb, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.fs_events_dispatch(p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare d record; e public.domain_events%rowtype; v_result jsonb; v_enabled boolean; v_done integer := 0; v_skipped integer := 0; v_failed integer := 0; v_retry integer := 0;
begin
  for d in select x.id from public.domain_event_deliveries x where x.state = 'pending' and x.next_attempt_at <= now() order by x.next_attempt_at, x.created_at limit p_limit for update skip locked loop
    select ev.* into e from public.domain_events ev join public.domain_event_deliveries x on x.event_id = ev.id where x.id = d.id;
    -- Events a subscriber emits carry this event as their cause and share its correlation.
    perform set_config('extrusionos.causation_event_id', e.id::text, true);
    perform set_config('extrusionos.correlation_id', coalesce(e.correlation_id, e.id)::text, true);
    begin
      select s.is_enabled into v_enabled from public.domain_event_subscribers s join public.domain_event_deliveries x on x.subscriber = s.subscriber and x.company_id = s.company_id where x.id = d.id;
      if not coalesce(v_enabled, true) then
        v_result := jsonb_build_object('state', 'skipped', 'reason', 'Subscriber switched off');
      else
        v_result := case (select subscriber from public.domain_event_deliveries where id = d.id)
          when 'tasks' then private.fs_sub_tasks(e)
          when 'notifications' then private.fs_sub_notifications(e)
          when 'whatsapp' then private.fs_sub_whatsapp(e)
          when 'schedule' then private.fs_sub_schedule(e)
          when 'analytics' then private.fs_sub_analytics(e) end;
      end if;
      update public.domain_event_deliveries set state = case when v_result ->> 'state' = 'done' then 'done' else 'skipped' end, attempts = attempts + 1,
        result = v_result, delivered_at = clock_timestamp(), last_error = null where id = d.id;
      if v_result ->> 'state' = 'done' then v_done := v_done + 1; else v_skipped := v_skipped + 1; end if;
    exception when others then
      update public.domain_event_deliveries set attempts = attempts + 1, last_error = left(sqlerrm, 500),
        state = case when attempts + 1 >= 5 then 'failed' else 'pending' end,
        next_attempt_at = now() + make_interval(mins => power(2, least(attempts, 6))::integer) where id = d.id;
      if (select state from public.domain_event_deliveries where id = d.id) = 'failed' then v_failed := v_failed + 1; else v_retry := v_retry + 1; end if;
    end;
  end loop;
  perform set_config('extrusionos.causation_event_id', '', true);
  perform set_config('extrusionos.correlation_id', '', true);
  return jsonb_build_object('done', v_done, 'skipped', v_skipped, 'failed', v_failed, 'retrying', v_retry);
end;
$function$;
revoke all on function private.fs_events_dispatch(integer) from public, anon, authenticated;

create function private.fs_events_reconcile(p_company uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
declare x record; v_event uuid; v_count integer := 0; v_order text; v_customer uuid; v_label text;
begin
  for x in select distinct on (e.source_table, e.source_id) e.id, e.source_table, e.source_id
      from public.domain_event_emit_errors e
      where e.company_id = p_company and e.reconciled_at is null and e.reconcile_attempts < 5 and e.source_id is not null
        and e.source_table in ('orders', 'invoices', 'payments', 'dispatches')
      order by e.source_table, e.source_id, e.occurred_at limit 100 loop
    v_event := null;
    begin
      perform set_config('extrusionos.correlation_id', '', true);
      if x.source_table = 'orders' then
        select private.fs_emit(o.company_id, 'order.confirmed', 'order', o.id, 'Order ' || o.order_number,
          format('Order %s confirmed: %s kg, expected dispatch %s', o.order_number, private.fs_num(coalesce(o.manufacturing_weight_kg, o.requested_weight_kg), 0),
            coalesce(to_char(o.expected_dispatch_date, 'DD Mon YYYY'), 'to be confirmed')),
          jsonb_build_object('customer_id', o.customer_id, 'kg', coalesce(o.manufacturing_weight_kg, o.requested_weight_kg),
            'expected_dispatch_date', o.expected_dispatch_date, 'link', '/orders/' || o.id, 'reconciled', true),
          'order.confirmed:' || o.id) into v_event
        from public.orders o where o.company_id = p_company and o.id = x.source_id and o.current_stage <> 'cancelled' and o.deleted_at is null;
      elsif x.source_table = 'invoices' then
        select private.fs_emit(i.company_id, 'invoice.issued', 'invoice', i.id, 'Invoice ' || i.invoice_number,
          format('Invoice %s issued: INR %s, due %s', i.invoice_number, private.fs_num(i.grand_total), coalesce(to_char(i.due_date, 'DD Mon YYYY'), '-')),
          jsonb_build_object('customer_id', i.customer_id, 'grand_total', i.grand_total, 'due_date', i.due_date, 'link', '/invoices/' || i.id, 'reconciled', true),
          'invoice.issued:' || i.id) into v_event
        from public.invoices i where i.company_id = p_company and i.id = x.source_id and i.issued_at is not null;
      elsif x.source_table = 'payments' then
        select inv.invoice_number, inv.customer_id into v_label, v_customer
        from public.payments p left join public.invoices inv on inv.id = p.invoice_id and inv.company_id = p.company_id
        where p.company_id = p_company and p.id = x.source_id;
        select private.fs_emit(p.company_id, 'payment.received', 'payment', p.id, 'Payment ' || coalesce(p.reference_number, private.fs_num(p.amount)),
          format('INR %s received%s', private.fs_num(p.amount), coalesce(' against invoice ' || v_label, '')),
          jsonb_build_object('invoice_id', p.invoice_id, 'invoice_number', v_label, 'customer_id', v_customer, 'amount', p.amount,
            'link', '/payments/' || p.id, 'reconciled', true),
          'payment.received:' || p.id) into v_event
        from public.payments p where p.company_id = p_company and p.id = x.source_id and p.payment_status = 'PAID'
          and coalesce(p.payment_type, '') not in ('REFUND', 'ADJUSTMENT') and coalesce(p.payment_method, '') <> 'credit_note';
      elsif x.source_table = 'dispatches' then
        select o.order_number, o.customer_id into v_order, v_customer
        from public.dispatches d left join public.orders o on o.id = d.order_id and o.company_id = d.company_id
        where d.company_id = p_company and d.id = x.source_id;
        select private.fs_emit(d.company_id, 'dispatch.gated_out', 'dispatch', d.id, 'Dispatch ' || coalesce(d.dispatch_number, left(d.id::text, 8)),
          format('Dispatch %s for order %s gated out on %s, %s kg', coalesce(d.dispatch_number, '-'), coalesce(v_order, '-'),
            coalesce(d.vehicle_number, 'vehicle not recorded'), private.fs_num(d.total_weight_kg, 0)),
          jsonb_build_object('order_id', d.order_id, 'order_number', v_order, 'customer_id', v_customer, 'vehicle', d.vehicle_number,
            'lr_number', d.lr_number, 'transporter', d.transporter_name, 'kg', d.total_weight_kg, 'link', '/dispatches/' || d.id, 'reconciled', true),
          'dispatch.gated_out:' || d.id) into v_event
        from public.dispatches d where d.company_id = p_company and d.id = x.source_id and d.actual_dispatched_at is not null;
      end if;
      -- Either a new event was written, the event already exists (dedupe), or the source no longer qualifies: all close
      -- the error. The existing event, if any, is recorded.
      update public.domain_event_emit_errors set reconciled_at = clock_timestamp(), reconcile_attempts = reconcile_attempts + 1,
          reconciled_event_id = coalesce(v_event, (select ev.id from public.domain_events ev where ev.company_id = p_company
            and ev.dedupe_key = case x.source_table when 'orders' then 'order.confirmed:' when 'invoices' then 'invoice.issued:'
              when 'payments' then 'payment.received:' else 'dispatch.gated_out:' end || x.source_id))
        where company_id = p_company and source_table = x.source_table and source_id = x.source_id and reconciled_at is null;
      if v_event is not null then v_count := v_count + 1; end if;
    exception when others then
      update public.domain_event_emit_errors set reconcile_attempts = reconcile_attempts + 1, error = left(error || ' | reconcile: ' || sqlerrm, 500)
        where id = x.id;
    end;
  end loop;
  perform set_config('extrusionos.correlation_id', '', true);
  return v_count;
end;
$$;
revoke all on function private.fs_events_reconcile(uuid) from public, anon, authenticated;

alter function private.fs_events_scan(uuid) rename to fs_events_scan_sources;
create function private.fs_events_scan(p_company uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
begin
  return private.fs_events_scan_sources(p_company) + private.fs_events_reconcile(p_company);
end;
$$;
revoke all on function private.fs_events_scan(uuid), private.fs_events_scan_sources(uuid) from public, anon, authenticated;
commit;
