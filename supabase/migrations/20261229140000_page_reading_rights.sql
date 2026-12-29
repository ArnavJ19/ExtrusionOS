-- Six pages asked for columns that signed-in staff could not read. The API refuses the whole query then, so:
--   * the paper job card of a production job could not be printed at all;
--   * Settings left out the delivery tolerance and the metal receipt limits;
--   * an NCR showed no next step and kept its case form closed;
--   * the competency form offered no operating procedure;
--   * an invoice did not show which packed bundles its lines cover;
--   * a production job did not show its packed bundles per order line.
-- Only those columns are opened. The row policies stay as they are and still decide which roles see a row (invoice lines:
-- owner, admin and accounts; NCRs: quality, plant managers, owner and admin). Prices, costs and margins stay closed.
-- maintenance_cost_settings (the labour rate) stays closed to everyone by the owner's decision of 29 December 2026.
begin;
grant select (pieces_per_bundle, kg_per_bundle) on public.production_jobs to authenticated;
grant select (delivery_completion_tolerance_percent, metal_receipt_max_kg, metal_receipt_weighbridge_threshold_kg) on public.company_settings to authenticated;
grant select (id, company_id, status) on public.quality_ncrs to authenticated;
grant select (id, company_id, title, revision, is_active) on public.operating_procedures to authenticated;
grant select (line_kind, packing_list_item_id, packing_dispatch_id) on public.invoice_items to authenticated;
grant select (order_item_id, production_job_id) on public.packing_list_items to authenticated;
commit;
