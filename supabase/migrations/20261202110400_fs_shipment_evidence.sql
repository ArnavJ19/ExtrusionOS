begin;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('shipment-evidence','shipment-evidence',false,4194304,array['image/jpeg','image/png','application/pdf'])
on conflict (id) do nothing;

create table public.shipment_evidence (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  dispatch_id uuid not null,
  kind text not null check (kind in ('load_photo','lorry_receipt','test_certificate','eway_bill')),
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg','image/png','application/pdf')),
  uploaded_by uuid not null references public.app_users(id),
  uploaded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id,dispatch_id) references public.dispatches(company_id,id),
  check (storage_path like company_id::text || '/' || dispatch_id::text || '/%'),
  check ((kind = 'load_photo') = (mime_type in ('image/jpeg','image/png')))
);
create index shipment_evidence_dispatch_idx on public.shipment_evidence(company_id,dispatch_id,uploaded_at,id);
alter table public.shipment_evidence enable row level security;
revoke all on public.shipment_evidence from public, anon, authenticated;
grant select on public.shipment_evidence to authenticated;
create policy shipment_evidence_read on public.shipment_evidence for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and
  (select private.get_current_user_role()) in ('owner','admin','factory_manager','dispatch_manager','dispatch','inventory_manager','accounts','quality')
);

create function public.fs_record_shipment_evidence(p_company uuid, p_actor uuid, p_dispatch uuid, p_kind text, p_path text, p_mime text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  d public.dispatches;
  evidence uuid;
begin
  if not exists (select 1 from public.app_users u where (u.company_id,u.id) = (p_company,p_actor)
    and u.is_active and u.dealer_id is null and u.role = any(private.ap4_dispatch_roles() || array['quality','accounts'])) then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  select * into d from public.dispatches where (company_id,id) = (p_company,p_dispatch) for update;
  if not found or d.delivery_status not in ('dispatched','in_transit','delivered') then
    raise exception 'AP: Add evidence to a current, loaded dispatch.';
  end if;
  if p_kind = 'load_photo' and d.delivery_status <> 'dispatched' then
    raise exception 'AP: Evidence of the loaded vehicle must be captured before departure.';
  end if;
  if p_path not like p_company::text || '/' || d.id::text || '/%' or not exists (
    select 1 from storage.objects where bucket_id = 'shipment-evidence' and name = p_path
  ) then raise exception 'AP: Shipment file is missing.'; end if;
  if (select count(*) from public.shipment_evidence e where (e.company_id,e.dispatch_id) = (p_company,d.id)) >= 20 then
    raise exception 'AP: This dispatch already has 20 evidence files.';
  end if;
  insert into public.shipment_evidence(company_id,dispatch_id,kind,storage_path,mime_type,uploaded_by)
    values (p_company,d.id,p_kind,p_path,p_mime,p_actor) returning id into evidence;
  return evidence;
end;
$$;
revoke all on function public.fs_record_shipment_evidence(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.fs_record_shipment_evidence(uuid,uuid,uuid,text,text,text) to service_role;

create function private.fs_gate_needs_load_photo() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.weighing_session_id is not null and not exists (
    select 1 from public.shipment_evidence e join storage.objects o on o.bucket_id = 'shipment-evidence' and o.name = e.storage_path
    where (e.company_id,e.dispatch_id,e.kind) = (new.company_id,new.dispatch_id,'load_photo')
  ) then raise exception 'AP: Attach a photo of the loaded vehicle before departure.'; end if;
  return new;
end;
$$;
revoke all on function private.fs_gate_needs_load_photo() from public,anon,authenticated;
create trigger fs_gate_needs_load_photo before insert on public.dispatch_gate_exits for each row
  execute function private.fs_gate_needs_load_photo();

commit;
