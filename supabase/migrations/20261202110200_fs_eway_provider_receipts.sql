begin;

create table public.eway_provider_receipts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  dispatch_id uuid not null,
  request_id text not null check (request_id ~ '^[a-f0-9]{64}$'),
  operation text not null check (operation in ('generate_eway', 'update_part_b', 'extend_eway', 'cancel_eway')),
  number text not null check (number ~ '^[0-9]{12}$'),
  issued_at timestamptz not null,
  valid_until timestamptz not null check (valid_until > issued_at),
  state text not null check (state in ('active','cancelled')),
  vehicle text,
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, dispatch_id) references public.dispatches(company_id, id),
  foreign key (company_id, recorded_by) references public.app_users(company_id, id),
  unique (company_id, request_id)
);
create index eway_provider_receipt_dispatch_idx on public.eway_provider_receipts(company_id, dispatch_id, recorded_at desc);
alter table public.eway_provider_receipts enable row level security;
revoke all on public.eway_provider_receipts from public, anon, authenticated, service_role;

create function public.fs_record_eway_provider(p_company uuid, p_actor uuid, p_dispatch uuid, p_operation text,
  p_request_id text, p_previous uuid, p_document_number text, p_receipt jsonb)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  shipment public.dispatches;
  previous public.eway_provider_receipts;
  latest uuid;
  ewb text := p_receipt ->> 'number';
  state text := p_receipt ->> 'state';
  issuer text;
  result uuid;
begin
  select role into issuer from public.app_users
    where (company_id,id) = (p_company,p_actor) and is_active and dealer_id is null;
  if coalesce(issuer,'') not in ('owner','admin','accounts','dispatch_manager','dispatch')
    or (p_operation in ('extend_eway','cancel_eway') and issuer = 'dispatch') then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  select * into shipment from public.dispatches where (company_id,id) = (p_company,p_dispatch) for update;
  if not found then raise exception 'AP: Dispatch not found.'; end if;
  select id into result from public.eway_provider_receipts where (company_id,dispatch_id,request_id) = (p_company,p_dispatch,p_request_id);
  if result is not null then return result; end if;
  select * into previous from public.eway_provider_receipts where (company_id,dispatch_id) = (p_company,p_dispatch)
    order by recorded_at desc, id desc limit 1;
  latest := previous.id;
  if latest is distinct from p_previous then raise exception 'AP: A different e-way bill operation has already been recorded. Reload the dispatch.'; end if;
  if not exists (select 1 from public.invoices i where (i.company_id, i.dispatch_id, i.invoice_number) = (p_company,p_dispatch,p_document_number)
    and i.deleted_at is null and i.status in ('generated','sent','partially_paid','paid','overdue')) then
    raise exception 'AP: The e-way bill must reference this dispatch''s issued invoice.';
  end if;
  if (p_operation = 'cancel_eway') is distinct from (state = 'cancelled') then
    raise exception 'AP: The provider response state did not match the operation.';
  end if;
  if p_operation = 'generate_eway' then
    if shipment.delivery_status <> 'dispatched' or (nullif(shipment.eway_bill_number,'') is not null and shipment.eway_bill_number <> ewb) then
      raise exception 'AP: The dispatch already has an e-way bill or has left the gate.';
    end if;
    update public.dispatches set eway_bill_number = ewb, updated_at = clock_timestamp() where id = shipment.id;
  elsif shipment.eway_bill_number is distinct from ewb or previous.state = 'cancelled' then
    raise exception 'AP: The provider result does not apply to the active e-way bill.';
  end if;
  insert into public.eway_provider_receipts(company_id,dispatch_id,request_id,operation,number,issued_at,valid_until,state,vehicle,recorded_by)
  values (p_company,p_dispatch,p_request_id,p_operation,ewb,(p_receipt->>'issued_at')::timestamptz,(p_receipt->>'valid_until')::timestamptz,
    state,p_receipt->>'vehicle',p_actor) returning id into result;
  return result;
end;
$$;
revoke all on function public.fs_record_eway_provider(uuid, uuid, uuid, text, text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.fs_record_eway_provider(uuid, uuid, uuid, text, text, uuid, text, jsonb) to service_role;

create function public.fs_eway_provider_status(p_dispatch uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  actor record;
begin
  select * into actor from private.ap_ctx(array['owner','admin','accounts','dispatch_manager','dispatch','factory_manager']);
  return (select jsonb_build_object('id',r.id,'number',r.number,'state',r.state,'valid_until',r.valid_until,'vehicle',r.vehicle)
    from public.eway_provider_receipts r join public.dispatches d on (d.company_id,d.id,d.eway_bill_number) = (r.company_id,r.dispatch_id,r.number)
    where (r.company_id,r.dispatch_id) = (actor.company_id,p_dispatch) order by r.recorded_at desc,r.id desc limit 1);
end;
$$;
revoke all on function public.fs_eway_provider_status(uuid) from public, anon;
grant execute on function public.fs_eway_provider_status(uuid) to authenticated;

create function private.fs_gate_check_registered_eway()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  receipt public.eway_provider_receipts;
begin
  if new.eway_state <> 'present' then return new; end if;
  select r.* into receipt from public.eway_provider_receipts r
    join public.dispatches d on (d.company_id,d.id,d.eway_bill_number) = (r.company_id,r.dispatch_id,r.number)
    where (r.company_id,r.dispatch_id) = (new.company_id,new.dispatch_id)
    order by r.recorded_at desc,r.id desc limit 1;
  if receipt.id is null then return new; end if;
  if receipt.state <> 'active' or receipt.valid_until <= clock_timestamp() then
    raise exception 'AP: The registered e-way bill is expired or cancelled.';
  end if;
  if receipt.vehicle is not null and receipt.vehicle <> new.vehicle_number then
    raise exception 'AP: The vehicle at the gate does not match the current e-way bill Part B.';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_gate_check_registered_eway() from public, anon, authenticated;
create trigger fs_gate_check_registered_eway before insert on public.dispatch_gate_exits for each row
  execute function private.fs_gate_check_registered_eway();

commit;
