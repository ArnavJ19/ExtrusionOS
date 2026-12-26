# Database catalog

Generated from the ordered PostgreSQL migration replay by `scripts/generate-db-contracts.mjs`.

| Schema | Relation kind | Count | RLS enabled |
| --- | --- | ---: | ---: |
| private | Table | 75 | 46 |
| private | View | 66 | 0 |
| public | Table | 934 | 934 |
| public | View | 33 | 0 |

PostgreSQL runs triggers for the same event and timing in name order. The catalog includes the event, timing, columns, conditions, and function arguments from PostgreSQL.

## dispatches

43 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a_fs_require_priced_credit_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.fs_require_priced_credit_dispatch()` | a fs require priced credit dispatch |
| `a_guard_dispatch_delete` | BEFORE DELETE FOR EACH ROW | `private.guard_dispatch_delete()` | a guard dispatch delete |
| `a_guard_dispatch_post_activation` | BEFORE UPDATE FOR EACH ROW | `private.guard_dispatch_post_activation()` | a guard dispatch post activation |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | aa assign business number |
| `aa_fs_guard_dispatch_activation_quality` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_guard_dispatch_activation_quality()` | aa fs guard dispatch activation quality |
| `aa_fs_require_dispatch_gate_release` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_require_dispatch_gate_release()` | aa fs require dispatch gate release |
| `aa_lock_business_number` | BEFORE UPDATE OF dispatch_number FOR EACH ROW | `private.assign_business_number()` | aa lock business number |
| `ab_fs_finish_dispatch_guard` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_check_finishing_at_dispatch()` | ab fs finish dispatch guard |
| `ab_fs_recall_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW WHEN (old.delivery_status = 'pending'::text AND new.delivery_status = 'dispatched'::text) | `private.fs_guard_recall_dispatch()` | ab fs recall dispatch |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | Records both the lightweight and detailed audit for each core workflow write. |
| `b_ap3_guard_credit_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.ap3_guard_credit_dispatch()` | b ap3 guard credit dispatch |
| `b_guard_overdue_dispatch` | BEFORE INSERT OR UPDATE OF delivery_status FOR EACH ROW | `private.guard_overdue_dispatch()` | b guard overdue dispatch |
| `b_olo_guard_dispatch_containment` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.olo_guard_dispatch_containment()` | b olo guard dispatch containment |
| `b_olo_guard_dispatch_finance` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.olo_guard_dispatch_finance()` | b olo guard dispatch finance |
| `b_trade_guard_open_receipt` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.trade_guard_open_receipt()` | b trade guard open receipt |
| `capture_dispatch_party` | AFTER INSERT FOR EACH ROW | `private.capture_dispatch_party()` | capture dispatch party |
| `check_dispatch_metal_balance` | AFTER INSERT OR UPDATE DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (new.actual_dispatched_at IS NOT NULL) | `private.capture_metal_stage_variance()` | check dispatch metal balance |
| `fs_customer_webhook_dispatch` | AFTER INSERT OR UPDATE OF actual_dispatched_at, delivery_status FOR EACH ROW | `private.fs_customer_queue_webhooks()` | fs customer webhook dispatch |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | fs preserve business history |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | fs sync search index |
| `p8_trace_customer` | AFTER INSERT OR DELETE OR UPDATE OF order_id, total_weight_kg, actual_dispatched_at FOR EACH ROW | `private.fs_trace_sync_edges()` | p8 trace customer |
| `record_dispatch_status_change` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH ROW | `public.record_dispatch_status_change()` | record dispatch status change |
| `set_actual_dispatch_activation` | BEFORE INSERT OR UPDATE OF delivery_status, actual_dispatched_at FOR EACH ROW | `private.set_actual_dispatch_activation()` | set actual dispatch activation |
| `set_dispatches_updated_at` | BEFORE UPDATE FOR EACH ROW | `public.set_updated_at()` | set dispatches updated at |
| `validate_dispatch_readiness` | AFTER INSERT OR UPDATE OF order_id, total_weight_kg, delivery_status DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `public.validate_dispatch_readiness()` | validate dispatch readiness |
| `validate_dispatch_transition` | BEFORE INSERT OR UPDATE OF company_id, order_id, total_weight_kg, number_of_bundles, delivery_status, proof_of_delivery_url FOR EACH ROW | `public.validate_dispatch_transition()` | validate dispatch transition |
| `zy_customer_requirements` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_customer_step_requirements()` | zy customer requirements |
| `zz_ap3_dispatch_billing` | AFTER UPDATE OF delivery_status DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.ap3_on_dispatch_billing()` | zz ap3 dispatch billing |
| `zz_doc_gate` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.doc_gate_event()` | zz doc gate |
| `zz_doc_source_event` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.doc_source_event()` | zz doc source event |
| `zz_fs_guard_scanned_gate_transition` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.fs_guard_scanned_gate_transition()` | zz fs guard scanned gate transition |
| `zz_record_event_dispatches` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH ROW | `private.record_event_from_source()` | zz record event dispatches |
| `zzy_fs_quality_dispatch` | BEFORE UPDATE OF delivery_status FOR EACH ROW | `private.fs_quality_gate_movement()` | zzy fs quality dispatch |
| `zzz_guard_closed_order` | BEFORE INSERT FOR EACH ROW | `private.guard_closed_order_activity()` | zzz guard closed order |
| `zzz_olo_b3_dispatches` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH STATEMENT | `private.olo_after_dispatch_finance_change()` | zzz olo b3 dispatches |
| `zzz_olo_dispatch_delivery` | AFTER UPDATE OF delivery_status FOR EACH STATEMENT | `private.olo_after_quality_change()` | zzz olo dispatch delivery |
| `zzz_olo_p6_dispatches` | AFTER UPDATE OF delivery_status, actual_dispatched_at FOR EACH STATEMENT | `private.olo_after_shipment_change()` | zzz olo p6 dispatches |
| `zzz_olo_p7_dispatches` | AFTER UPDATE OF delivery_status FOR EACH STATEMENT | `private.olo_after_closure_change()` | zzz olo p7 dispatches |
| `zzz_olo_p8_dispatched` | AFTER UPDATE OF actual_dispatched_at, delivery_status FOR EACH ROW | `private.olo_p8_after_dispatch()` | zzz olo p8 dispatched |
| `zzzz_olo_p8_dispatches` | AFTER UPDATE OF delivery_status, eway_bill_number, lr_number, actual_dispatched_at FOR EACH STATEMENT | `private.olo_p8_after_change()` | zzzz olo p8 dispatches |
| `zzzz_phase3_handoff_alerts` | AFTER INSERT OR UPDATE OF actual_dispatched_at FOR EACH ROW | `private.phase3_handoff_alerts()` | zzzz phase3 handoff alerts |
| `zzzz_trade_dispatch_left` | AFTER INSERT OR UPDATE OF delivery_status FOR EACH ROW | `private.trade_dispatch_left()` | zzzz trade dispatch left |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | zzzzz fs domain events |

## invoices

28 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a_enforce_period_lock` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.enforce_accounting_period_lock()` | a enforce period lock |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | aa assign business number |
| `aa_lock_business_number` | BEFORE UPDATE OF invoice_number FOR EACH ROW | `private.assign_business_number()` | aa lock business number |
| `ap_guard_series_number_delete` | BEFORE DELETE FOR EACH ROW | `private.ap_guard_series_number_delete()` | ap guard series number delete |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | Records both the lightweight and detailed audit for each core workflow write. |
| `audit_invoices_delete` | AFTER DELETE FOR EACH ROW | `public.log_sensitive_delete_action()` | audit invoices delete |
| `audit_invoices_soft_delete` | AFTER UPDATE OF deleted_at FOR EACH ROW | `public.log_sensitive_delete_action()` | audit invoices soft delete |
| `enforce_one_active_dispatch_invoice` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.enforce_one_active_dispatch_invoice()` | enforce one active dispatch invoice |
| `enforce_single_active_dispatch_invoice` | BEFORE INSERT OR UPDATE OF dispatch_id, status, company_id FOR EACH ROW | `private.enforce_single_active_dispatch_invoice()` | enforce single active dispatch invoice |
| `fs_customer_webhook_invoice` | AFTER INSERT OR UPDATE OF status, invoice_number FOR EACH ROW | `private.fs_customer_queue_webhooks()` | fs customer webhook invoice |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | fs preserve business history |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | fs sync search index |
| `lock_exact_quote_invoice_removal` | BEFORE UPDATE OF status, deleted_at FOR EACH ROW | `private.lock_exact_quote_invoice_removal()` | lock exact quote invoice removal |
| `seal_issued_invoice_snapshot` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.seal_issued_invoice_snapshot()` | seal issued invoice snapshot |
| `validate_invoice_dispatch_billable` | BEFORE INSERT OR UPDATE OF company_id, order_id, dispatch_id, status FOR EACH ROW | `public.validate_invoice_dispatch_billable()` | validate invoice dispatch billable |
| `zz_ap3_condition_invoices` | AFTER UPDATE OF status, balance_due, amount_paid FOR EACH ROW | `private.ap3_on_condition_event()` | zz ap3 condition invoices |
| `zz_ap3_invoice_for_draft` | AFTER INSERT OR UPDATE OF status, deleted_at FOR EACH ROW | `private.ap3_on_invoice_for_draft()` | zz ap3 invoice for draft |
| `zz_ap3_record_supply` | AFTER INSERT OR UPDATE OF place_of_supply_state_code FOR EACH ROW | `private.ap3_record_supply()` | zz ap3 record supply |
| `zz_ap_flag_backdated` | AFTER INSERT FOR EACH ROW | `private.ap_flag_backdated()` | zz ap flag backdated |
| `zz_record_event_invoices` | AFTER UPDATE OF status, amount_paid FOR EACH ROW | `private.record_event_from_source()` | zz record event invoices |
| `zzy_ap3_invoice_supply` | BEFORE INSERT OR UPDATE OF place_of_supply_state_code FOR EACH ROW | `private.ap3_invoice_supply()` | zzy ap3 invoice supply |
| `zzz_canonicalize_invoice_supply` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.canonicalize_invoice_supply()` | zzz canonicalize invoice supply |
| `zzz_olo_p6_invoices` | AFTER INSERT OR UPDATE OF status, dispatch_id, deleted_at FOR EACH STATEMENT | `private.olo_after_shipment_change()` | zzz olo p6 invoices |
| `zzz_olo_p7_invoices` | AFTER UPDATE OF status, amount_paid, credited_amount, deleted_at FOR EACH STATEMENT | `private.olo_after_closure_change()` | zzz olo p7 invoices |
| `zzzz_olo_p8_invoices` | AFTER UPDATE OF status, amount_paid, credited_amount FOR EACH STATEMENT | `private.olo_p8_after_change()` | zzzz olo p8 invoices |
| `zzzz_snapshot_invoice_parties` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.snapshot_invoice_parties()` | Freezes supplier contact details and buyer city/PIN on new invoices only. Existing snapshots are not backfilled; snapshots and party identities remain immutable. |
| `zzzzz_apply_accepted_invoice_party` | BEFORE INSERT FOR EACH ROW | `private.apply_accepted_invoice_party()` | zzzzz apply accepted invoice party |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | zzzzz fs domain events |

## orders

31 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | aa assign business number |
| `aa_lock_business_number` | BEFORE UPDATE OF order_number FOR EACH ROW | `private.assign_business_number()` | aa lock business number |
| `assign_dealer_to_order_trigger` | BEFORE INSERT OR UPDATE FOR EACH ROW | `public.assign_dealer_to_order()` | assign dealer to order trigger |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | Records both the lightweight and detailed audit for each core workflow write. |
| `audit_orders_delete` | AFTER DELETE FOR EACH ROW | `public.log_sensitive_delete_action()` | audit orders delete |
| `audit_orders_soft_delete` | AFTER UPDATE OF deleted_at FOR EACH ROW | `public.log_sensitive_delete_action()` | audit orders soft delete |
| `b_ap3_guard_expired_quote` | BEFORE INSERT OR UPDATE OF quote_id FOR EACH ROW | `private.ap3_guard_expired_quote()` | b ap3 guard expired quote |
| `capture_accepted_order_source` | AFTER INSERT FOR EACH ROW | `private.capture_accepted_order_source()` | capture accepted order source |
| `credit_dealer_stock_on_order_cancel_trigger` | AFTER UPDATE OF current_stage FOR EACH ROW | `public.credit_dealer_stock_on_order_cancel()` | credit dealer stock on order cancel trigger |
| `derive_order_value_from_quote` | BEFORE INSERT OR UPDATE OF company_id, quote_id, customer_id, order_value FOR EACH ROW | `public.derive_order_value_from_quote()` | derive order value from quote |
| `enforce_customer_accepted_quote_order_link` | BEFORE INSERT OR UPDATE OF quote_id, company_id, customer_id FOR EACH ROW | `private.enforce_customer_accepted_quote_order_link()` | enforce customer accepted quote order link |
| `fs4_order_date_promise` | AFTER UPDATE OF expected_dispatch_date FOR EACH ROW | `private.fs4_on_order_date()` | fs4 order date promise |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | fs preserve business history |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | fs sync search index |
| `handle_order_billet_requirements` | AFTER INSERT OR UPDATE OF quote_id, production_profile_id, production_die_id, manufacturing_weight_kg, production_quantity_kg, billet_diameter_required_inch, priority, current_stage FOR EACH ROW | `public.handle_order_billet_requirements()` | handle order billet requirements |
| `mark_linked_quote_converted` | AFTER INSERT OR UPDATE OF quote_id, company_id, customer_id FOR EACH ROW | `private.mark_linked_quote_converted()` | mark linked quote converted |
| `sales_order_metal_terms` | AFTER INSERT FOR EACH ROW | `private.sales_metal_terms_on_order()` | sales order metal terms |
| `sales_order_quote_validity` | BEFORE INSERT OR UPDATE OF quote_id FOR EACH ROW | `private.guard_sales_order_quote()` | sales order quote validity |
| `set_order_production_pieces_from_quote` | BEFORE INSERT OR UPDATE OF quote_id, production_pieces FOR EACH ROW | `public.set_order_production_pieces_from_quote()` | set order production pieces from quote |
| `set_orders_updated_at` | BEFORE UPDATE FOR EACH ROW | `public.set_updated_at()` | set orders updated at |
| `z_guard_order_workflow_writes` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.guard_order_workflow_writes()` | z guard order workflow writes |
| `zy_guard_direct_order_snapshots` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.guard_direct_order_snapshots()` | zy guard direct order snapshots |
| `zz_ap3_condition_orders` | AFTER UPDATE OF current_stage FOR EACH ROW | `private.ap3_on_condition_event()` | zz ap3 condition orders |
| `zz_ap3_order_confirmed` | AFTER INSERT DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.ap3_on_order_confirmed()` | zz ap3 order confirmed |
| `zz_doc_source_event` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.doc_source_event()` | zz doc source event |
| `zz_record_event_orders` | AFTER UPDATE OF current_stage FOR EACH ROW | `private.record_event_from_source()` | zz record event orders |
| `zz_sales_order_opportunity` | AFTER INSERT OR UPDATE OF current_stage, deleted_at FOR EACH ROW | `private.sales_opportunity_event()` | zz sales order opportunity |
| `zzz_olo_p8_order_confirmed` | AFTER INSERT DEFERRABLE INITIALLY DEFERRED FOR EACH ROW | `private.olo_p8_after_order_confirmed()` | zzz olo p8 order confirmed |
| `zzz_reconcile_handoff_source` | AFTER UPDATE FOR EACH ROW | `private.trigger_handoff_reconciliation()` | zzz reconcile handoff source |
| `zzzz_olo_p8_orders` | AFTER UPDATE OF current_stage FOR EACH STATEMENT | `private.olo_p8_after_change()` | zzzz olo p8 orders |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | zzzzz fs domain events |

## production_jobs

52 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a0_p8_guard_job_start` | BEFORE UPDATE OF status FOR EACH ROW | `private.p8_guard_job_start()` | a0 p8 guard job start |
| `a_a_olo_p8_commercial_start` | BEFORE UPDATE OF status FOR EACH ROW | `private.olo_p8_guard_commercial_start()` | a a olo p8 commercial start |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | aa assign business number |
| `aa_fs_guard_shared_production_job` | BEFORE UPDATE FOR EACH ROW | `private.fs_guard_shared_production_job()` | aa fs guard shared production job |
| `aa_fs_keep_allocated_press_output` | BEFORE UPDATE FOR EACH ROW | `private.fs_keep_allocated_press_output()` | aa fs keep allocated press output |
| `aa_fs_started_job_source` | BEFORE UPDATE FOR EACH ROW | `private.fs_protect_started_job_source()` | aa fs started job source |
| `aa_lock_business_number` | BEFORE UPDATE OF job_number FOR EACH ROW | `private.assign_business_number()` | aa lock business number |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | Records both the lightweight and detailed audit for each core workflow write. |
| `c_guard_competency_actions` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_competency_actions()` | c guard competency actions |
| `check_extrusion_metal_balance` | AFTER INSERT OR UPDATE DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (new.status = 'completed'::text) | `private.capture_metal_stage_variance()` | check extrusion metal balance |
| `enforce_production_completion_integrity` | BEFORE INSERT OR DELETE OR UPDATE FOR EACH ROW | `public.enforce_production_completion_integrity()` | enforce production completion integrity |
| `fs_die_health_jobs` | AFTER UPDATE OF status, actual_quantity_kg, die_id FOR EACH ROW WHEN (new.die_id IS NOT NULL AND (new.status = 'completed'::text OR old.status = 'completed'::text)) | `private.fs_die_health_from_child()` | fs die health jobs |
| `fs_keep_shared_job_specification` | BEFORE UPDATE FOR EACH ROW | `private.fs_keep_shared_job_specification()` | fs keep shared job specification |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | fs preserve business history |
| `fs_press_capture_recipe_start` | AFTER INSERT OR UPDATE OF status FOR EACH ROW | `private.fs_press_capture_recipe()` | fs press capture recipe start |
| `fs_press_track_job` | AFTER UPDATE OF status FOR EACH ROW WHEN (old.status IS DISTINCT FROM new.status) | `private.fs_press_track_job()` | Record observed run intervals with the profile and press recipe rate captured at start. |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | fs sync search index |
| `guard_pending_factory_load` | BEFORE INSERT OR UPDATE OF order_id, status FOR EACH ROW | `public.guard_pending_factory_load()` | guard pending factory load |
| `guard_production_job_status` | BEFORE INSERT OR UPDATE OF status, machine_id, company_id FOR EACH ROW | `public.guard_production_job_status()` | guard production job status |
| `guard_production_order_balance` | BEFORE INSERT OR UPDATE OF company_id, order_id, source_line_id, planned_quantity_kg, actual_quantity_kg, actual_pieces, actual_meters, status FOR EACH ROW | `private.guard_production_order_balance()` | guard production order balance |
| `link_billets_to_production_job` | AFTER INSERT OR UPDATE OF order_id, required_billet_count, status, actual_quantity_kg FOR EACH ROW | `public.link_billets_to_production_job()` | link billets to production job |
| `log_production_efficiency_change` | AFTER INSERT OR UPDATE OF extrusion_efficiency_percent FOR EACH ROW | `public.log_production_efficiency_change()` | log production efficiency change |
| `maintain_production_completed_at` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `public.maintain_production_completed_at()` | maintain production completed at |
| `production_job_source_line_guard` | BEFORE INSERT OR UPDATE OF company_id, order_id, profile_id, source_line_id, source_record_id, status FOR EACH ROW | `private.validate_production_job_source_line()` | production job source line guard |
| `refresh_die_usage_from_job` | AFTER INSERT OR UPDATE OF status, actual_quantity_kg, die_id, completed_at FOR EACH ROW | `private.refresh_die_usage_from_job()` | refresh die usage from job |
| `refresh_production_billet_requirement` | BEFORE INSERT OR UPDATE OF order_id, planned_quantity_kg, extrusion_efficiency_percent FOR EACH ROW | `public.refresh_production_billet_requirement()` | refresh production billet requirement |
| `sync_production_finishing_route` | BEFORE INSERT OR UPDATE OF company_id, order_id, profile_id, source_line_id, finishing_type FOR EACH ROW | `public.sync_production_finishing_route()` | sync production finishing route |
| `validate_production_completion` | BEFORE INSERT OR UPDATE OF status, actual_quantity_kg FOR EACH ROW | `public.validate_production_completion()` | validate production completion |
| `validate_production_job_die` | BEFORE INSERT OR UPDATE OF die_id, profile_id, company_id FOR EACH ROW | `public.validate_production_job_die()` | validate production job die |
| `validate_production_job_references` | BEFORE INSERT OR UPDATE OF company_id, order_id, profile_id, die_id, machine_id FOR EACH ROW | `public.validate_production_job_references()` | validate production job references |
| `validate_production_start_resources` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `private.validate_production_start_resources()` | validate production start resources |
| `zy_customer_requirements` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_customer_step_requirements()` | zy customer requirements |
| `zy_fs_pin_production_drawing` | BEFORE INSERT OR UPDATE OF profile_id, status, drawing_revision, approved_drawing_revision_id FOR EACH ROW | `private.fs_pin_production_drawing()` | zy fs pin production drawing |
| `zz_ap2_on_job_completed` | AFTER UPDATE OF status FOR EACH ROW | `private.ap2_on_job_completed()` | zz ap2 on job completed |
| `zz_doc_gate` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.doc_gate_event()` | zz doc gate |
| `zz_doc_source_event` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.doc_source_event()` | zz doc source event |
| `zz_enforce_execution_window` | BEFORE UPDATE OF planned_date, shift FOR EACH ROW | `private.enforce_execution_window()` | zz enforce execution window |
| `zz_fs_job_line` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.fs_validate_job_line()` | zz fs job line |
| `zz_fs_job_line_projection` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_sync_job_line()` | zz fs job line projection |
| `zz_record_event_production_jobs` | AFTER UPDATE OF status FOR EACH ROW | `private.record_event_from_source()` | zz record event production jobs |
| `zzz_ap8_job_die` | AFTER INSERT OR UPDATE OF planned_date, die_id, status FOR EACH ROW | `private.ap8_job_die_trigger()` | zzz ap8 job die |
| `zzz_guard_closed_order` | BEFORE INSERT FOR EACH ROW | `private.guard_closed_order_activity()` | zzz guard closed order |
| `zzz_guard_olo_die_readiness` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `private.olo_guard_production_start()` | zzz guard olo die readiness |
| `zzz_guard_released_drawing` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_released_drawing()` | zzz guard released drawing |
| `zzz_guard_sample_approval` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_sample_approval()` | zzz guard sample approval |
| `zzz_olo_job_status_events` | AFTER UPDATE OF status FOR EACH ROW | `private.olo_after_job_start()` | zzz olo job status events |
| `zzz_olo_p5_jobs` | AFTER UPDATE OF status, actual_quantity_kg FOR EACH STATEMENT | `private.olo_after_quality_flow_change()` | zzz olo p5 jobs |
| `zzz_olo_p5_run_status` | AFTER UPDATE OF status FOR EACH ROW | `private.olo_after_run_status()` | zzz olo p5 run status |
| `zzz_olo_queue_jobs` | AFTER UPDATE OF status, die_id, machine_id, profile_id FOR EACH STATEMENT | `private.olo_after_change()` | zzz olo queue jobs |
| `zzz_reconcile_handoff_source` | AFTER UPDATE FOR EACH ROW | `private.trigger_handoff_reconciliation()` | zzz reconcile handoff source |
| `zzzz_olo_p8_jobs` | AFTER UPDATE OF status, die_id, machine_id FOR EACH STATEMENT | `private.olo_p8_after_change()` | zzzz olo p8 jobs |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | zzzzz fs domain events |

## quotes

32 triggers.

| Trigger | Timing and event | Function | Purpose |
| --- | --- | --- | --- |
| `a_guard_low_margin_quote_approval` | BEFORE UPDATE OF status FOR EACH ROW | `private.guard_low_margin_quote_approval()` | a guard low margin quote approval |
| `a_guard_quote_header_cost_writes` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_quote_header_cost_writes()` | a guard quote header cost writes |
| `a_trade_guard_onboarding` | BEFORE INSERT FOR EACH ROW | `private.trade_guard_onboarding()` | a trade guard onboarding |
| `aa_assign_business_number` | BEFORE INSERT FOR EACH ROW | `private.assign_business_number()` | aa assign business number |
| `aa_lock_business_number` | BEFORE UPDATE OF quote_number FOR EACH ROW | `private.assign_business_number()` | aa lock business number |
| `assign_current_dealer_to_quote_trigger` | BEFORE INSERT OR UPDATE FOR EACH ROW | `public.assign_current_dealer_to_quote()` | assign current dealer to quote trigger |
| `audit_10_core_history` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_record_core_history()` | Records both the lightweight and detailed audit for each core workflow write. |
| `audit_quotes_delete` | AFTER DELETE FOR EACH ROW | `public.log_sensitive_delete_action()` | audit quotes delete |
| `audit_quotes_soft_delete` | AFTER UPDATE OF deleted_at FOR EACH ROW | `public.log_sensitive_delete_action()` | audit quotes soft delete |
| `b_ap5_guard_price_floor` | BEFORE UPDATE OF status FOR EACH ROW | `private.ap5_guard_price_floor()` | b ap5 guard price floor |
| `b_guard_quote_relationship_writes` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.guard_quote_relationship_writes()` | b guard quote relationship writes |
| `derive_quote_header_financials` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.derive_quote_header_financials()` | derive quote header financials |
| `enforce_quote_status_transition` | BEFORE UPDATE OF status FOR EACH ROW | `private.enforce_quote_status_transition()` | enforce quote status transition |
| `fs_preserve_business_history` | BEFORE DELETE FOR EACH ROW | `private.fs_refuse_business_delete()` | fs preserve business history |
| `fs_sync_search_index` | AFTER INSERT OR DELETE OR UPDATE FOR EACH ROW | `private.fs_sync_search_index()` | fs sync search index |
| `quote_preparation_stage_guard` | BEFORE INSERT OR UPDATE OF status FOR EACH ROW | `private.guard_quote_preparation_stage()` | quote preparation stage guard |
| `sales_quote_opportunity_customer` | BEFORE INSERT OR UPDATE OF opportunity_id, customer_id FOR EACH ROW | `private.guard_sales_quote_opportunity()` | sales quote opportunity customer |
| `set_quotes_updated_at` | BEFORE UPDATE FOR EACH ROW | `public.set_updated_at()` | set quotes updated at |
| `z_capture_quote_party_issue` | BEFORE UPDATE OF status FOR EACH ROW | `private.capture_quote_party_issue()` | z capture quote party issue |
| `z_sales_quote_release` | BEFORE UPDATE FOR EACH ROW | `private.guard_sales_quote_release()` | z sales quote release |
| `zz_ap3_condition_quotes` | AFTER UPDATE OF status, valid_until FOR EACH ROW | `private.ap3_on_condition_event()` | zz ap3 condition quotes |
| `zz_ap5_quote_followups` | AFTER UPDATE OF status, valid_until FOR EACH ROW | `private.ap5_on_quote_status()` | zz ap5 quote followups |
| `zz_bind_rates_on_quote_approval` | AFTER UPDATE FOR EACH ROW | `private.bind_rates_on_quote_approval()` | zz bind rates on quote approval |
| `zz_dealer_configurator_quote_scope` | BEFORE INSERT FOR EACH ROW | `private.dealer_configurator_quote_scope()` | zz dealer configurator quote scope |
| `zz_fs_authority_quote` | BEFORE UPDATE OF status FOR EACH ROW | `private.authority_quote_guard()` | zz fs authority quote |
| `zz_p11_authority_discount` | BEFORE UPDATE FOR EACH ROW | `private.p11_discount_guard()` | zz p11 authority discount |
| `zz_reconcile_draft_quote_tax` | BEFORE UPDATE OF subtotal, gst_percent, gst_amount, grand_total FOR EACH ROW | `private.reconcile_draft_quote_tax()` | zz reconcile draft quote tax |
| `zz_record_event_quotes` | AFTER UPDATE OF status FOR EACH ROW | `private.record_event_from_source()` | zz record event quotes |
| `zz_require_complete_quote_costing` | BEFORE INSERT OR UPDATE FOR EACH ROW | `private.require_complete_quote_costing()` | zz require complete quote costing |
| `zz_sales_quote_opportunity` | AFTER INSERT OR UPDATE OF status, revision_number, total_before_gst, opportunity_id, deleted_at FOR EACH ROW | `private.sales_opportunity_event()` | zz sales quote opportunity |
| `zzz_olo_p8_quote_accepted` | AFTER UPDATE OF status FOR EACH ROW | `private.olo_p8_after_quote()` | zzz olo p8 quote accepted |
| `zzzzz_fs_domain_events` | AFTER INSERT OR UPDATE FOR EACH ROW | `private.fs_event_from_source()` | zzzzz fs domain events |
