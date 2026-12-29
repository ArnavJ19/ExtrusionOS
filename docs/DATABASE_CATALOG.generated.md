# Database catalog

Generated from the ordered PostgreSQL migration replay by `scripts/generate-db-contracts.mjs`.

| Schema | Relation kind | Count | RLS enabled |
| --- | --- | ---: | ---: |
| private | Table | 83 | 46 |
| private | View | 66 | 0 |
| public | Table | 940 | 940 |
| public | View | 33 | 0 |

PostgreSQL runs triggers for the same event and timing in name order. The catalog includes the event, timing, columns, conditions, and function arguments from PostgreSQL.

## dispatches

44 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a_fs_require_priced_credit_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.fs_require_priced_credit_dispatch()` | guard: Requires a priced order before a credit shipment |
| `a_guard_dispatch_delete` | BEFORE DELETE FOR EACH ROW | `private.guard_dispatch_delete()` | guard: Refuses to delete a shipment that has moved |
| `a_guard_dispatch_post_activation` | BEFORE UPDATE FOR EACH ROW | `private.guard_dispatch_post_activation()` | guard: Freezes the load, order and weights after goods leave |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `aa_fs_guard_dispatch_activation_quality` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_guard_dispatch_activation_quality()` | guard: Refuses to activate a shipment holding material without a quality release |
| `aa_fs_require_dispatch_gate_release` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_require_dispatch_gate_release()` | guard: Requires the gate release and its evidence |
| `aa_lock_business_number` | BEFORE UPDATE OF dispatch_number FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `ab_fs_finish_dispatch_guard` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_check_finishing_at_dispatch()` | guard: Refuses goods still out for finishing |
| `ab_fs_recall_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_guard_recall_dispatch()` | guard: Refuses material under an open recall |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | history: Writes the audit entry and the field-level history |
| `b_ap3_guard_credit_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.ap3_guard_credit_dispatch()` | guard: Refuses to send goods while the customer is on credit hold |
| `b_guard_overdue_dispatch` | BEFORE INSERT OR UPDATE OF delivery_status FOR EACH ROW | `private.guard_overdue_dispatch()` | guard: Refuses a shipment for a customer with overdue invoices beyond policy |
| `b_olo_guard_dispatch_containment` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.olo_guard_dispatch_containment()` | guard: Refuses material held in containment |
| `b_olo_guard_dispatch_finance` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.olo_guard_dispatch_finance()` | guard: Requires the finance release |
| `b_trade_guard_open_receipt` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.trade_guard_open_receipt()` | Refuses delivered while a problem the dealer reported is unanswered |
| `capture_dispatch_party` | AFTER INSERT FOR EACH ROW | `private.capture_dispatch_party()` | snapshot: Keeps the consignee and address as they were when the shipment was made |
| `check_dispatch_metal_balance` | AFTER INSERT OR UPDATE DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (new.actual_dispatched_at IS NOT NULL) | `private.capture_metal_stage_variance()` | follow-up: Flags metal that does not balance between stages |
| `fs_customer_webhook_dispatch` | AFTER INSERT OR UPDATE OF actual_dispatched_at, delivery_status FOR EACH ROW | `private.fs_customer_queue_webhooks()` | follow-up: Queues events the customer has subscribed to |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | guard: Refuses to delete a business record |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | projection: Keeps the search entry current |
| `p8_trace_customer` | AFTER INSERT OR DELETE OR UPDATE OF order_id, total_weight_kg, actual_dispatched_at FOR EACH ROW | `private.fs_trace_sync_edges()` | projection: Keeps the customer end of the metal trace |
| `record_dispatch_status_change` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH ROW | `public.record_dispatch_status_change()` | history: Writes the delivery status history |
| `set_actual_dispatch_activation` | BEFORE INSERT OR UPDATE OF delivery_status, actual_dispatched_at FOR EACH ROW | `private.set_actual_dispatch_activation()` | derive: Stamps when goods actually left and posts the stock once |
| `set_dispatches_updated_at` | BEFORE UPDATE FOR EACH ROW | `public.set_updated_at()` | derive: Stamps the last change |
| `validate_dispatch_readiness` | AFTER INSERT OR UPDATE OF order_id, total_weight_kg, delivery_status DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `public.validate_dispatch_readiness()` | guard: Checks the load against the order when the transaction ends |
| `validate_dispatch_transition` | BEFORE INSERT OR UPDATE OF company_id, order_id, total_weight_kg, number_of_bundles, delivery_status, proof_of_delivery_url FOR EACH ROW | `public.validate_dispatch_transition()` | guard: Allows only the listed delivery status changes |
| `zy_customer_requirements` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_customer_step_requirements()` | guard: Requires the customer's documents for this step |
| `zz_ap3_dispatch_billing` | AFTER UPDATE OF delivery_status DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.ap3_on_dispatch_billing()` | follow-up: Prepares the invoice draft once a shipment leaves |
| `zz_doc_gate` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.doc_gate_event()` | Stops the dispatch while a document required at this step is still open |
| `zz_doc_source_event` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.doc_source_event()` | Prepares the documents whose rules start from this dispatch |
| `zz_fs24_gst_queue` | AFTER UPDATE OF delivery_status DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (new.delivery_status = 'dispatched'::text AND old.delivery_status IS DISTINCT FROM 'dispatched'::text) | `private.fs_gst_on_issue()` | follow-up: Queues the e-way bill when the vehicle is released |
| `zz_fs_guard_scanned_gate_transition` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.fs_guard_scanned_gate_transition()` | guard: Requires the scanned load before the gate step |
| `zz_record_event_dispatches` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH ROW | `private.record_event_from_source()` | history: Adds the change to the record's activity feed |
| `zzy_fs_quality_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.fs_quality_gate_movement()` | guard: Checks the release decision of every bundle that moves |
| `zzz_guard_closed_order` | BEFORE INSERT FOR EACH ROW | `private.guard_closed_order_activity()` | guard: Refuses new work on a closed order |
| `zzz_olo_b3_dispatches` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH STATEMENT | `private.olo_after_dispatch_finance_change()` | follow-up: Updates finance clearance tasks |
| `zzz_olo_dispatch_delivery` | AFTER UPDATE OF delivery_status FOR EACH STATEMENT | `private.olo_after_quality_change()` | follow-up: Re-evaluates quality tasks for the order |
| `zzz_olo_p6_dispatches` | AFTER UPDATE OF delivery_status, actual_dispatched_at FOR EACH STATEMENT | `private.olo_after_shipment_change()` | follow-up: Re-evaluates the order after a shipment or invoice changes |
| `zzz_olo_p7_dispatches` | AFTER UPDATE OF delivery_status FOR EACH STATEMENT | `private.olo_after_closure_change()` | follow-up: Re-evaluates whether the order can close |
| `zzz_olo_p8_dispatched` | AFTER UPDATE OF actual_dispatched_at, delivery_status FOR EACH ROW | `private.olo_p8_after_dispatch()` | follow-up: Opens delivery tracking work |
| `zzzz_olo_p8_dispatches` | AFTER UPDATE OF delivery_status, eway_bill_number, lr_number, actual_dispatched_at FOR EACH STATEMENT | `private.olo_p8_after_change()` | follow-up: Re-evaluates order exceptions |
| `zzzz_phase3_handoff_alerts` | AFTER INSERT OR UPDATE OF actual_dispatched_at FOR EACH ROW | `private.phase3_handoff_alerts()` | follow-up: Tells the next department what it is waiting for |
| `zzzz_trade_dispatch_left` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH ROW | `private.trade_dispatch_left()` | Tells the dealer that its goods have left the factory |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | history: Publishes the business event for this change |

## invoices

27 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a_enforce_period_lock` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.enforce_accounting_period_lock()` | guard: Refuses changes in a closed period |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `aa_lock_business_number` | BEFORE UPDATE OF invoice_number FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `ap_guard_series_number_delete` | BEFORE DELETE FOR EACH ROW | `private.ap_guard_series_number_delete()` | guard: Refuses to delete an invoice that used a series number |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | history: Writes the audit entry and the field-level history |
| `audit_invoices_delete` | AFTER DELETE OR UPDATE OF deleted_at FOR EACH ROW | `public.log_sensitive_delete_action()` | history: Records who deleted the record |
| `enforce_one_active_dispatch_invoice` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.enforce_one_active_dispatch_invoice()` | guard: One active invoice per shipment, matching its order and customer |
| `fs_customer_webhook_invoice` | AFTER INSERT OR UPDATE OF status, invoice_number FOR EACH ROW | `private.fs_customer_queue_webhooks()` | follow-up: Queues events the customer has subscribed to |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | guard: Refuses to delete a business record |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | projection: Keeps the search entry current |
| `lock_exact_quote_invoice_removal` | BEFORE UPDATE OF status, deleted_at FOR EACH ROW | `private.lock_exact_quote_invoice_removal()` | Makes a cancelled or removed invoice wait for other invoices of the same accepted quotation |
| `seal_issued_invoice_snapshot` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.seal_issued_invoice_snapshot()` | snapshot: Freezes the invoice as issued |
| `validate_invoice_dispatch_billable` | BEFORE INSERT OR UPDATE OF company_id, order_id, dispatch_id, status FOR EACH ROW | `public.validate_invoice_dispatch_billable()` | guard: Requires a shipment that can be billed |
| `zz_ap3_condition_invoices` | AFTER UPDATE OF status, balance_due, amount_paid FOR EACH ROW | `private.ap3_on_condition_event()` | follow-up: Clears reminders and holds that no longer apply |
| `zz_ap3_invoice_for_draft` | AFTER INSERT OR UPDATE OF status, deleted_at FOR EACH ROW | `private.ap3_on_invoice_for_draft()` | follow-up: Marks the prepared draft as used |
| `zz_ap3_record_supply` | AFTER INSERT OR UPDATE OF place_of_supply_state_code FOR EACH ROW | `private.ap3_record_supply()` | history: Keeps how the place of supply was decided |
| `zz_ap_flag_backdated` | AFTER INSERT FOR EACH ROW | `private.ap_flag_backdated()` | follow-up: Flags a backdated entry for review |
| `zz_fs24_gst_queue` | AFTER INSERT OR UPDATE OF status, issued_at DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.fs_gst_on_issue()` | follow-up: Queues the e-invoice and e-way bill when the owner has switched that on |
| `zz_record_event_invoices` | AFTER UPDATE OF status, amount_paid FOR EACH ROW | `private.record_event_from_source()` | history: Adds the change to the record's activity feed |
| `zzy_ap3_invoice_supply` | BEFORE INSERT OR UPDATE OF place_of_supply_state_code FOR EACH ROW | `private.ap3_invoice_supply()` | derive: Works out the GST place of supply |
| `zzz_canonicalize_invoice_supply` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.canonicalize_invoice_supply()` | derive: Normalises the state codes used for GST |
| `zzz_olo_p6_invoices` | AFTER INSERT OR UPDATE OF status, dispatch_id, deleted_at FOR EACH STATEMENT | `private.olo_after_shipment_change()` | follow-up: Re-evaluates the order after a shipment or invoice changes |
| `zzz_olo_p7_invoices` | AFTER UPDATE OF status, amount_paid, credited_amount, deleted_at FOR EACH STATEMENT | `private.olo_after_closure_change()` | follow-up: Re-evaluates whether the order can close |
| `zzzz_olo_p8_invoices` | AFTER UPDATE OF status, amount_paid, credited_amount FOR EACH STATEMENT | `private.olo_p8_after_change()` | follow-up: Re-evaluates order exceptions |
| `zzzz_snapshot_invoice_parties` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.snapshot_invoice_parties()` | snapshot: Keeps the supplier and customer details as issued |
| `zzzzz_apply_accepted_invoice_party` | BEFORE INSERT FOR EACH ROW | `private.apply_accepted_invoice_party()` | snapshot: Copies the accepted customer details onto the invoice |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | history: Publishes the business event for this change |

## orders

30 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `aa_lock_business_number` | BEFORE UPDATE OF order_number FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `assign_dealer_to_order_trigger` | BEFORE INSERT OR UPDATE FOR EACH ROW | `public.assign_dealer_to_order()` | derive: Sets the dealership from the sign-in |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | history: Writes the audit entry and the field-level history |
| `audit_orders_delete` | AFTER DELETE OR UPDATE OF deleted_at FOR EACH ROW | `public.log_sensitive_delete_action()` | history: Records who deleted the record |
| `b_ap3_guard_expired_quote` | BEFORE INSERT OR UPDATE OF quote_id FOR EACH ROW | `private.ap3_guard_expired_quote()` | guard: Refuses an order from an expired quotation |
| `capture_accepted_order_source` | AFTER INSERT FOR EACH ROW | `private.capture_accepted_order_source()` | snapshot: Copies the accepted quotation when the order is made |
| `credit_dealer_stock_on_order_cancel_trigger` | AFTER UPDATE OF current_stage FOR EACH ROW | `public.credit_dealer_stock_on_order_cancel()` | follow-up: Returns dealer stock when the order is cancelled |
| `derive_order_value_from_quote` | BEFORE INSERT OR UPDATE OF company_id, quote_id, customer_id, order_value FOR EACH ROW | `public.derive_order_value_from_quote()` | derive: Takes the order value from the accepted quotation |
| `enforce_customer_accepted_quote_order_link` | BEFORE INSERT OR UPDATE OF quote_id, company_id, customer_id FOR EACH ROW | `private.enforce_customer_accepted_quote_order_link()` | guard: Requires a customer-accepted quotation of the same customer |
| `fs4_order_date_promise` | AFTER UPDATE OF expected_dispatch_date FOR EACH ROW | `private.fs4_on_order_date()` | history: Records a change to the promised date |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | guard: Refuses to delete a business record |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | projection: Keeps the search entry current |
| `handle_order_billet_requirements` | AFTER INSERT OR UPDATE OF quote_id, production_profile_id, production_die_id, manufacturing_weight_kg, production_quantity_kg, billet_diameter_required_inch, priority, current_stage FOR EACH ROW | `public.handle_order_billet_requirements()` | follow-up: Creates or clears billet requirements |
| `mark_linked_quote_converted` | AFTER INSERT OR UPDATE OF quote_id, company_id, customer_id FOR EACH ROW | `private.mark_linked_quote_converted()` | follow-up: Marks the quotation as converted |
| `sales_order_metal_terms` | AFTER INSERT FOR EACH ROW | `private.sales_metal_terms_on_order()` | snapshot: Keeps the metal price terms of the order |
| `sales_order_quote_validity` | BEFORE INSERT OR UPDATE OF quote_id FOR EACH ROW | `private.guard_sales_order_quote()` | guard: Checks the quotation is still valid for sale |
| `set_order_production_pieces_from_quote` | BEFORE INSERT OR UPDATE OF quote_id, production_pieces FOR EACH ROW | `public.set_order_production_pieces_from_quote()` | derive: Fills pieces from the quotation |
| `set_orders_updated_at` | BEFORE UPDATE FOR EACH ROW | `public.set_updated_at()` | derive: Stamps the last change |
| `z_guard_order_workflow_writes` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.guard_order_workflow_writes()` | guard: Allows stage changes only through the order commands |
| `zy_guard_direct_order_snapshots` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.guard_direct_order_snapshots()` | guard: Freezes the terms of an order made without a quotation |
| `zz_ap3_condition_orders` | AFTER UPDATE OF current_stage FOR EACH ROW | `private.ap3_on_condition_event()` | follow-up: Clears reminders and holds that no longer apply |
| `zz_ap3_order_confirmed` | AFTER INSERT DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.ap3_on_order_confirmed()` | follow-up: Starts order confirmation work |
| `zz_doc_source_event` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.doc_source_event()` | Prepares the documents whose rules start from this order |
| `zz_record_event_orders` | AFTER UPDATE OF current_stage FOR EACH ROW | `private.record_event_from_source()` | history: Adds the change to the record's activity feed |
| `zz_sales_order_opportunity` | AFTER INSERT OR UPDATE OF current_stage, deleted_at FOR EACH ROW | `private.sales_opportunity_event()` | follow-up: Moves the sales opportunity on |
| `zzz_olo_p8_order_confirmed` | AFTER INSERT DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.olo_p8_after_order_confirmed()` | follow-up: Opens the order's first workflow tasks |
| `zzz_reconcile_handoff_source` | AFTER UPDATE FOR EACH ROW | `private.trigger_handoff_reconciliation()` | follow-up: Rechecks handovers that used this record |
| `zzzz_olo_p8_orders` | AFTER UPDATE OF current_stage FOR EACH STATEMENT | `private.olo_p8_after_change()` | follow-up: Re-evaluates order exceptions |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | history: Publishes the business event for this change |

## production_jobs

52 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a0_p8_guard_job_start` | BEFORE UPDATE OF status FOR EACH ROW | `private.p8_guard_job_start()` | guard: Requires released material and no restriction |
| `a_a_olo_p8_commercial_start` | BEFORE UPDATE OF status FOR EACH ROW | `private.olo_p8_guard_commercial_start()` | guard: Requires the commercial clearance |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `aa_fs_guard_shared_production_job` | BEFORE UPDATE FOR EACH ROW | `private.fs_guard_shared_production_job()` | guard: Protects a job shared by several order lines |
| `aa_fs_keep_allocated_press_output` | BEFORE UPDATE FOR EACH ROW | `private.fs_keep_allocated_press_output()` | guard: Keeps output already allocated to orders |
| `aa_fs_started_job_source` | BEFORE UPDATE FOR EACH ROW | `private.fs_protect_started_job_source()` | guard: Keeps the order and profile after the job starts |
| `aa_lock_business_number` | BEFORE UPDATE OF job_number FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | history: Writes the audit entry and the field-level history |
| `c_guard_competency_actions` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_competency_actions()` | guard: Requires a qualified person for this step |
| `check_extrusion_metal_balance` | AFTER INSERT OR UPDATE DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (new.status = 'completed'::text) | `private.capture_metal_stage_variance()` | follow-up: Flags metal that does not balance between stages |
| `enforce_production_completion_integrity` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `public.enforce_production_completion_integrity()` | guard: Requires issued billets, output and scrap to agree before completion |
| `fs_die_health_jobs` | AFTER UPDATE OF status, actual_quantity_kg, die_id FOR EACH ROW WHEN (new.die_id IS NOT NULL AND (new.status = 'completed'::text OR old.status = 'completed'::text)) | `private.fs_die_health_from_child()` | projection: Refreshes the die health figures |
| `fs_keep_shared_job_specification` | BEFORE UPDATE FOR EACH ROW | `private.fs_keep_shared_job_specification()` | guard: Keeps one specification for a shared job |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | guard: Refuses to delete a business record |
| `fs_press_capture_recipe_start` | AFTER INSERT OR UPDATE OF status FOR EACH ROW | `private.fs_press_capture_recipe()` | snapshot: Keeps the recipe in force at the start |
| `fs_press_track_job` | AFTER UPDATE OF status FOR EACH ROW WHEN (old.status IS DISTINCT FROM new.status) | `private.fs_press_track_job()` | history: Records press run start and stop |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | projection: Keeps the search entry current |
| `guard_pending_factory_load` | BEFORE INSERT OR UPDATE OF order_id, status FOR EACH ROW | `public.guard_pending_factory_load()` | guard: Protects a job on a pending vehicle load |
| `guard_production_job_status` | BEFORE INSERT OR UPDATE OF status, machine_id, company_id FOR EACH ROW | `public.guard_production_job_status()` | guard: Allows only the listed job status changes |
| `guard_production_order_balance` | BEFORE INSERT OR UPDATE OF company_id, order_id, source_line_id, planned_quantity_kg, actual_quantity_kg, actual_pieces, actual_meters, status FOR EACH ROW | `private.guard_production_order_balance()` | guard: Refuses to plan or make more than the order needs |
| `link_billets_to_production_job` | AFTER INSERT OR UPDATE OF order_id, required_billet_count, status, actual_quantity_kg FOR EACH ROW | `public.link_billets_to_production_job()` | follow-up: Links allocated billets to the job |
| `log_production_efficiency_change` | AFTER INSERT OR UPDATE OF extrusion_efficiency_percent FOR EACH ROW | `public.log_production_efficiency_change()` | history: Records changes to the efficiency figure |
| `maintain_production_completed_at` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `public.maintain_production_completed_at()` | derive: Stamps when the job was completed |
| `production_job_source_line_guard` | BEFORE INSERT OR UPDATE OF company_id, order_id, profile_id, source_line_id, source_record_id, status FOR EACH ROW | `private.validate_production_job_source_line()` | guard: Requires the line's profile and quantity |
| `refresh_die_usage_from_job` | AFTER INSERT OR UPDATE OF status, actual_quantity_kg, die_id, completed_at FOR EACH ROW | `private.refresh_die_usage_from_job()` | projection: Refreshes die usage |
| `refresh_production_billet_requirement` | BEFORE INSERT OR UPDATE OF order_id, planned_quantity_kg, extrusion_efficiency_percent FOR EACH ROW | `public.refresh_production_billet_requirement()` | derive: Works out the billet weight needed |
| `sync_production_finishing_route` | BEFORE INSERT OR UPDATE OF company_id, order_id, profile_id, source_line_id, finishing_type FOR EACH ROW | `public.sync_production_finishing_route()` | derive: Takes the finishing route from the order line |
| `validate_production_completion` | BEFORE INSERT OR UPDATE OF status, actual_quantity_kg FOR EACH ROW | `public.validate_production_completion()` | guard: Requires output and scrap before completion |
| `validate_production_job_die` | BEFORE INSERT OR UPDATE OF die_id, profile_id, company_id FOR EACH ROW | `public.validate_production_job_die()` | guard: Requires a die for this profile |
| `validate_production_job_references` | BEFORE INSERT OR UPDATE OF company_id, order_id, profile_id, die_id, machine_id FOR EACH ROW | `public.validate_production_job_references()` | guard: Requires same-company order, profile, die and press |
| `validate_production_start_resources` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `private.validate_production_start_resources()` | guard: Requires a working press and usable die to start |
| `zy_customer_requirements` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_customer_step_requirements()` | guard: Requires the customer's documents for this step |
| `zy_fs_pin_production_drawing` | BEFORE INSERT OR UPDATE OF profile_id, status, drawing_revision, approved_drawing_revision_id FOR EACH ROW | `private.fs_pin_production_drawing()` | derive: Pins the approved drawing revision |
| `zz_ap2_on_job_completed` | AFTER UPDATE OF status FOR EACH ROW | `private.ap2_on_job_completed()` | follow-up: Prepares die service and scrap work after completion |
| `zz_doc_gate` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.doc_gate_event()` | Stops the production job while a document required at this step is still open |
| `zz_doc_source_event` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.doc_source_event()` | Prepares the documents whose rules start from this production job |
| `zz_enforce_execution_window` | BEFORE UPDATE OF planned_date, shift FOR EACH ROW | `private.enforce_execution_window()` | guard: Protects the frozen part of the schedule |
| `zz_fs_job_line` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.fs_validate_job_line()` | guard: Requires an order line of the same order |
| `zz_fs_job_line_projection` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_sync_job_line()` | projection: Keeps the job's order line in step |
| `zz_record_event_production_jobs` | AFTER UPDATE OF status FOR EACH ROW | `private.record_event_from_source()` | history: Adds the change to the record's activity feed |
| `zzz_ap8_job_die` | AFTER INSERT OR UPDATE OF planned_date, die_id, status FOR EACH ROW | `private.ap8_job_die_trigger()` | follow-up: Refreshes die attention for this die |
| `zzz_guard_closed_order` | BEFORE INSERT FOR EACH ROW | `private.guard_closed_order_activity()` | guard: Refuses new work on a closed order |
| `zzz_guard_olo_die_readiness` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `private.olo_guard_production_start()` | guard: Requires the die to be ready |
| `zzz_guard_released_drawing` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_released_drawing()` | guard: Requires a released drawing |
| `zzz_guard_sample_approval` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_sample_approval()` | guard: Requires the approved first sample |
| `zzz_olo_job_status_events` | AFTER UPDATE OF status FOR EACH ROW | `private.olo_after_job_start()` | follow-up: Opens the work that starts with the job |
| `zzz_olo_p5_jobs` | AFTER UPDATE OF status, actual_quantity_kg FOR EACH STATEMENT | `private.olo_after_quality_flow_change()` | follow-up: Re-evaluates the quality flow |
| `zzz_olo_p5_run_status` | AFTER UPDATE OF status FOR EACH ROW | `private.olo_after_run_status()` | follow-up: Opens or closes work when the run changes |
| `zzz_olo_queue_jobs` | AFTER UPDATE OF status, die_id, machine_id, profile_id FOR EACH STATEMENT | `private.olo_after_change()` | follow-up: Updates the press queue |
| `zzz_reconcile_handoff_source` | AFTER UPDATE FOR EACH ROW | `private.trigger_handoff_reconciliation()` | follow-up: Rechecks handovers that used this record |
| `zzzz_olo_p8_jobs` | AFTER UPDATE OF status, die_id, machine_id FOR EACH STATEMENT | `private.olo_p8_after_change()` | follow-up: Re-evaluates order exceptions |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | history: Publishes the business event for this change |

## quotes

31 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a_guard_low_margin_quote_approval` | BEFORE UPDATE OF status FOR EACH ROW | `private.guard_low_margin_quote_approval()` | guard: Requires approval for a low margin |
| `a_guard_quote_header_cost_writes` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_quote_header_cost_writes()` | guard: Refuses typed cost and margin totals |
| `a_trade_guard_onboarding` | BEFORE INSERT FOR EACH ROW | `private.trade_guard_onboarding()` | Refuses a dealer's quotation until its business details are complete |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `aa_lock_business_number` | BEFORE UPDATE OF quote_number FOR EACH ROW | `private.assign_business_number()` | derive: Gives the record its number and then keeps it fixed |
| `assign_current_dealer_to_quote_trigger` | BEFORE INSERT OR UPDATE FOR EACH ROW | `public.assign_current_dealer_to_quote()` | derive: Sets the dealership from the sign-in |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | history: Writes the audit entry and the field-level history |
| `audit_quotes_delete` | AFTER DELETE OR UPDATE OF deleted_at FOR EACH ROW | `public.log_sensitive_delete_action()` | history: Records who deleted the record |
| `b_ap5_guard_price_floor` | BEFORE UPDATE OF status FOR EACH ROW | `private.ap5_guard_price_floor()` | guard: Refuses a price below the floor without approval |
| `b_guard_quote_relationship_writes` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_quote_relationship_writes()` | guard: Refuses to move a quotation to another customer |
| `derive_quote_header_financials` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.derive_quote_header_financials()` | derive: Totals the quotation from its lines |
| `enforce_quote_status_transition` | BEFORE UPDATE OF status FOR EACH ROW | `private.enforce_quote_status_transition()` | guard: Allows only the listed quotation status changes |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | guard: Refuses to delete a business record |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | projection: Keeps the search entry current |
| `quote_preparation_stage_guard` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `private.guard_quote_preparation_stage()` | guard: Refuses a commercial step before preparation is complete |
| `sales_quote_opportunity_customer` | BEFORE INSERT OR UPDATE OF opportunity_id, customer_id FOR EACH ROW | `private.guard_sales_quote_opportunity()` | guard: Requires an opportunity of the same customer |
| `set_quotes_updated_at` | BEFORE UPDATE FOR EACH ROW | `public.set_updated_at()` | derive: Stamps the last change |
| `z_capture_quote_party_issue` | BEFORE UPDATE OF status FOR EACH ROW | `private.capture_quote_party_issue()` | snapshot: Keeps the customer details as issued |
| `z_sales_quote_release` | BEFORE UPDATE FOR EACH ROW | `private.guard_sales_quote_release()` | guard: Requires current metal terms before sending |
| `zz_ap3_condition_quotes` | AFTER UPDATE OF status, valid_until FOR EACH ROW | `private.ap3_on_condition_event()` | follow-up: Clears reminders and holds that no longer apply |
| `zz_ap5_quote_followups` | AFTER UPDATE OF status, valid_until FOR EACH ROW | `private.ap5_on_quote_status()` | follow-up: Schedules or clears quotation follow-ups |
| `zz_bind_rates_on_quote_approval` | AFTER UPDATE FOR EACH ROW | `private.bind_rates_on_quote_approval()` | snapshot: Fixes the rates used at approval |
| `zz_dealer_configurator_quote_scope` | BEFORE INSERT FOR EACH ROW | `private.dealer_configurator_quote_scope()` | derive: Marks a dealer's door or window quotation |
| `zz_fs_authority_quote` | BEFORE UPDATE OF status FOR EACH ROW | `private.authority_quote_guard()` | guard: Applies the approval limits |
| `zz_p11_authority_discount` | BEFORE UPDATE FOR EACH ROW | `private.p11_discount_guard()` | guard: Applies the discount approval limits |
| `zz_reconcile_draft_quote_tax` | BEFORE UPDATE OF subtotal, gst_percent, gst_amount, grand_total FOR EACH ROW | `private.reconcile_draft_quote_tax()` | derive: Recalculates GST while the quotation is a draft |
| `zz_record_event_quotes` | AFTER UPDATE OF status FOR EACH ROW | `private.record_event_from_source()` | history: Adds the change to the record's activity feed |
| `zz_require_complete_quote_costing` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.require_complete_quote_costing()` | guard: Requires complete costing before sending |
| `zz_sales_quote_opportunity` | AFTER INSERT OR UPDATE OF status, revision_number, total_before_gst, opportunity_id, deleted_at FOR EACH ROW | `private.sales_opportunity_event()` | follow-up: Moves the sales opportunity on |
| `zzz_olo_p8_quote_accepted` | AFTER UPDATE OF status FOR EACH ROW | `private.olo_p8_after_quote()` | follow-up: Opens the work that follows acceptance |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | history: Publishes the business event for this change |
