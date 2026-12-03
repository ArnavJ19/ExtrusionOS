begin;
set local lock_timeout = '5s';

alter table public.billet_batches add column identity_receipt_disposition_id uuid;
alter table public.billet_batches add constraint fs_billet_receipt_disposition_fk
  foreign key(company_id,identity_receipt_disposition_id) references public.incoming_dispositions(company_id,id) on delete restrict;
create index fs_billet_receipt_disposition_idx on public.billet_batches(company_id,identity_receipt_disposition_id)
  where identity_receipt_disposition_id is not null;

create function public.reconcile_receipt_billet_identity(
  p_legacy uuid,p_outsourced uuid,p_length_mm numeric,p_certificate_ref text,p_reason text
) returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  legacy public.billet_batches;
  receipt public.incoming_stock_releases;
  evidence public.incoming_dispositions;
  certificate text:=btrim(coalesce(p_certificate_ref,''));
  link_id uuid;
begin
  if company is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager') then
    raise exception 'Only stores management can reconcile billet identity' using errcode='42501';
  end if;
  if p_legacy is null or p_outsourced is null or p_length_mm is null or p_length_mm<=0 or p_length_mm>=100000000
    or p_length_mm<>round(p_length_mm,2) or char_length(certificate) not between 2 and 80 then
    raise exception 'Enter the verified billet length and receipt certificate reference' using errcode='22023';
  end if;

  -- Use the same lock order as the existing physical identity command.
  perform 1 from public.lab_requests where company_id=company and billet_batch_id=p_legacy order by id for update;
  select * into receipt from public.incoming_stock_releases where company_id=company and billet_batch_id=p_legacy for update;
  if not found then raise exception 'No accepted incoming receipt is connected to this legacy billet lot' using errcode='23503'; end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text||':fs-lot-quality:'||p_legacy::text,0));
  select * into legacy from public.billet_batches where company_id=company and id=p_legacy for update;
  if not found or receipt.quantity_kg is distinct from legacy.total_weight_kg or legacy.status<>'available' then
    raise exception 'The released receipt quantity or status disagrees with this legacy billet lot' using errcode='23514';
  end if;
  if legacy.length_mm is not null and legacy.length_mm<>p_length_mm then
    raise exception 'The verified length differs from the recorded billet length' using errcode='23514';
  end if;
  select * into evidence from public.incoming_dispositions decision
    where decision.company_id=company and decision.receipt_line_id=receipt.receipt_line_id
      and decision.disposition='accept' and decision.reversed_at is null and decision.certificate_ref=certificate
      and decision.quantity>=receipt.quantity_kg
      and (legacy.identity_receipt_disposition_id is null or decision.id=legacy.identity_receipt_disposition_id)
    order by decision.decided_at,decision.id limit 1 for share;
  if not found then raise exception 'The referenced certificate has no current acceptance covering this released quantity' using errcode='23514'; end if;

  if legacy.identity_receipt_disposition_id is null then
    update public.billet_batches set length_mm=p_length_mm,identity_receipt_disposition_id=evidence.id,
      coa_document_url=coalesce(nullif(btrim(coa_document_url),''),'/tasks/assurance/incoming/'||receipt.receipt_line_id)
    where company_id=company and id=p_legacy;
    insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(company,actor,'billet_receipt_identity_evidence','billet_batch',p_legacy,
      jsonb_build_object('receipt_line_id',receipt.receipt_line_id,'accepted_disposition_id',evidence.id,
        'certificate_reference',certificate,'prior_length_mm',legacy.length_mm,'verified_length_mm',p_length_mm));
  end if;

  link_id:=private.reconcile_billet_lot_identity(p_legacy,null,p_outsourced,p_reason);
  return link_id;
end $$;
revoke all on function public.reconcile_receipt_billet_identity(uuid,uuid,numeric,text,text) from public,anon,authenticated;
grant execute on function public.reconcile_receipt_billet_identity(uuid,uuid,numeric,text,text) to authenticated;

create function private.fs_guard_received_billet_certificate()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare acceptance uuid;
begin
  if new.outsourced_batch_id is null or new.status not in ('allocated','issued','consumed') then return new; end if;
  if tg_op='UPDATE' and row(new.status,new.order_id,new.production_job_id,new.allocation_requirement_id) is not distinct from
    row(old.status,old.order_id,old.production_job_id,old.allocation_requirement_id) then return new; end if;
  select batch.identity_receipt_disposition_id into acceptance
    from public.billet_lot_identity_links link join public.billet_batches batch
      on batch.company_id=link.company_id and batch.id=link.legacy_billet_batch_id
    where link.company_id=new.company_id and link.outsourced_batch_id=new.outsourced_batch_id;
  if acceptance is not null then
    perform 1 from public.incoming_dispositions where company_id=new.company_id and id=acceptance and reversed_at is null for share;
    if not found then raise exception 'Physical billet is held because its receipt certificate acceptance was reversed' using errcode='23514'; end if;
  end if;
  return new;
end $$;
revoke all on function private.fs_guard_received_billet_certificate() from public,anon,authenticated;
create trigger zzz_fs_guard_received_billet_certificate before insert or update on public.foundry_billets
  for each row execute function private.fs_guard_received_billet_certificate();

create or replace function public.get_billet_identity_reconciliation(p_page integer default 1, p_search text default '')
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_company uuid := private.get_current_user_company_id();
  v_rows jsonb;
  v_total bigint;
begin
  if v_company is null or coalesce(private.get_current_user_role(), '') not in
    ('owner','admin','inventory_manager','production_manager','factory_manager','quality') then
    raise exception 'Billet reconciliation is restricted to stores and quality' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search) > 100 then
    raise exception 'Invalid billet reconciliation page' using errcode = '22023';
  end if;
  select count(*) into v_total from public.billet_batches where company_id = v_company and batch_number ilike '%' || p_search || '%';
  select coalesce(jsonb_agg(to_jsonb(x) order by x.batch_number, x.id), '[]'::jsonb) into v_rows from (
    select b.id, b.batch_number, b.alloy, b.temper, b.total_weight_kg, b.available_weight_kg as historical_available_kg,
      l.foundry_batch_id, l.outsourced_batch_id, l.reconciled_at,
      case when l.id is not null then physical.stores_kg end as physical_available_kg,
      case when l.id is not null then physical.unallocated_kg end as physical_unallocated_kg,
      case when l.id is null then 'unmapped'
        when b.identity_receipt_disposition_id is not null and (certificate.id is null or certificate.reversed_at is not null) then 'incoming_hold'
        else private.fs_linked_billet_quality_state(b.status, latest.status, latest.decision) end as linked_quality_state,
      latest.id as latest_lab_request_id,
      (select count(*) from public.lab_requests where company_id = v_company and billet_batch_id = b.id) as laboratory_requests,
      (select count(*) from public.incoming_stock_releases where company_id = v_company and billet_batch_id = b.id) as incoming_releases
    from public.billet_batches b
    left join public.billet_lot_identity_links l on l.company_id = b.company_id and l.legacy_billet_batch_id = b.id
    left join public.incoming_dispositions certificate on certificate.company_id=b.company_id
      and certificate.id=b.identity_receipt_disposition_id
    left join lateral (
      select coalesce(sum(coalesce(f.measured_weight_kg, f.weight_kg)), 0) as stores_kg,
        coalesce(sum(coalesce(f.measured_weight_kg, f.weight_kg)) filter (where f.status = 'cast'), 0) as unallocated_kg
      from public.foundry_billets f where f.company_id = b.company_id and f.status in ('cast','allocated')
        and (f.foundry_batch_id = l.foundry_batch_id or f.outsourced_batch_id = l.outsourced_batch_id)
    ) physical on true
    left join lateral (
      select id, status, decision from public.lab_requests where company_id = b.company_id and billet_batch_id = b.id and status <> 'cancelled'
      order by created_at desc, id desc limit 1
    ) latest on true
    where b.company_id = v_company and b.batch_number ilike '%' || p_search || '%'
    order by b.batch_number, b.id limit 10 offset (p_page - 1) * 10
  ) x;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', p_page, 'page_size', 10,
    'scope', 'Stores weight includes allocated billets. Unallocated weight counts cast billets. The linked incoming and lab checks are one part of the release checks.');
end;
$$;

commit;
