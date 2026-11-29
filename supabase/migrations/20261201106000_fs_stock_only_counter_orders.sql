begin;

create table private.counter_stock_intents (
  company_id uuid not null references public.companies(id),
  request_id uuid not null,
  transaction_id bigint not null,
  actor_id uuid not null,
  primary key(company_id, request_id)
);
alter table private.counter_stock_intents enable row level security;
revoke all on private.counter_stock_intents from public, anon, authenticated;
alter table private.direct_order_requests add column counter_stock_only boolean not null default false;

create function private.mark_counter_stock_order() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  new.counter_stock_only := exists (select 1 from private.counter_stock_intents i where i.company_id = new.company_id
    and i.request_id = new.idempotency_key and i.transaction_id = txid_current() and i.actor_id = auth.uid());
  return new;
end
$$;
create trigger mark_counter_stock_order before insert on private.direct_order_requests
  for each row execute function private.mark_counter_stock_order();
revoke all on function private.mark_counter_stock_order() from public, anon, authenticated;

alter function private.rebuild_direct_order_billet_requirements(uuid) rename to rebuild_direct_order_billet_requirements_before_counter;
create function private.rebuild_direct_order_billet_requirements(p_order_id uuid) returns void
language plpgsql security definer set search_path = public, private as $$
begin
  if exists (select 1 from private.direct_order_requests r where r.order_id = p_order_id and r.counter_stock_only) then return; end if;
  perform private.rebuild_direct_order_billet_requirements_before_counter(p_order_id);
end
$$;
revoke all on function private.rebuild_direct_order_billet_requirements(uuid) from public, anon, authenticated;

-- Reuse direct order pricing and numbering while suppressing its manufacturing side effects for the verified stock workflow.
do $$
declare
  original text := pg_get_functiondef('private.create_direct_order_atomic(jsonb,jsonb,uuid)'::regprocedure);
  revised text;
  stock_test text := 'not exists (select 1 from private.direct_order_requests r where r.order_id = v_order and r.counter_stock_only)';
begin
  if strpos(original, 'if v_weight < 700 then') = 0
    or strpos(original, 'then perform public.allocate_billets_by_priority(v_company); end if;') = 0
    or strpos(original, 'case when v_weight<700 then ''Direct priced order;') = 0 then
    raise exception 'Review the installed direct order manufacturing branches before enabling counter sales.';
  end if;
  revised := replace(original, 'if v_weight < 700 then', 'if v_weight < 700 and ' || stock_test || ' then');
  revised := replace(revised, 'then perform public.allocate_billets_by_priority(v_company); end if;',
    'and ' || stock_test || ' then perform public.allocate_billets_by_priority(v_company); end if;');
  revised := replace(revised, 'case when v_weight<700 then ''Direct priced order;',
    'case when not (' || stock_test || ') then ''Counter sale from released stock'' when v_weight<700 then ''Direct priced order;');
  execute revised;
end;
$$;

alter function public.counter_sale_command(text,jsonb) set schema private;
revoke all on function private.counter_sale_command(text,jsonb) from public, anon, authenticated;
create function public.counter_sale_command(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; v_request uuid; v_result jsonb;
begin
  if p_command is distinct from 'post' then return private.counter_sale_command(p_command, p_payload); end if;
  select * into c from private.ap_ctx(array['owner','admin']);
  v_request := private.ap_uuid(p_payload, 'request_id');
  perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':counter:' || v_request::text, 0));
  insert into private.counter_stock_intents values(c.company_id,v_request,txid_current(),c.actor_id);
  v_result := private.counter_sale_command(p_command,p_payload);
  delete from private.counter_stock_intents where company_id = c.company_id and request_id = v_request;
  return v_result;
end
$$;
revoke all on function public.counter_sale_command(text,jsonb) from public, anon, authenticated;
grant execute on function public.counter_sale_command(text,jsonb) to authenticated;

drop policy if exists opportunities_tenant_isolation on public.opportunities;
drop policy if exists opportunities_sales_read on public.opportunities;
drop policy if exists opportunities_sales_insert on public.opportunities;
drop policy if exists opportunities_sales_update on public.opportunities;
drop policy if exists opportunities_admin_delete on public.opportunities;
revoke insert, update, delete on public.opportunities from public, anon, authenticated;
create policy sales_opportunities_internal_read on public.opportunities for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','sales_manager','sales')
);

commit;
