-- FS-101. One written purpose for every trigger on the five core tables, and the repeats merged.
begin;
set local lock_timeout = '10s';

-- 1. Two invoice triggers enforced the same "one active invoice per shipment" rule under the same lock. The first to
--    run also checks the order and customer, so it stays and takes over the duplicate's error code.
do $invoice$
declare v_def text := replace(pg_get_functiondef('private.enforce_one_active_dispatch_invoice()'::regprocedure), E'\r', '');
  v_old constant text := 'raise exception ''This dispatch already has an active invoice'';';
begin
  if strpos(v_def, v_old) = 0 then raise exception 'Review the installed shipment invoice rule before merging it'; end if;
  execute replace(v_def, v_old, 'raise exception ''This dispatch already has an active invoice'' using errcode = ''23505'';');
end
$invoice$;
drop trigger enforce_single_active_dispatch_invoice on public.invoices;
drop function private.enforce_single_active_dispatch_invoice();

-- 2. Deleting and archiving a record were logged by two triggers calling the same function.
drop trigger audit_quotes_delete on public.quotes;
drop trigger audit_quotes_soft_delete on public.quotes;
create trigger audit_quotes_delete after delete or update of deleted_at on public.quotes
  for each row execute function public.log_sensitive_delete_action('delete_quote');
drop trigger audit_orders_delete on public.orders;
drop trigger audit_orders_soft_delete on public.orders;
create trigger audit_orders_delete after delete or update of deleted_at on public.orders
  for each row execute function public.log_sensitive_delete_action('delete_order');
drop trigger audit_invoices_delete on public.invoices;
drop trigger audit_invoices_soft_delete on public.invoices;
create trigger audit_invoices_delete after delete or update of deleted_at on public.invoices
  for each row execute function public.log_sensitive_delete_action('delete_invoice');

-- 3. The purpose of each remaining trigger. They stay separate because each has its own columns, timing or
--    precondition; the generated catalog and the schema contract read these comments.
create temporary table fs_trigger_purpose(function_name text primary key, phase text not null, purpose text not null) on commit drop;
insert into fs_trigger_purpose values
  ('ap3_guard_credit_dispatch', 'guard', 'Refuses to send goods while the customer is on credit hold'),
  ('ap3_on_dispatch_billing', 'follow-up', 'Prepares the invoice draft once a shipment leaves'),
  ('capture_dispatch_party', 'snapshot', 'Keeps the consignee and address as they were when the shipment was made'),
  ('fs_check_finishing_at_dispatch', 'guard', 'Refuses goods still out for finishing'),
  ('fs_guard_dispatch_activation_quality', 'guard', 'Refuses to activate a shipment holding material without a quality release'),
  ('fs_guard_recall_dispatch', 'guard', 'Refuses material under an open recall'),
  ('fs_guard_scanned_gate_transition', 'guard', 'Requires the scanned load before the gate step'),
  ('fs_quality_gate_movement', 'guard', 'Checks the release decision of every bundle that moves'),
  ('fs_require_dispatch_gate_release', 'guard', 'Requires the gate release and its evidence'),
  ('fs_require_priced_credit_dispatch', 'guard', 'Requires a priced order before a credit shipment'),
  ('fs_trace_sync_edges', 'projection', 'Keeps the customer end of the metal trace'),
  ('guard_dispatch_delete', 'guard', 'Refuses to delete a shipment that has moved'),
  ('guard_dispatch_post_activation', 'guard', 'Freezes the load, order and weights after goods leave'),
  ('guard_overdue_dispatch', 'guard', 'Refuses a shipment for a customer with overdue invoices beyond policy'),
  ('olo_after_dispatch_finance_change', 'follow-up', 'Updates finance clearance tasks'),
  ('olo_after_quality_change', 'follow-up', 'Re-evaluates quality tasks for the order'),
  ('olo_guard_dispatch_containment', 'guard', 'Refuses material held in containment'),
  ('olo_guard_dispatch_finance', 'guard', 'Requires the finance release'),
  ('olo_p8_after_dispatch', 'follow-up', 'Opens delivery tracking work'),
  ('phase3_handoff_alerts', 'follow-up', 'Tells the next department what it is waiting for'),
  ('record_dispatch_status_change', 'history', 'Writes the delivery status history'),
  ('set_actual_dispatch_activation', 'derive', 'Stamps when goods actually left and posts the stock once'),
  ('validate_dispatch_readiness', 'guard', 'Checks the load against the order when the transaction ends'),
  ('validate_dispatch_transition', 'guard', 'Allows only the listed delivery status changes'),
  ('fs_customer_queue_webhooks', 'follow-up', 'Queues events the customer has subscribed to'),
  ('olo_after_closure_change', 'follow-up', 'Re-evaluates whether the order can close'),
  ('olo_after_shipment_change', 'follow-up', 'Re-evaluates the order after a shipment or invoice changes'),
  ('olo_p8_after_change', 'follow-up', 'Re-evaluates order exceptions'),
  ('assign_business_number', 'derive', 'Gives the record its number and then keeps it fixed'),
  ('fs_event_from_source', 'history', 'Publishes the business event for this change'),
  ('fs_record_core_history', 'history', 'Writes the audit entry and the field-level history'),
  ('fs_refuse_business_delete', 'guard', 'Refuses to delete a business record'),
  ('fs_sync_search_index', 'projection', 'Keeps the search entry current'),
  ('record_event_from_source', 'history', 'Adds the change to the record''s activity feed'),
  ('set_updated_at', 'derive', 'Stamps the last change'),
  ('capture_metal_stage_variance', 'follow-up', 'Flags metal that does not balance between stages'),
  ('guard_closed_order_activity', 'guard', 'Refuses new work on a closed order'),
  ('guard_customer_step_requirements', 'guard', 'Requires the customer''s documents for this step'),
  ('ap3_invoice_supply', 'derive', 'Works out the GST place of supply'),
  ('ap3_on_invoice_for_draft', 'follow-up', 'Marks the prepared draft as used'),
  ('ap3_record_supply', 'history', 'Keeps how the place of supply was decided'),
  ('ap_flag_backdated', 'follow-up', 'Flags a backdated entry for review'),
  ('ap_guard_series_number_delete', 'guard', 'Refuses to delete an invoice that used a series number'),
  ('apply_accepted_invoice_party', 'snapshot', 'Copies the accepted customer details onto the invoice'),
  ('canonicalize_invoice_supply', 'derive', 'Normalises the state codes used for GST'),
  ('enforce_accounting_period_lock', 'guard', 'Refuses changes in a closed period'),
  ('enforce_one_active_dispatch_invoice', 'guard', 'One active invoice per shipment, matching its order and customer'),
  ('seal_issued_invoice_snapshot', 'snapshot', 'Freezes the invoice as issued'),
  ('snapshot_invoice_parties', 'snapshot', 'Keeps the supplier and customer details as issued'),
  ('validate_invoice_dispatch_billable', 'guard', 'Requires a shipment that can be billed'),
  ('ap3_on_condition_event', 'follow-up', 'Clears reminders and holds that no longer apply'),
  ('log_sensitive_delete_action', 'history', 'Records who deleted the record'),
  ('ap3_guard_expired_quote', 'guard', 'Refuses an order from an expired quotation'),
  ('ap3_on_order_confirmed', 'follow-up', 'Starts order confirmation work'),
  ('assign_dealer_to_order', 'derive', 'Sets the dealership from the sign-in'),
  ('capture_accepted_order_source', 'snapshot', 'Copies the accepted quotation when the order is made'),
  ('credit_dealer_stock_on_order_cancel', 'follow-up', 'Returns dealer stock when the order is cancelled'),
  ('derive_order_value_from_quote', 'derive', 'Takes the order value from the accepted quotation'),
  ('enforce_customer_accepted_quote_order_link', 'guard', 'Requires a customer-accepted quotation of the same customer'),
  ('fs4_on_order_date', 'history', 'Records a change to the promised date'),
  ('guard_direct_order_snapshots', 'guard', 'Freezes the terms of an order made without a quotation'),
  ('guard_order_workflow_writes', 'guard', 'Allows stage changes only through the order commands'),
  ('guard_sales_order_quote', 'guard', 'Checks the quotation is still valid for sale'),
  ('handle_order_billet_requirements', 'follow-up', 'Creates or clears billet requirements'),
  ('mark_linked_quote_converted', 'follow-up', 'Marks the quotation as converted'),
  ('olo_p8_after_order_confirmed', 'follow-up', 'Opens the order''s first workflow tasks'),
  ('sales_metal_terms_on_order', 'snapshot', 'Keeps the metal price terms of the order'),
  ('set_order_production_pieces_from_quote', 'derive', 'Fills pieces from the quotation'),
  ('trigger_handoff_reconciliation', 'follow-up', 'Rechecks handovers that used this record'),
  ('sales_opportunity_event', 'follow-up', 'Moves the sales opportunity on'),
  ('ap2_on_job_completed', 'follow-up', 'Prepares die service and scrap work after completion'),
  ('ap8_job_die_trigger', 'follow-up', 'Refreshes die attention for this die'),
  ('enforce_execution_window', 'guard', 'Protects the frozen part of the schedule'),
  ('enforce_production_completion_integrity', 'guard', 'Requires issued billets, output and scrap to agree before completion'),
  ('fs_die_health_from_child', 'projection', 'Refreshes the die health figures'),
  ('fs_guard_shared_production_job', 'guard', 'Protects a job shared by several order lines'),
  ('fs_keep_allocated_press_output', 'guard', 'Keeps output already allocated to orders'),
  ('fs_keep_shared_job_specification', 'guard', 'Keeps one specification for a shared job'),
  ('fs_pin_production_drawing', 'derive', 'Pins the approved drawing revision'),
  ('fs_press_capture_recipe', 'snapshot', 'Keeps the recipe in force at the start'),
  ('fs_press_track_job', 'history', 'Records press run start and stop'),
  ('fs_protect_started_job_source', 'guard', 'Keeps the order and profile after the job starts'),
  ('fs_sync_job_line', 'projection', 'Keeps the job''s order line in step'),
  ('fs_validate_job_line', 'guard', 'Requires an order line of the same order'),
  ('guard_competency_actions', 'guard', 'Requires a qualified person for this step'),
  ('guard_pending_factory_load', 'guard', 'Protects a job on a pending vehicle load'),
  ('guard_production_job_status', 'guard', 'Allows only the listed job status changes'),
  ('guard_production_order_balance', 'guard', 'Refuses to plan or make more than the order needs'),
  ('guard_released_drawing', 'guard', 'Requires a released drawing'),
  ('guard_sample_approval', 'guard', 'Requires the approved first sample'),
  ('link_billets_to_production_job', 'follow-up', 'Links allocated billets to the job'),
  ('log_production_efficiency_change', 'history', 'Records changes to the efficiency figure'),
  ('maintain_production_completed_at', 'derive', 'Stamps when the job was completed'),
  ('olo_after_change', 'follow-up', 'Updates the press queue'),
  ('olo_after_job_start', 'follow-up', 'Opens the work that starts with the job'),
  ('olo_after_quality_flow_change', 'follow-up', 'Re-evaluates the quality flow'),
  ('olo_after_run_status', 'follow-up', 'Opens or closes work when the run changes'),
  ('olo_guard_production_start', 'guard', 'Requires the die to be ready'),
  ('olo_p8_guard_commercial_start', 'guard', 'Requires the commercial clearance'),
  ('p8_guard_job_start', 'guard', 'Requires released material and no restriction'),
  ('refresh_die_usage_from_job', 'projection', 'Refreshes die usage'),
  ('refresh_production_billet_requirement', 'derive', 'Works out the billet weight needed'),
  ('sync_production_finishing_route', 'derive', 'Takes the finishing route from the order line'),
  ('validate_production_completion', 'guard', 'Requires output and scrap before completion'),
  ('validate_production_job_die', 'guard', 'Requires a die for this profile'),
  ('validate_production_job_references', 'guard', 'Requires same-company order, profile, die and press'),
  ('validate_production_job_source_line', 'guard', 'Requires the line''s profile and quantity'),
  ('validate_production_start_resources', 'guard', 'Requires a working press and usable die to start'),
  ('ap5_guard_price_floor', 'guard', 'Refuses a price below the floor without approval'),
  ('ap5_on_quote_status', 'follow-up', 'Schedules or clears quotation follow-ups'),
  ('assign_current_dealer_to_quote', 'derive', 'Sets the dealership from the sign-in'),
  ('authority_quote_guard', 'guard', 'Applies the approval limits'),
  ('bind_rates_on_quote_approval', 'snapshot', 'Fixes the rates used at approval'),
  ('capture_quote_party_issue', 'snapshot', 'Keeps the customer details as issued'),
  ('dealer_configurator_quote_scope', 'derive', 'Marks a dealer''s door or window quotation'),
  ('derive_quote_header_financials', 'derive', 'Totals the quotation from its lines'),
  ('enforce_quote_status_transition', 'guard', 'Allows only the listed quotation status changes'),
  ('guard_low_margin_quote_approval', 'guard', 'Requires approval for a low margin'),
  ('guard_quote_header_cost_writes', 'guard', 'Refuses typed cost and margin totals'),
  ('guard_quote_preparation_stage', 'guard', 'Refuses a commercial step before preparation is complete'),
  ('guard_quote_relationship_writes', 'guard', 'Refuses to move a quotation to another customer'),
  ('guard_sales_quote_opportunity', 'guard', 'Requires an opportunity of the same customer'),
  ('guard_sales_quote_release', 'guard', 'Requires current metal terms before sending'),
  ('olo_p8_after_quote', 'follow-up', 'Opens the work that follows acceptance'),
  ('p11_discount_guard', 'guard', 'Applies the discount approval limits'),
  ('reconcile_draft_quote_tax', 'derive', 'Recalculates GST while the quotation is a draft'),
  ('require_complete_quote_costing', 'guard', 'Requires complete costing before sending');

do $purpose$
declare r record; v_missing text;
begin
  for r in select t.tgname, c.relname, p.phase || ': ' || p.purpose as text
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc f on f.oid = t.tgfoid join fs_trigger_purpose p on p.function_name = f.proname
    where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and c.relname in ('dispatches','invoices','orders','production_jobs','quotes') loop
    execute format('comment on trigger %I on public.%I is %L', r.tgname, r.relname, r.text);
  end loop;
  select string_agg(c.relname || '.' || t.tgname, ', ') into v_missing from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and c.relname in ('dispatches','invoices','orders','production_jobs','quotes')
      and obj_description(t.oid, 'pg_trigger') is null;
  if v_missing is not null then raise notice 'Triggers without a written purpose: %', v_missing; end if;
end
$purpose$;

commit;
