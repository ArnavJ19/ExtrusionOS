begin;
set local lock_timeout = '5s';

create view public.dispatch_manifest_lineage_authorized with (security_barrier = true) as
select p.company_id, p.dispatch_id, p.id, p.production_job_id, p.order_item_id
from public.packing_list_items p
where p.company_id = private.get_current_user_company_id()
  and private.get_current_user_role() in ('owner', 'admin', 'factory_manager', 'viewer')
  and exists (
    select 1 from public.app_users u
    where u.id = auth.uid() and u.company_id = p.company_id and u.is_active and u.dealer_id is null
  );

revoke all on public.dispatch_manifest_lineage_authorized from public, anon, authenticated;
grant select on public.dispatch_manifest_lineage_authorized to authenticated;

commit;
