begin;
set local lock_timeout = '5s';

create function public.acknowledge_profitability_alert(p_alert uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare company uuid := private.get_current_user_company_id();
begin
  if company is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','accounts') then
    raise exception 'Permission denied to acknowledge profitability alerts' using errcode='42501';
  end if;
  update public.profitability_alerts set is_acknowledged=true
  where company_id=company and id=p_alert and is_acknowledged is distinct from true;
  if not found and not exists (select 1 from public.profitability_alerts where company_id=company and id=p_alert) then
    raise exception 'The profitability alert is unavailable' using errcode='23503';
  end if;
  return p_alert;
end $$;

create trigger audit_profitability_acknowledgement after update of is_acknowledged on public.profitability_alerts
for each row when (old.is_acknowledged is distinct from new.is_acknowledged)
execute function private.audit_row_change('profitability');

revoke insert,update,delete,truncate on public.profitability_alerts from public,anon,authenticated;
revoke all on function public.acknowledge_profitability_alert(uuid) from public,anon;
grant execute on function public.acknowledge_profitability_alert(uuid) to authenticated;
commit;
