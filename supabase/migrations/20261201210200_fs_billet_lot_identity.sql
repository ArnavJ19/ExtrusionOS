-- FS-109 expand/map stage. Never infer a physical billet count from aggregate kg.
begin;
set local lock_timeout='5s';
create unique index if not exists fs_legacy_billet_company_key on public.billet_batches(company_id,id);
create unique index if not exists fs_foundry_lot_company_key on public.foundry_batches(company_id,id);
create unique index if not exists fs_outsourced_lot_company_key on public.outsourced_billet_batches(company_id,id);
create table if not exists public.billet_lot_identity_links (
  id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id) on delete restrict,
  legacy_billet_batch_id uuid not null,foundry_batch_id uuid,outsourced_batch_id uuid,
  reconciled_by uuid not null references public.app_users(id) on delete restrict,reconciled_at timestamptz not null default clock_timestamp(),
  reason text not null check(length(btrim(reason)) between 10 and 2000),source_snapshot jsonb not null,
  check((foundry_batch_id is null)<>(outsourced_batch_id is null)),
  foreign key(company_id,legacy_billet_batch_id) references public.billet_batches(company_id,id) on delete restrict,
  foreign key(company_id,foundry_batch_id) references public.foundry_batches(company_id,id) on delete restrict,
  foreign key(company_id,outsourced_batch_id) references public.outsourced_billet_batches(company_id,id) on delete restrict,
  unique(company_id,legacy_billet_batch_id)
);
create unique index if not exists fs_billet_identity_foundry_once on public.billet_lot_identity_links(company_id,foundry_batch_id) where foundry_batch_id is not null;
create unique index if not exists fs_billet_identity_outsourced_once on public.billet_lot_identity_links(company_id,outsourced_batch_id) where outsourced_batch_id is not null;
alter table public.billet_lot_identity_links enable row level security;
revoke all on public.billet_lot_identity_links from public,anon,authenticated;
grant select on public.billet_lot_identity_links to authenticated;
drop policy if exists fs_billet_identity_read on public.billet_lot_identity_links;
create policy fs_billet_identity_read on public.billet_lot_identity_links for select to authenticated using(
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','production_manager','factory_manager','quality'));
drop trigger if exists fs_billet_identity_immutable on public.billet_lot_identity_links;
create trigger fs_billet_identity_immutable before update or delete on public.billet_lot_identity_links for each row execute function private.fs_guard_append_only();

create or replace function public.reconcile_billet_lot_identity(p_legacy uuid,p_foundry uuid,p_outsourced uuid,p_reason text) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); legacy public.billet_batches; lot jsonb; total numeric; available numeric; n integer; prior public.billet_lot_identity_links; result uuid;
begin
  if c is null or private.get_current_user_dealer_id() is not null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager') then raise exception 'Only stores management can reconcile billet identity' using errcode='42501'; end if;
  if (p_foundry is null)=(p_outsourced is null) or length(btrim(coalesce(p_reason,''))) not between 10 and 2000 then raise exception 'Choose exactly one existing physical lot and give reconciliation evidence'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-billet-identity',0));
  select * into legacy from public.billet_batches where company_id=c and id=p_legacy for update;
  if not found then raise exception 'Legacy billet lot not found for this company'; end if;
  select * into prior from public.billet_lot_identity_links where company_id=c and legacy_billet_batch_id=p_legacy;
  if found then
    if prior.foundry_batch_id is distinct from p_foundry or prior.outsourced_batch_id is distinct from p_outsourced or prior.reason is distinct from btrim(p_reason) then raise exception 'This identity was already reconciled differently; do not remap physical history'; end if;
    return prior.id;
  end if;
  if p_foundry is not null then
    select to_jsonb(b) into lot from public.foundry_batches b where company_id=c and id=p_foundry for update;
  else
    select to_jsonb(b) into lot from public.outsourced_billet_batches b where company_id=c and id=p_outsourced for update;
    if legacy.supplier_id is null or nullif(lot->>'vendor_id','') is null then raise exception 'Purchased billet identity requires its recorded supplier'; end if;
    if nullif(btrim(coalesce(legacy.coa_document_url,'')),'') is null then raise exception 'Record the supplier heat certificate on the legacy lot before mapping purchased billet'; end if;
  end if;
  if lot is null then raise exception 'Physical source lot not found for this company'; end if;
  if lower(btrim(legacy.alloy)) is distinct from lower(btrim(lot->>'alloy'))
    or lower(btrim(legacy.temper)) is distinct from lower(btrim(lot->>'temper'))
    or legacy.diameter_mm is null or legacy.diameter_mm is distinct from (lot->>'billet_diameter_mm')::numeric
    or legacy.length_mm is null or legacy.length_mm is distinct from (lot->>'billet_length_mm')::numeric
    or (p_outsourced is not null and legacy.supplier_id is distinct from nullif(lot->>'vendor_id','')::uuid) then
    raise exception 'Alloy, temper, diameter, length and supplier must resolve to the same physical lot'; end if;
  perform 1 from public.foundry_billets where company_id=c and (foundry_batch_id=p_foundry or outsourced_batch_id=p_outsourced) order by id for update;
  select count(*),coalesce(sum(coalesce(measured_weight_kg,weight_kg)),0),
    coalesce(sum(coalesce(measured_weight_kg,weight_kg)) filter(where status in ('cast','allocated')),0)
    into n,total,available from public.foundry_billets where company_id=c and (foundry_batch_id=p_foundry or outsourced_batch_id=p_outsourced) and status<>'cancelled';
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-lot-quality:'||legacy.id::text,0));
  if n=0 or total is distinct from legacy.total_weight_kg or available is distinct from legacy.available_weight_kg then
    raise exception 'Counted billet kg do not match the legacy lot: total %, available %. Reconcile source documents first',total,available; end if;
  insert into public.billet_lot_identity_links(company_id,legacy_billet_batch_id,foundry_batch_id,outsourced_batch_id,reconciled_by,reason,source_snapshot)
    values(c,p_legacy,p_foundry,p_outsourced,auth.uid(),btrim(p_reason),jsonb_build_object('version',1,'legacy_total_kg',legacy.total_weight_kg,'legacy_available_kg',legacy.available_weight_kg,'physical_count',n,'physical_total_kg',total,'physical_available_kg',available,'certificate',legacy.coa_document_url)) returning id into result;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'billet_identity_reconciled','billet_batch',p_legacy,jsonb_build_object('link_id',result,'foundry_batch_id',p_foundry,'outsourced_batch_id',p_outsourced,'reason',btrim(p_reason)));
  return result;
end $$;
revoke all on function public.reconcile_billet_lot_identity(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.reconcile_billet_lot_identity(uuid,uuid,uuid,text) to authenticated;

create or replace function private.fs_freeze_mapped_billet_balance() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  perform pg_advisory_xact_lock(hashtextextended(old.company_id::text||':fs-lot-quality:'||old.id::text,0));
  if exists(select 1 from public.billet_lot_identity_links where company_id=old.company_id and legacy_billet_batch_id=old.id)
    and (tg_op='DELETE' or (to_jsonb(new)-array['status','updated_at','notes']) is distinct from (to_jsonb(old)-array['status','updated_at','notes'])) then
    raise exception 'Mapped legacy billet quantities are historical; use the physical foundry billet lot' using errcode='23514'; end if;
  if tg_op='DELETE' then return old; end if;return new;
end $$;
revoke all on function private.fs_freeze_mapped_billet_balance() from public,anon,authenticated;
drop trigger if exists fs_freeze_mapped_billet_balance on public.billet_batches;
create trigger fs_freeze_mapped_billet_balance before update or delete on public.billet_batches for each row execute function private.fs_freeze_mapped_billet_balance();
revoke insert,update,delete on public.billet_batches from public,anon,authenticated;

-- A linked laboratory hold must reach physical issue/allocation. This is not a
-- retrospective recall of descendants; that remains FS-111/FS-11 scope.
create or replace function private.fs_linked_billet_lab_gate() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare linked public.billet_lot_identity_links; request public.lab_requests; legacy_status text;
begin
  if new.status not in ('allocated','issued','consumed') or (tg_op='UPDATE' and new.status=old.status and new.order_id is not distinct from old.order_id and new.production_job_id is not distinct from old.production_job_id) then return new; end if;
  select * into linked from public.billet_lot_identity_links where company_id=new.company_id
    and ((new.foundry_batch_id is not null and foundry_batch_id=new.foundry_batch_id) or (new.outsourced_batch_id is not null and outsourced_batch_id=new.outsourced_batch_id));
  if not found then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text||':fs-lot-quality:'||linked.legacy_billet_batch_id::text,0));
  select status into legacy_status from public.billet_batches where company_id=new.company_id and id=linked.legacy_billet_batch_id;
  if legacy_status<>'available' then raise exception 'Physical billet is held by the linked incoming lot' using errcode='23514'; end if;
  select * into request from public.lab_requests where company_id=new.company_id and billet_batch_id=linked.legacy_billet_batch_id and status<>'cancelled' order by created_at desc,id desc limit 1;
  if found and (request.status<>'reviewed' or request.decision is distinct from 'release') then raise exception 'Physical billet is held by its linked laboratory request' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_linked_billet_lab_gate() from public,anon,authenticated;
drop trigger if exists zz_fs_linked_billet_lab_gate on public.foundry_billets;
create trigger zz_fs_linked_billet_lab_gate before insert or update on public.foundry_billets for each row execute function private.fs_linked_billet_lab_gate();

create or replace function private.fs_serialize_billet_laboratory_change() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  if new.billet_batch_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.company_id::text||':fs-lot-quality:'||new.billet_batch_id::text,0));
  end if;
  return new;
end $$;
revoke all on function private.fs_serialize_billet_laboratory_change() from public,anon,authenticated;
drop trigger if exists fs_billet_lab_serialization on public.lab_requests;
create trigger fs_billet_lab_serialization before insert or update on public.lab_requests
  for each row execute function private.fs_serialize_billet_laboratory_change();

create or replace function public.get_billet_identity_reconciliation(p_page integer default 1,p_search text default '') returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); rows jsonb; total bigint;
begin
  if c is null or private.get_current_user_dealer_id() is not null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager','production_manager','factory_manager','quality') then raise exception 'Billet reconciliation is restricted to stores and quality' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or p_search is null or length(p_search)>100 then raise exception 'Invalid billet reconciliation page'; end if;
  select count(*) into total from public.billet_batches where company_id=c and batch_number ilike '%'||p_search||'%';
  select coalesce(jsonb_agg(x),'[]') into rows from (
    select b.id,b.batch_number,b.alloy,b.temper,b.total_weight_kg,b.available_weight_kg as historical_available_kg,
      l.foundry_batch_id,l.outsourced_batch_id,l.reconciled_at,
      case when l.id is null then null else (select coalesce(sum(coalesce(measured_weight_kg,weight_kg)) filter(where status in ('cast','allocated')),0) from public.foundry_billets fb where fb.company_id=c and (fb.foundry_batch_id=l.foundry_batch_id or fb.outsourced_batch_id=l.outsourced_batch_id)) end as physical_available_kg,
      case when l.id is null then null else (select coalesce(sum(coalesce(measured_weight_kg,weight_kg)),0) from public.foundry_billets fb where fb.company_id=c and fb.status='cast' and (fb.foundry_batch_id=l.foundry_batch_id or fb.outsourced_batch_id=l.outsourced_batch_id)) end as physical_unallocated_kg,
      case when l.id is null then 'unmapped'
        when b.status is distinct from 'available' or (b.identity_receipt_disposition_id is not null and (certificate.id is null or certificate.reversed_at is not null)) then 'incoming_hold'
        when private.fs_physical_billet_lab_hold(c,l.foundry_batch_id,l.outsourced_batch_id) then 'laboratory_hold'
        else private.fs_linked_billet_quality_state(b.status,latest.status,latest.decision) end as linked_quality_state,
      latest.id as latest_lab_request_id,
      (select count(*) from public.lab_requests where company_id=c and billet_batch_id=b.id) as laboratory_requests,
      (select count(*) from public.incoming_stock_releases where company_id=c and billet_batch_id=b.id) as incoming_releases
    from public.billet_batches b left join public.billet_lot_identity_links l on l.company_id=b.company_id and l.legacy_billet_batch_id=b.id
    left join public.incoming_dispositions certificate on certificate.company_id=b.company_id and certificate.id=b.identity_receipt_disposition_id
    left join lateral (select id,status,decision from public.lab_requests r where r.company_id=b.company_id and r.billet_batch_id=b.id and r.status<>'cancelled' order by r.created_at desc,r.id desc limit 1) latest on true
    where b.company_id=c and b.batch_number ilike '%'||p_search||'%' order by b.batch_number,b.id limit 10 offset(p_page-1)*10
  ) x;
  return jsonb_build_object('rows',rows,'total',total,'page',p_page,'page_size',10,'scope','Counted foundry billets are the physical source. Reconcile historical lots against the measured count and certificate.');
end $$;
revoke all on function public.get_billet_identity_reconciliation(integer,text) from public,anon;
grant execute on function public.get_billet_identity_reconciliation(integer,text) to authenticated;
commit;
