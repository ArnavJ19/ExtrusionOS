-- Phase 3 (§9) departmental handoffs not covered by an existing alert or workflow task:
--   new RFQ (quote enquiry)         -> sales and tool room (die feasibility)       resolves when quoted or discarded
--   value addition required          -> value addition (finishing / machining)     resolves when the finishing job leaves 'planned'
--   loading completed                -> dispatch and administration (gate)         resolves when the dispatch is gated out
-- Each alert goes through private.olo_p8_alert, so departments map to roles through the orchestration routing
-- settings, there is at most one open alert per condition key, and a failure is recorded in olo_engine_errors instead
-- of blocking the enquiry, finishing job or loading. The 21 other §9 rows are already served by events, workflow tasks
-- or OLO alerts (register: docs/final-development/10_DEPARTMENT_HANDOFF_MATRIX.md).
begin;
set local lock_timeout = '5s';

create function private.phase3_handoff_alerts()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare v_order text; v_customer text;
begin
  begin
    if tg_table_name = 'quote_enquiries' then
      if tg_op = 'INSERT' and new.status = 'draft' then
        select c.customer_name into v_customer from public.customers c where c.id = new.customer_id and c.company_id = new.company_id;
        perform private.olo_p8_alert(new.company_id, array['sales', 'tool_room'], 'handoff_new_rfq', 'info',
          left('New RFQ ' || coalesce(new.enquiry_number, '') || coalesce(' from ' || coalesce(v_customer, new.sender_name), ''), 200),
          format('%s line(s) received by %s. Check die availability and feasibility, then prepare the quotation.',
            coalesce(jsonb_array_length(case when jsonb_typeof(new.lines) = 'array' then new.lines end), 0), coalesce(new.source, 'enquiry')),
          'quote_enquiry', new.id, '/quotes/enquiries', 'handoff-rfq:' || new.id);
      elsif tg_op = 'UPDATE' and new.status is distinct from old.status and new.status in ('quoted', 'discarded') then
        update public.notifications set resolved_at = clock_timestamp(), resolution = case new.status when 'quoted' then 'Quotation prepared' else 'Enquiry discarded' end,
            is_read = true, read_at = coalesce(read_at, now())
          where company_id = new.company_id and condition_key = 'handoff-rfq:' || new.id and resolved_at is null;
      end if;
    elsif tg_table_name = 'finishing_jobs' then
      if new.status = 'planned' and (tg_op = 'INSERT' or old.status is distinct from 'planned') then
        select o.order_number into v_order from public.orders o where o.id = new.order_id and o.company_id = new.company_id;
        perform private.olo_p8_alert(new.company_id, array['value_addition'], 'handoff_value_addition', 'info',
          left(format('Value addition required: %s%s', initcap(replace(coalesce(new.finishing_type, 'finishing'), '_', ' ')), coalesce(' for order ' || v_order, '')), 200),
          'Material needs finishing or machining before packaging. Plan the run or send it to the vendor.',
          'finishing_job', new.id, '/production/finishing/' || new.id, 'handoff-value-addition:' || new.id);
      elsif tg_op = 'UPDATE' and old.status = 'planned' and new.status is distinct from 'planned' then
        update public.notifications set resolved_at = clock_timestamp(), resolution = 'Finishing started or closed', is_read = true, read_at = coalesce(read_at, now())
          where company_id = new.company_id and condition_key = 'handoff-value-addition:' || new.id and resolved_at is null;
      end if;
    elsif tg_table_name = 'loading_sessions' then
      if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
        select o.order_number into v_order from public.orders o where o.id = new.order_id and o.company_id = new.company_id;
        perform private.olo_p8_alert(new.company_id, array['dispatch', 'administration'], 'handoff_loading_completed', 'info',
          left(format('Loading completed: %s%s', coalesce(new.vehicle_number, 'vehicle'), coalesce(' for order ' || v_order, '')), 200),
          format('Vehicle %s (%s, LR %s) is loaded. Check the gate pass and documents, then record the gate exit.',
            coalesce(new.vehicle_number, '-'), coalesce(new.transporter_name, 'transporter not recorded'), coalesce(new.lr_number, '-')),
          'dispatch', new.dispatch_id, '/dispatches/gate', 'handoff-loading:' || new.id);
      end if;
    elsif tg_table_name = 'dispatches' then
      if new.actual_dispatched_at is not null and (tg_op = 'INSERT' or old.actual_dispatched_at is null) then
        update public.notifications n set resolved_at = clock_timestamp(), resolution = 'Vehicle gated out', is_read = true, read_at = coalesce(n.read_at, now())
          where n.company_id = new.company_id and n.resolved_at is null and n.condition_key like 'handoff-loading:%' and n.related_entity_id = new.id;
      end if;
    end if;
  exception when others then
    insert into public.olo_engine_errors(company_id, source, message) values (new.company_id, left('phase3:handoff:' || tg_table_name, 80), left(sqlerrm, 500));
  end;
  return null;
end;
$$;
revoke all on function private.phase3_handoff_alerts() from public, anon, authenticated;

create trigger zzzz_phase3_handoff_alerts after insert or update of status on public.quote_enquiries
  for each row execute function private.phase3_handoff_alerts();
create trigger zzzz_phase3_handoff_alerts after insert or update of status on public.finishing_jobs
  for each row execute function private.phase3_handoff_alerts();
create trigger zzzz_phase3_handoff_alerts after insert or update of status on public.loading_sessions
  for each row execute function private.phase3_handoff_alerts();
create trigger zzzz_phase3_handoff_alerts after insert or update of actual_dispatched_at on public.dispatches
  for each row execute function private.phase3_handoff_alerts();
commit;
