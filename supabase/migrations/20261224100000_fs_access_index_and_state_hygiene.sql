-- FS-103 and FS-104. Overlapping access policies, duplicate indexes and unconstrained states.
begin;
set local lock_timeout = '10s';
set local search_path = pg_catalog;

-- 1. One permissive policy per table and action. Each new rule is the union of the rules it replaces,
--    except on dealer_order_status_history, where a broad policy had defeated the scoped one.
-- ai_interactions
drop policy if exists "ai interactions tenant delete admin" on public.ai_interactions;
drop policy if exists "ai interactions tenant insert" on public.ai_interactions;
drop policy if exists "ai interactions tenant read" on public.ai_interactions;
drop policy if exists ai_interactions_sales_insert on public.ai_interactions;
drop policy if exists ai_interactions_sales_read on public.ai_interactions;
create policy fs103_read on public.ai_interactions for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.ai_interactions for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin()))));
create policy fs103_insert on public.ai_interactions for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or (((company_id = (select public.get_current_user_company_id())) AND (user_id = (select auth.uid())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))));
-- companies
drop policy if exists "companies insert authenticated" on public.companies;
drop policy if exists "companies select own" on public.companies;
drop policy if exists "companies tenant read" on public.companies;
drop policy if exists "companies update own admin" on public.companies;
create policy fs103_update on public.companies for update to authenticated
  using ((((id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check (((id = (select public.get_current_user_company_id()))));
create policy fs103_read on public.companies for select to authenticated
  using ((((id = (select public.get_current_user_company_id())) OR (created_by = (select auth.uid()))))
    or ((id = (select public.get_current_user_company_id()))));
create policy fs103_insert on public.companies for insert to authenticated
  with check (((((select auth.uid()) IS NOT NULL) AND (created_by = (select auth.uid())))));
-- compliance_audit_records
drop policy if exists compliance_audit_records_quality_read on public.compliance_audit_records;
drop policy if exists fs_compliance_audit_read on public.compliance_audit_records;
create policy fs103_read on public.compliance_audit_records for select to authenticated
  using ((((company_id = (select private.get_current_user_company_id())) AND ((select private.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'quality'::text]))))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'quality'::text])))));
-- dealer_order_status_history
-- Two company-wide policies overrode the dealer-scoped ones, so one dealer's sign-in could read and
-- add another dealer's status history. Only the scoped rules are kept.
drop policy if exists "dealer order status history tenant insert" on public.dealer_order_status_history;
drop policy if exists "dealer order status history tenant read" on public.dealer_order_status_history;
drop policy if exists "dealer status history insert" on public.dealer_order_status_history;
drop policy if exists "dealer status history read" on public.dealer_order_status_history;
create policy fs103_read on public.dealer_order_status_history for select to authenticated
  using (exists (select 1 from public.dealer_orders o
    where o.id = dealer_order_status_history.dealer_order_id and o.company_id = (select public.get_current_user_company_id())
      and case when (select public.get_current_user_dealer_id()) is not null
        then o.dealer_id = (select public.get_current_user_dealer_id())
        else (select public.current_user_has_permission('view_orders')) end));
create policy fs103_insert on public.dealer_order_status_history for insert to authenticated
  with check (company_id = (select public.get_current_user_company_id())
    and (select public.get_current_user_dealer_id()) is null and (select public.current_user_has_permission('edit_orders')));
-- dealers
drop policy if exists "dealers tenant manage" on public.dealers;
drop policy if exists "dealers tenant read" on public.dealers;
create policy fs103_update on public.dealers for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin()))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin()))));
create policy fs103_read on public.dealers for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin())))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.current_user_has_permission('manage_users'::text)) OR ((select public.get_current_user_dealer_id()) IS NULL) OR (id = (select public.get_current_user_dealer_id()))))));
create policy fs103_delete on public.dealers for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin()))));
create policy fs103_insert on public.dealers for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin()))));
-- die_nitriding_history
drop policy if exists "die nitriding role write" on public.die_nitriding_history;
drop policy if exists "die nitriding tenant read" on public.die_nitriding_history;
create policy fs103_update on public.die_nitriding_history for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text])))));
create policy fs103_read on public.die_nitriding_history for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.die_nitriding_history for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text])))));
create policy fs103_insert on public.die_nitriding_history for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text])))));
-- dispatches
drop policy if exists "dispatch tenant delete" on public.dispatches;
drop policy if exists "dispatch tenant insert" on public.dispatches;
drop policy if exists "dispatch tenant read" on public.dispatches;
drop policy if exists "dispatch tenant update" on public.dispatches;
drop policy if exists "dispatches tenant read" on public.dispatches;
create policy fs103_update on public.dispatches for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'factory_manager'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text])))))
  with check (((company_id = (select public.get_current_user_company_id()))));
create policy fs103_read on public.dispatches for select to authenticated
  using (((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.dispatches for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin()))));
create policy fs103_insert on public.dispatches for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'factory_manager'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text])))));
-- inventory_discrepancies
drop policy if exists "discrepancies tenant manage" on public.inventory_discrepancies;
drop policy if exists "discrepancies tenant read" on public.inventory_discrepancies;
create policy fs103_update on public.inventory_discrepancies for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND (select public.current_user_has_permission('approve_inventory_adjustments'::text)))))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND (select public.current_user_has_permission('approve_inventory_adjustments'::text)))))));
create policy fs103_read on public.inventory_discrepancies for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND (select public.current_user_has_permission('approve_inventory_adjustments'::text))))))
    or (((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND (select public.current_user_has_permission('view_dealer_inventory'::text)))))));
create policy fs103_delete on public.inventory_discrepancies for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND (select public.current_user_has_permission('approve_inventory_adjustments'::text)))))));
create policy fs103_insert on public.inventory_discrepancies for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND (select public.current_user_has_permission('approve_inventory_adjustments'::text)))))));
-- inventory_locations
drop policy if exists "inventory locations tenant manage" on public.inventory_locations;
drop policy if exists "inventory locations tenant read" on public.inventory_locations;
create policy fs103_update on public.inventory_locations for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('edit_inventory'::text)))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('edit_inventory'::text)))));
create policy fs103_read on public.inventory_locations for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('edit_inventory'::text))))
    or (((company_id = (select public.get_current_user_company_id())) AND ((dealer_id IS NULL) OR (dealer_id = (select public.get_current_user_dealer_id())) OR (select public.current_user_has_permission('view_dealer_inventory'::text))))));
create policy fs103_delete on public.inventory_locations for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('edit_inventory'::text)))));
create policy fs103_insert on public.inventory_locations for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('edit_inventory'::text)))));
-- invitations
drop policy if exists "invitations tenant manage" on public.invitations;
drop policy if exists "invitations tenant read" on public.invitations;
create policy fs103_update on public.invitations for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_users'::text)))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_users'::text)))));
create policy fs103_read on public.invitations for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_users'::text)))));
create policy fs103_delete on public.invitations for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_users'::text)))));
create policy fs103_insert on public.invitations for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_users'::text)))));
-- login_events
drop policy if exists login_events_admin_read on public.login_events;
drop policy if exists login_events_self_insert on public.login_events;
drop policy if exists login_events_tenant_insert_self on public.login_events;
drop policy if exists login_events_tenant_read_admin on public.login_events;
create policy fs103_read on public.login_events for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin())))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.login_events for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (user_id = (select auth.uid())) AND ((select public.get_current_user_role()) IS NOT NULL)))
    or (((company_id = (select public.get_current_user_company_id())) AND (user_id = (select auth.uid())))));
-- message_campaigns
drop policy if exists "Admins can manage message campaigns" on public.message_campaigns;
drop policy if exists "Users can view message campaigns for their company" on public.message_campaigns;
create policy fs103_update on public.message_campaigns for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.message_campaigns for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.message_campaigns for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_insert on public.message_campaigns for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
-- pcda_master_alloy_standards
drop policy if exists pcda_master_alloy_standards_admin_delete on public.pcda_master_alloy_standards;
drop policy if exists pcda_master_alloy_standards_admin_insert on public.pcda_master_alloy_standards;
drop policy if exists pcda_master_alloy_standards_admin_update on public.pcda_master_alloy_standards;
drop policy if exists pcda_master_alloy_standards_internal_read on public.pcda_master_alloy_standards;
drop policy if exists pcda_master_alloy_standards_tenant_read on public.pcda_master_alloy_standards;
create policy fs103_update on public.pcda_master_alloy_standards for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_alloy_standards for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_alloy_standards for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_alloy_standards for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_alloys
drop policy if exists pcda_master_alloys_admin_delete on public.pcda_master_alloys;
drop policy if exists pcda_master_alloys_admin_insert on public.pcda_master_alloys;
drop policy if exists pcda_master_alloys_admin_update on public.pcda_master_alloys;
drop policy if exists pcda_master_alloys_internal_read on public.pcda_master_alloys;
drop policy if exists pcda_master_alloys_tenant_read on public.pcda_master_alloys;
create policy fs103_update on public.pcda_master_alloys for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_alloys for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_alloys for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_alloys for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_compliance_types
drop policy if exists pcda_master_compliance_types_admin_delete on public.pcda_master_compliance_types;
drop policy if exists pcda_master_compliance_types_admin_insert on public.pcda_master_compliance_types;
drop policy if exists pcda_master_compliance_types_admin_update on public.pcda_master_compliance_types;
drop policy if exists pcda_master_compliance_types_internal_read on public.pcda_master_compliance_types;
drop policy if exists pcda_master_compliance_types_tenant_read on public.pcda_master_compliance_types;
create policy fs103_update on public.pcda_master_compliance_types for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_compliance_types for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_compliance_types for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_compliance_types for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_cost_components
drop policy if exists pcda_master_cost_components_admin_delete on public.pcda_master_cost_components;
drop policy if exists pcda_master_cost_components_admin_insert on public.pcda_master_cost_components;
drop policy if exists pcda_master_cost_components_admin_update on public.pcda_master_cost_components;
drop policy if exists pcda_master_cost_components_internal_read on public.pcda_master_cost_components;
drop policy if exists pcda_master_cost_components_tenant_read on public.pcda_master_cost_components;
create policy fs103_update on public.pcda_master_cost_components for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_cost_components for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_cost_components for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_cost_components for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_defect_types
drop policy if exists pcda_master_defect_types_admin_delete on public.pcda_master_defect_types;
drop policy if exists pcda_master_defect_types_admin_insert on public.pcda_master_defect_types;
drop policy if exists pcda_master_defect_types_admin_update on public.pcda_master_defect_types;
drop policy if exists pcda_master_defect_types_internal_read on public.pcda_master_defect_types;
drop policy if exists pcda_master_defect_types_tenant_read on public.pcda_master_defect_types;
create policy fs103_update on public.pcda_master_defect_types for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_defect_types for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_defect_types for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_defect_types for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_die_types
drop policy if exists pcda_master_die_types_admin_delete on public.pcda_master_die_types;
drop policy if exists pcda_master_die_types_admin_insert on public.pcda_master_die_types;
drop policy if exists pcda_master_die_types_admin_update on public.pcda_master_die_types;
drop policy if exists pcda_master_die_types_internal_read on public.pcda_master_die_types;
drop policy if exists pcda_master_die_types_tenant_read on public.pcda_master_die_types;
create policy fs103_update on public.pcda_master_die_types for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_die_types for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_die_types for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_die_types for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_document_types
drop policy if exists pcda_master_document_types_admin_delete on public.pcda_master_document_types;
drop policy if exists pcda_master_document_types_admin_insert on public.pcda_master_document_types;
drop policy if exists pcda_master_document_types_admin_update on public.pcda_master_document_types;
drop policy if exists pcda_master_document_types_internal_read on public.pcda_master_document_types;
drop policy if exists pcda_master_document_types_tenant_read on public.pcda_master_document_types;
create policy fs103_update on public.pcda_master_document_types for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_document_types for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_document_types for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_document_types for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_finish_types
drop policy if exists pcda_master_finish_types_admin_delete on public.pcda_master_finish_types;
drop policy if exists pcda_master_finish_types_admin_insert on public.pcda_master_finish_types;
drop policy if exists pcda_master_finish_types_admin_update on public.pcda_master_finish_types;
drop policy if exists pcda_master_finish_types_internal_read on public.pcda_master_finish_types;
drop policy if exists pcda_master_finish_types_tenant_read on public.pcda_master_finish_types;
create policy fs103_update on public.pcda_master_finish_types for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_finish_types for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_finish_types for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_finish_types for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_machine_types
drop policy if exists pcda_master_machine_types_admin_delete on public.pcda_master_machine_types;
drop policy if exists pcda_master_machine_types_admin_insert on public.pcda_master_machine_types;
drop policy if exists pcda_master_machine_types_admin_update on public.pcda_master_machine_types;
drop policy if exists pcda_master_machine_types_internal_read on public.pcda_master_machine_types;
drop policy if exists pcda_master_machine_types_tenant_read on public.pcda_master_machine_types;
create policy fs103_update on public.pcda_master_machine_types for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_machine_types for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_machine_types for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_machine_types for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_packing_modes
drop policy if exists pcda_master_packing_modes_admin_delete on public.pcda_master_packing_modes;
drop policy if exists pcda_master_packing_modes_admin_insert on public.pcda_master_packing_modes;
drop policy if exists pcda_master_packing_modes_admin_update on public.pcda_master_packing_modes;
drop policy if exists pcda_master_packing_modes_internal_read on public.pcda_master_packing_modes;
drop policy if exists pcda_master_packing_modes_tenant_read on public.pcda_master_packing_modes;
create policy fs103_update on public.pcda_master_packing_modes for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_packing_modes for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_packing_modes for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_packing_modes for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_production_stages
drop policy if exists pcda_master_production_stages_admin_delete on public.pcda_master_production_stages;
drop policy if exists pcda_master_production_stages_admin_insert on public.pcda_master_production_stages;
drop policy if exists pcda_master_production_stages_admin_update on public.pcda_master_production_stages;
drop policy if exists pcda_master_production_stages_internal_read on public.pcda_master_production_stages;
drop policy if exists pcda_master_production_stages_tenant_read on public.pcda_master_production_stages;
create policy fs103_update on public.pcda_master_production_stages for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_production_stages for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_production_stages for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_production_stages for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_profile_categories
drop policy if exists pcda_master_profile_categories_admin_delete on public.pcda_master_profile_categories;
drop policy if exists pcda_master_profile_categories_admin_insert on public.pcda_master_profile_categories;
drop policy if exists pcda_master_profile_categories_admin_update on public.pcda_master_profile_categories;
drop policy if exists pcda_master_profile_categories_internal_read on public.pcda_master_profile_categories;
drop policy if exists pcda_master_profile_categories_tenant_read on public.pcda_master_profile_categories;
create policy fs103_update on public.pcda_master_profile_categories for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_profile_categories for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_profile_categories for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_profile_categories for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_qty_methods
drop policy if exists pcda_master_qty_methods_admin_delete on public.pcda_master_qty_methods;
drop policy if exists pcda_master_qty_methods_admin_insert on public.pcda_master_qty_methods;
drop policy if exists pcda_master_qty_methods_admin_update on public.pcda_master_qty_methods;
drop policy if exists pcda_master_qty_methods_internal_read on public.pcda_master_qty_methods;
drop policy if exists pcda_master_qty_methods_tenant_read on public.pcda_master_qty_methods;
create policy fs103_update on public.pcda_master_qty_methods for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_qty_methods for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_qty_methods for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_qty_methods for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_quality_parameters
drop policy if exists pcda_master_quality_parameters_admin_delete on public.pcda_master_quality_parameters;
drop policy if exists pcda_master_quality_parameters_admin_insert on public.pcda_master_quality_parameters;
drop policy if exists pcda_master_quality_parameters_admin_update on public.pcda_master_quality_parameters;
drop policy if exists pcda_master_quality_parameters_internal_read on public.pcda_master_quality_parameters;
drop policy if exists pcda_master_quality_parameters_tenant_read on public.pcda_master_quality_parameters;
create policy fs103_update on public.pcda_master_quality_parameters for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_quality_parameters for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_quality_parameters for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_quality_parameters for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_surface_treatments
drop policy if exists pcda_master_surface_treatments_admin_delete on public.pcda_master_surface_treatments;
drop policy if exists pcda_master_surface_treatments_admin_insert on public.pcda_master_surface_treatments;
drop policy if exists pcda_master_surface_treatments_admin_update on public.pcda_master_surface_treatments;
drop policy if exists pcda_master_surface_treatments_internal_read on public.pcda_master_surface_treatments;
drop policy if exists pcda_master_surface_treatments_tenant_read on public.pcda_master_surface_treatments;
create policy fs103_update on public.pcda_master_surface_treatments for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_surface_treatments for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_surface_treatments for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_surface_treatments for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_tempers
drop policy if exists pcda_master_tempers_admin_delete on public.pcda_master_tempers;
drop policy if exists pcda_master_tempers_admin_insert on public.pcda_master_tempers;
drop policy if exists pcda_master_tempers_admin_update on public.pcda_master_tempers;
drop policy if exists pcda_master_tempers_internal_read on public.pcda_master_tempers;
drop policy if exists pcda_master_tempers_tenant_read on public.pcda_master_tempers;
create policy fs103_update on public.pcda_master_tempers for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_tempers for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_tempers for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_tempers for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- pcda_master_uoms
drop policy if exists pcda_master_uoms_admin_delete on public.pcda_master_uoms;
drop policy if exists pcda_master_uoms_admin_insert on public.pcda_master_uoms;
drop policy if exists pcda_master_uoms_admin_update on public.pcda_master_uoms;
drop policy if exists pcda_master_uoms_internal_read on public.pcda_master_uoms;
drop policy if exists pcda_master_uoms_tenant_read on public.pcda_master_uoms;
create policy fs103_update on public.pcda_master_uoms for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.pcda_master_uoms for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'factory_manager'::text, 'production_manager'::text, 'production'::text, 'inventory_manager'::text, 'dispatch_manager'::text, 'dispatch'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.pcda_master_uoms for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.pcda_master_uoms for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- portal_users
drop policy if exists "Internal admins can manage portal users" on public.portal_users;
drop policy if exists "Internal users can view portal users" on public.portal_users;
drop policy if exists "Portal users can view their own org" on public.portal_users;
create policy fs103_update on public.portal_users for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.portal_users for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text]))))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) IS NOT NULL)))
    or ((customer_id = ( SELECT portal_users_1.customer_id
   FROM public.portal_users portal_users_1
  WHERE (portal_users_1.id = (select auth.uid()))))));
create policy fs103_delete on public.portal_users for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_insert on public.portal_users for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
-- profile_defect_rules
drop policy if exists "profile defect rules admin write" on public.profile_defect_rules;
drop policy if exists "profile defect rules tenant read" on public.profile_defect_rules;
create policy fs103_update on public.profile_defect_rules for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_read on public.profile_defect_rules for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.profile_defect_rules for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.profile_defect_rules for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
-- profile_optimization_runs
drop policy if exists accounts_costing_read on public.profile_optimization_runs;
drop policy if exists astra_delete on public.profile_optimization_runs;
drop policy if exists astra_insert on public.profile_optimization_runs;
drop policy if exists astra_read on public.profile_optimization_runs;
drop policy if exists astra_update on public.profile_optimization_runs;
create policy fs103_update on public.profile_optimization_runs for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.profile_optimization_runs for select to authenticated
  using (((((select auth.uid()) IS NOT NULL) AND (company_id = (select private.get_current_user_company_id())) AND ((select private.get_current_user_role()) = 'accounts'::text)))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'production_manager'::text, 'production'::text, 'factory_manager'::text, 'inventory_manager'::text, 'viewer'::text])))));
create policy fs103_delete on public.profile_optimization_runs for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.profile_optimization_runs for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
-- quote_requests
drop policy if exists quote_requests_admin_delete on public.quote_requests;
drop policy if exists quote_requests_internal_insert on public.quote_requests;
drop policy if exists quote_requests_internal_read on public.quote_requests;
drop policy if exists quote_requests_internal_update on public.quote_requests;
drop policy if exists quote_requests_portal_insert on public.quote_requests;
drop policy if exists quote_requests_portal_read on public.quote_requests;
create policy fs103_update on public.quote_requests for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))));
create policy fs103_read on public.quote_requests for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or (public.current_portal_user_owns(company_id, customer_id)));
create policy fs103_delete on public.quote_requests for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.quote_requests for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or (((portal_user_id = (select auth.uid())) AND public.current_portal_user_owns(company_id, customer_id))));
-- quote_suggestions
drop policy if exists "quote suggestions tenant delete admin" on public.quote_suggestions;
drop policy if exists "quote suggestions tenant insert" on public.quote_suggestions;
drop policy if exists "quote suggestions tenant read" on public.quote_suggestions;
drop policy if exists "quote suggestions tenant update" on public.quote_suggestions;
drop policy if exists quote_suggestions_admin_delete on public.quote_suggestions;
drop policy if exists quote_suggestions_sales_insert on public.quote_suggestions;
drop policy if exists quote_suggestions_sales_read on public.quote_suggestions;
drop policy if exists quote_suggestions_sales_update on public.quote_suggestions;
create policy fs103_update on public.quote_suggestions for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_read on public.quote_suggestions for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.quote_suggestions for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin())))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.quote_suggestions for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or (((company_id = (select public.get_current_user_company_id())) AND (suggested_by = (select auth.uid())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))));
-- role_permissions
drop policy if exists "role permissions tenant manage" on public.role_permissions;
drop policy if exists "role permissions tenant read" on public.role_permissions;
create policy fs103_update on public.role_permissions for update to authenticated
  using (((EXISTS ( SELECT 1
   FROM public.roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))))))
  with check (((EXISTS ( SELECT 1
   FROM public.roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))))));
create policy fs103_read on public.role_permissions for select to authenticated
  using (((EXISTS ( SELECT 1
   FROM public.roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text)))))
    or ((EXISTS ( SELECT 1
   FROM public.roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.company_id = (select public.get_current_user_company_id())))))));
create policy fs103_delete on public.role_permissions for delete to authenticated
  using (((EXISTS ( SELECT 1
   FROM public.roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))))));
create policy fs103_insert on public.role_permissions for insert to authenticated
  with check (((EXISTS ( SELECT 1
   FROM public.roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))))));
-- roles
drop policy if exists "roles tenant manage" on public.roles;
drop policy if exists "roles tenant read" on public.roles;
create policy fs103_update on public.roles for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
create policy fs103_read on public.roles for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text)))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.roles for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
create policy fs103_insert on public.roles for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
-- sensitive_action_logs
drop policy if exists sensitive_action_logs_admin_insert on public.sensitive_action_logs;
drop policy if exists sensitive_action_logs_admin_read on public.sensitive_action_logs;
drop policy if exists sensitive_action_logs_self_insert on public.sensitive_action_logs;
drop policy if exists sensitive_action_logs_tenant_insert_self on public.sensitive_action_logs;
drop policy if exists sensitive_action_logs_tenant_read_admin on public.sensitive_action_logs;
create policy fs103_read on public.sensitive_action_logs for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin())))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.sensitive_action_logs for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.is_owner_or_admin())))
    or (((company_id = (select public.get_current_user_company_id())) AND (user_id = (select auth.uid())) AND (select public.is_owner_or_admin())))
    or (((company_id = (select public.get_current_user_company_id())) AND (user_id = (select auth.uid())) AND ((select public.get_current_user_role()) IS NOT NULL))));
-- shipment_items
drop policy if exists "shipment items tenant manage" on public.shipment_items;
drop policy if exists "shipment items tenant read" on public.shipment_items;
create policy fs103_update on public.shipment_items for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))));
create policy fs103_read on public.shipment_items for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text))))
    or ((EXISTS ( SELECT 1
   FROM public.shipments s
  WHERE ((s.id = shipment_items.shipment_id) AND (s.company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (s.dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND ((select public.current_user_has_permission('manage_shipments'::text)) OR (select public.current_user_has_permission('view_dealer_inventory'::text))))))))));
create policy fs103_delete on public.shipment_items for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))));
create policy fs103_insert on public.shipment_items for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))));
-- shipments
drop policy if exists "shipments tenant manage" on public.shipments;
drop policy if exists "shipments tenant read" on public.shipments;
create policy fs103_update on public.shipments for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))));
create policy fs103_read on public.shipments for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text))))
    or (((company_id = (select public.get_current_user_company_id())) AND ((((select public.get_current_user_dealer_id()) IS NOT NULL) AND (dealer_id = (select public.get_current_user_dealer_id()))) OR (((select public.get_current_user_dealer_id()) IS NULL) AND ((select public.current_user_has_permission('manage_shipments'::text)) OR (select public.current_user_has_permission('view_dealer_inventory'::text))))))));
create policy fs103_delete on public.shipments for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))));
create policy fs103_insert on public.shipments for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (select public.current_user_has_permission('manage_shipments'::text)))));
-- support_tickets
drop policy if exists support_tickets_admin_delete on public.support_tickets;
drop policy if exists support_tickets_internal_insert on public.support_tickets;
drop policy if exists support_tickets_internal_read on public.support_tickets;
drop policy if exists support_tickets_internal_update on public.support_tickets;
drop policy if exists support_tickets_portal_insert on public.support_tickets;
drop policy if exists support_tickets_portal_read on public.support_tickets;
create policy fs103_update on public.support_tickets for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text])))));
create policy fs103_read on public.support_tickets for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or (public.current_portal_user_owns(company_id, customer_id)));
create policy fs103_delete on public.support_tickets for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.support_tickets for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text]))))
    or (((portal_user_id = (select auth.uid())) AND public.current_portal_user_owns(company_id, customer_id))));
-- system_beading_cuts
drop policy if exists accounts_costing_read on public.system_beading_cuts;
drop policy if exists astra_delete on public.system_beading_cuts;
drop policy if exists astra_insert on public.system_beading_cuts;
drop policy if exists astra_read on public.system_beading_cuts;
drop policy if exists astra_update on public.system_beading_cuts;
create policy fs103_update on public.system_beading_cuts for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.system_beading_cuts for select to authenticated
  using (((((select auth.uid()) IS NOT NULL) AND (company_id = (select private.get_current_user_company_id())) AND ((select private.get_current_user_role()) = 'accounts'::text)))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'production_manager'::text, 'production'::text, 'factory_manager'::text, 'inventory_manager'::text, 'viewer'::text])))));
create policy fs103_delete on public.system_beading_cuts for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.system_beading_cuts for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
-- system_components
drop policy if exists "Admins can manage system components" on public.system_components;
drop policy if exists "Users can view system components for their company" on public.system_components;
create policy fs103_update on public.system_components for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.system_components for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.system_components for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_insert on public.system_components for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
-- system_profile_cuts
drop policy if exists accounts_costing_read on public.system_profile_cuts;
drop policy if exists astra_delete on public.system_profile_cuts;
drop policy if exists astra_insert on public.system_profile_cuts;
drop policy if exists astra_read on public.system_profile_cuts;
drop policy if exists astra_update on public.system_profile_cuts;
create policy fs103_update on public.system_profile_cuts for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.system_profile_cuts for select to authenticated
  using (((((select auth.uid()) IS NOT NULL) AND (company_id = (select private.get_current_user_company_id())) AND ((select private.get_current_user_role()) = 'accounts'::text)))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'production_manager'::text, 'production'::text, 'factory_manager'::text, 'inventory_manager'::text, 'viewer'::text])))));
create policy fs103_delete on public.system_profile_cuts for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.system_profile_cuts for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
-- system_profiles
drop policy if exists accounts_costing_read on public.system_profiles;
drop policy if exists astra_delete on public.system_profiles;
drop policy if exists astra_insert on public.system_profiles;
drop policy if exists astra_read on public.system_profiles;
drop policy if exists astra_update on public.system_profiles;
create policy fs103_update on public.system_profiles for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.system_profiles for select to authenticated
  using (((((select auth.uid()) IS NOT NULL) AND (company_id = (select private.get_current_user_company_id())) AND ((select private.get_current_user_role()) = 'accounts'::text)))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'production_manager'::text, 'production'::text, 'factory_manager'::text, 'inventory_manager'::text, 'viewer'::text])))));
create policy fs103_delete on public.system_profiles for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.system_profiles for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
-- system_series
drop policy if exists accounts_costing_read on public.system_series;
drop policy if exists astra_delete on public.system_series;
drop policy if exists astra_insert on public.system_series;
drop policy if exists astra_read on public.system_series;
drop policy if exists astra_update on public.system_series;
create policy fs103_update on public.system_series for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.system_series for select to authenticated
  using (((((select auth.uid()) IS NOT NULL) AND (company_id = (select private.get_current_user_company_id())) AND ((select private.get_current_user_role()) = 'accounts'::text)))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'production_manager'::text, 'production'::text, 'factory_manager'::text, 'inventory_manager'::text, 'viewer'::text])))));
create policy fs103_delete on public.system_series for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.system_series for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text])))));
-- technical_documents
drop policy if exists "dispatch documents insert" on public.technical_documents;
drop policy if exists "dispatch documents read" on public.technical_documents;
drop policy if exists technical_documents_admin_delete on public.technical_documents;
drop policy if exists technical_documents_internal_read on public.technical_documents;
drop policy if exists technical_documents_technical_insert on public.technical_documents;
drop policy if exists technical_documents_technical_update on public.technical_documents;
create policy fs103_update on public.technical_documents for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text, 'quality'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text, 'quality'::text])))));
create policy fs103_read on public.technical_documents for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'sales'::text, 'production_manager'::text, 'production'::text, 'accounts'::text, 'quality'::text, 'viewer'::text]))))
    or (((company_id = (select public.get_current_user_company_id())) AND (linked_entity_type = 'dispatch'::text) AND ((select public.get_current_user_role()) = ANY (ARRAY['dispatch_manager'::text, 'dispatch'::text])))));
create policy fs103_delete on public.technical_documents for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text])))));
create policy fs103_insert on public.technical_documents for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND (linked_entity_type = 'dispatch'::text) AND (document_type = 'proof_of_delivery'::text) AND (uploaded_by = (select auth.uid())) AND ((select public.get_current_user_role()) = ANY (ARRAY['dispatch_manager'::text, 'dispatch'::text]))))
    or (((company_id = (select public.get_current_user_company_id())) AND (uploaded_by = (select auth.uid())) AND ((select public.get_current_user_role()) = ANY (ARRAY['owner'::text, 'admin'::text, 'sales_manager'::text, 'production_manager'::text, 'quality'::text])))));
-- user_roles
drop policy if exists "user roles tenant manage" on public.user_roles;
drop policy if exists "user roles tenant read" on public.user_roles;
create policy fs103_update on public.user_roles for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
create policy fs103_read on public.user_roles for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.current_user_has_permission('manage_users'::text)) OR (user_id = (select auth.uid())))))
    or (((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
create policy fs103_delete on public.user_roles for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
create policy fs103_insert on public.user_roles for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = 'owner'::text))));
-- whatsapp_templates
drop policy if exists "Admins can manage whatsapp templates" on public.whatsapp_templates;
drop policy if exists "Users can view whatsapp templates for their company" on public.whatsapp_templates;
create policy fs103_update on public.whatsapp_templates for update to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))))
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_read on public.whatsapp_templates for select to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text]))))
    or ((company_id = (select public.get_current_user_company_id()))));
create policy fs103_delete on public.whatsapp_templates for delete to authenticated
  using ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));
create policy fs103_insert on public.whatsapp_templates for insert to authenticated
  with check ((((company_id = (select public.get_current_user_company_id())) AND ((select public.get_current_user_role()) = ANY (ARRAY['admin'::text, 'sales_manager'::text])))));

-- 2. Indexes with the same table, columns, order and condition as another. An index that a constraint
--    relies on stays.
do $indexes$
declare v_name text;
begin
  foreach v_name in array array[
    'public.fs_ledger_staff_company_key',
    'public.commercial_customer_tenant_key',
    'public.assurance_profile_tenant_key',
    'public.commercial_profile_tenant_key',
    'public.fs_trace_die_key',
    'public.assurance_order_tenant_key',
    'public.execution_order_tenant_key',
    'public.execution_dispatch_tenant_key',
    'public.fs_finishing_vendor_company_key',
    'private.fs_legacy_billet_company_key',
    'public.fs_trace_stock_key',
    'public.lifecycle_machine_tenant_key',
    'public.commercial_machine_tenant_key',
    'public.fs_trace_press_key',
    'public.execution_job_tenant_key',
    'public.fs_job_line_parent_key',
    'public.fs_ledger_finishing_company_key',
    'public.fs_finishing_job_company_key',
    'public.fs_trace_quality_key',
    'public.fs_trace_packing_dispatch_key',
    'public.commercial_invoice_tenant_key',
    'public.fs_recall_invoice_key',
    'public.fs_payments_company_key',
    'public.execution_task_tenant_key',
    'public.die_health_metrics_company_die_idx',
    'public.login_events_staff_recent_idx',
    'public.fs_recall_heat_key',
    'public.foundry_heat_company_id',
    'public.fs_trace_billet_key',
    'public.foundry_scrap_company_id',
    'public.fs_shade_document_company_key',
    'public.commercial_order_item_tenant_key',
    'public.fs_quality_credit_company_key',
    'public.foundry_chemistry_specification',
    'public.commercial_po_line_tenant_key',
    'public.commercial_receipt_line_tenant_key',
    'public.fs_quality_returns_company_key',
    'public.fs_shade_company_key',
    'public.fs_trace_line_production_jobs'
  ] loop
    if to_regclass(v_name) is not null and not exists (select 1 from pg_constraint where conindid = to_regclass(v_name)) then
      execute 'drop index ' || to_regclass(v_name)::text;
    end if;
  end loop;
end
$indexes$;

-- 3. States a column may hold. History and copied states use the list of the record they describe.
create table private.fs_state_lists (list_key text primary key, states text[] not null check (cardinality(states) > 0));
create table private.fs_state_columns (
  table_name text not null, column_name text not null, list_key text references private.fs_state_lists(list_key),
  free_text_reason text, primary key (table_name, column_name),
  check ((list_key is null) <> (free_text_reason is null))
);
revoke all on private.fs_state_lists, private.fs_state_columns from public, anon, authenticated;
comment on table private.fs_state_columns is 'FS-104: every text state column that has no check of its own at the time of writing, with its list or the reason it is free text.';
insert into private.fs_state_lists(list_key, states) values
  ('complaint', array['open','investigating','action','resolved','closed','rejected','withdrawn']),
  ('dealer', array['dealer_order_submitted','accepted_by_factory','rejected_by_factory','material_reserved','production_scheduled','in_production','production_completed','quality_check_pending','quality_check_passed','packed','dispatched','in_transit','delivered_to_dealer','pending_dealer_count','received_confirmed','discrepancy_reported','recount_requested','discrepancy_resolved','closed','cancelled']),
  ('development', array['enquiry','feasibility','die_quotation','die_ordered','die_received','trial','sample_submitted','customer_approval','released','dropped']),
  ('preparation', array['required','checked','blocked','under_preparation','prepared','preheat_scheduled','preheating','ready','issued','returned','cancelled']),
  ('die', array['design','ordered','received','under_trial','approved','active','under_correction','under_maintenance','blocked','retired','scrapped','trial','correction','nitriding','inactive','dead']),
  ('dispatch', array['pending','dispatched','in_transit','delivered','delayed','damaged','returned']),
  ('finishing', array['not_required','planned','sent_to_vendor','in_process','received','rejected','completed']),
  ('machine', array['active','operational','idle','maintenance','breakdown','inactive']),
  ('metal', array['available','reserved','used','rejected','returned']),
  ('production', array['planned','ready','in_progress','completed','on_hold','cancelled']),
  ('order', array['order_confirmed','die_ready','billet_ready','billet_heating','extrusion_planned','extruded','stretching','cutting','aging','surface_treatment','finishing','packing','dispatched','delivered','payment_pending','closed','cancelled']),
  ('task', array['open','in_progress','completed','cancelled']),
  ('expensepay', array['unpaid','partially_paid','paid','overdue','cancelled','reversed']),
  ('qc', array['released','on_hold','rejected','not_required']),
  ('wip', array['at_press','at_vendor','awaiting_finishing','awaiting_qc','awaiting_packing','on_hold']),
  ('handoff', array['pending','accepted','returned']),
  ('work', array['production','quality','packing','dispatch']),
  ('template', array['draft','pending_provider','approved','rejected']),
  ('payment', array['PENDING','PAID','PARTIALLY_PAID','FAILED','REFUNDED','CANCELLED']),
  ('drawing', array['Pending','Approved','Rejected']);
insert into private.fs_state_columns(table_name, column_name, list_key) values
  ('customer_complaint_events', 'from_status', 'complaint'),
  ('customer_complaint_events', 'to_status', 'complaint'),
  ('dealer_order_status_history', 'previous_status', 'dealer'),
  ('dealer_order_status_history', 'new_status', 'dealer'),
  ('development_events', 'from_stage', 'development'),
  ('development_events', 'to_stage', 'development'),
  ('die_preparation_events', 'from_status', 'preparation'),
  ('die_preparation_events', 'to_status', 'preparation'),
  ('die_status_events', 'previous_status', 'die'),
  ('die_status_events', 'new_status', 'die'),
  ('dispatch_status_history', 'from_status', 'dispatch'),
  ('dispatch_status_history', 'to_status', 'dispatch'),
  ('finishing_status_history', 'from_status', 'finishing'),
  ('finishing_status_history', 'to_status', 'finishing'),
  ('foundry_aluminium_scrap', 'payment_status', 'expensepay'),
  ('foundry_external_aluminium_sources', 'payment_status', 'expensepay'),
  ('outsourced_billet_batches', 'payment_status', 'expensepay'),
  ('handoff_source_reconciliations', 'acceptance_state', 'handoff'),
  ('handoff_source_reconciliations', 'task_status', 'task'),
  ('machine_service_signoffs', 'from_status', 'machine'),
  ('machine_service_signoffs', 'to_status', 'machine'),
  ('metal_source_dispositions', 'from_status', 'metal'),
  ('metal_source_dispositions', 'to_status', 'metal'),
  ('order_closures', 'previous_stage', 'order'),
  ('order_stage_history', 'stage', 'order'),
  ('order_route_deviations', 'stage', 'order'),
  ('order_requirement_acknowledgements', 'work_stage', 'work'),
  ('packing_list_items', 'drawing_approval_status', 'drawing'),
  ('payments', 'payment_status', 'payment'),
  ('production_job_status_history', 'previous_status', 'production'),
  ('production_job_status_history', 'new_status', 'production'),
  ('source_change_reviews', 'previous_task_status', 'task'),
  ('trace_holds', 'previous_qc_status', 'qc'),
  ('whatsapp_templates', 'approval_status', 'template'),
  ('wip_release_decisions', 'stage', 'wip');
insert into private.fs_state_columns(table_name, column_name, free_text_reason) values
  ('branches', 'state', 'Postal address'),
  ('companies', 'state', 'Postal address'),
  ('customers', 'state', 'Postal address'),
  ('dealers', 'state', 'Postal address'),
  ('leads', 'state', 'Postal address'),
  ('vendors', 'state', 'Postal address'),
  ('freight_decisions', 'destination_state', 'Postal address'),
  ('invoice_supply_derivations', 'chosen_state', 'GST state of supply, checked by the derivation'),
  ('invoice_supply_derivations', 'derived_state', 'GST state of supply, checked by the derivation'),
  ('invoice_supply_overrides', 'derived_state', 'GST state of supply, checked by the derivation'),
  ('dies', 'heat_treatment_status', 'Supplier wording from the die certificate'),
  ('outbound_messages', 'provider_status', 'Raw status text returned by the message provider'),
  ('tds_statement_lines', 'booking_status', 'Raw booking code from the imported tax statement'),
  ('profile_defect_rules', 'process_stage', 'Free-text stage name on the profile''s quality plan'),
  ('profile_quality_plans', 'inspection_stage', 'Free-text stage name on the profile''s quality plan'),
  ('search_index', 'status', 'Copied from the indexed record, which owns the rule'),
  ('sop_recovery_notes', 'source_state', 'Copied from the linked record, which owns the rule'),
  ('sop_step_events', 'source_state', 'Copied from the linked record, which owns the rule');

do $states$
declare r record; v_constraint text;
begin
  for r in select c.*, l.states from private.fs_state_columns c join private.fs_state_lists l using (list_key) loop
    v_constraint := left('fs104_' || r.table_name || '_' || r.column_name, 63);
    execute format('alter table public.%I add constraint %I check (%I is null or %I = any (%L::text[])) not valid',
      r.table_name, v_constraint, r.column_name, r.column_name, r.states);
    begin
      execute format('alter table public.%I validate constraint %I', r.table_name, v_constraint);
    exception when check_violation then
      raise notice 'Older rows in %.% hold a state outside the list. New rows are checked; review the old ones.', r.table_name, r.column_name;
    end;
  end loop;
end
$states$;

commit;
