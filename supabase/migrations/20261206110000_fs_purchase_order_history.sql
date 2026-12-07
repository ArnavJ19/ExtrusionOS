begin;
set local lock_timeout = '5s';

-- Purchase orders are read through commands. Check the workspace's staff scope without opening the base table.
create function private.history_purchase_order_visible(p_company uuid, p_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce(
    p_company = (select private.get_current_user_company_id())
    and (select private.get_current_user_role()) in ('owner','admin','accounts','inventory_manager')
    and (select private.get_current_user_dealer_id()) is null
    and exists (select 1 from public.purchase_orders where company_id = p_company and id = p_id),
    false
  );
$$;
revoke all on function private.history_purchase_order_visible(uuid,uuid) from public, anon, authenticated;
grant execute on function private.history_purchase_order_visible(uuid,uuid) to authenticated;

create or replace function private.history_source_visible(p_type text, p_company uuid, p_id uuid)
returns boolean language plpgsql stable security invoker set search_path = ''
as $$
declare
  source_table text := private.history_source(p_type);
  visible boolean;
begin
  if source_table = 'purchase_orders' then
    return private.history_purchase_order_visible(p_company,p_id);
  end if;
  if source_table is null or not has_column_privilege(format('public.%I',source_table), 'id', 'SELECT')
    or not has_column_privilege(format('public.%I',source_table), 'company_id', 'SELECT')
  then return false; end if;
  if source_table = 'app_users' and private.get_current_user_role() not in ('owner','admin') then return false; end if;
  execute format('select exists (select 1 from public.%I where id=$1 and company_id=$2)',source_table)
    into visible using p_id,p_company;
  return visible;
exception when insufficient_privilege then
  return false;
end;
$$;

commit;
