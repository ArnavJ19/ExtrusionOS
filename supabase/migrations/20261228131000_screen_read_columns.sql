-- Several screens read a few plain columns that were never granted to signed-in staff, so the read was refused
-- and the screen showed an error or silently lost a section. Each grant below names only the columns a screen uses.
-- Row access is unchanged: the existing company and role policies still decide which rows are visible.
-- No price, cost or margin column is granted.
begin;

grant select (id, company_id, status) on public.quality_ncrs to authenticated;
grant select (id, company_id, status, due_at, retest_of, retest_reason) on public.qc_sample_requirements to authenticated;
grant select (id, company_id, requirement_id, outcome) on public.qc_sample_results to authenticated;
grant select (id, company_id, title, revision, is_active) on public.operating_procedures to authenticated;
grant select (delivery_completion_tolerance_percent, metal_receipt_max_kg, metal_receipt_weighbridge_threshold_kg)
  on public.company_settings to authenticated;
grant select (packing_list_item_id, packing_dispatch_id) on public.invoice_items to authenticated;
grant select (order_item_id, production_job_id) on public.packing_list_items to authenticated;
grant select (pieces_per_bundle, kg_per_bundle) on public.production_jobs to authenticated;

-- The labour rate had row security but no policy, so nobody could read it back. Owner and admin only.
drop policy if exists maintenance_cost_settings_owner_read on public.maintenance_cost_settings;
create policy maintenance_cost_settings_owner_read on public.maintenance_cost_settings for select to authenticated
  using (company_id = (select public.get_current_user_company_id())
    and (select public.get_current_user_role()) in ('owner', 'admin'));
grant select (company_id, labour_rate_per_hour) on public.maintenance_cost_settings to authenticated;

commit;
