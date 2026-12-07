-- FS-109 is already installed earlier in the combined chain. Preserve its later
-- physical-lot laboratory guard, lock ordering, and opening-count reader; apply
-- the additional staff-only restrictions from this workstream.
begin;
set local lock_timeout='5s';

drop policy if exists fs_billet_identity_read on public.billet_lot_identity_links;
create policy fs_billet_identity_read on public.billet_lot_identity_links for select to authenticated using (
  company_id=(select private.get_current_user_company_id())
  and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','production_manager','factory_manager','quality')
);

do $patch$
declare
  writer text:=pg_get_functiondef('public.reconcile_billet_lot_identity(uuid,uuid,uuid,text)'::regprocedure);
  reader text:=pg_get_functiondef('public.get_billet_identity_reconciliation(integer,text)'::regprocedure);
begin
  if strpos(writer, 'if c is null or auth.uid() is null or coalesce')=0
    or strpos(reader, 'if v_company is null or coalesce')=0 then
    raise exception 'Review the installed billet identity guards before adding staff-only restrictions';
  end if;
  execute replace(writer, 'if c is null or auth.uid() is null or coalesce',
    'if c is null or auth.uid() is null or private.get_current_user_dealer_id() is not null or coalesce');
  execute replace(reader, 'if v_company is null or coalesce',
    'if v_company is null or private.get_current_user_dealer_id() is not null or coalesce');
end
$patch$;
commit;
