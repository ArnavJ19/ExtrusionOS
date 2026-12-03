begin;
set local lock_timeout = '5s';

alter table public.lab_requests drop constraint lab_requests_material_kind_check,
  add constraint lab_requests_material_kind_check check (material_kind in
    ('production_job','billet_batch','cast_billet_lot','purchased_billet_lot','other')),
  add constraint fs_lab_physical_source_required check (
    (material_kind <> 'cast_billet_lot' or (canonical_foundry_batch_id is not null and billet_batch_id is null))
    and (material_kind <> 'purchased_billet_lot' or (canonical_outsourced_batch_id is not null and billet_batch_id is null))
  );

create function private.fs_laboratory_billet_lots(p_company uuid,p_kind text,p_id uuid)
returns table(id uuid,batch_number text,alloy text,temper text,lot_status text,vendor_id uuid)
language sql stable set search_path = pg_catalog as $$
  select b.id,b.batch_number,b.alloy,b.temper,b.status,null::uuid
  from public.foundry_batches b
  where p_kind='cast_billet_lot' and b.company_id=p_company and (p_id is null or b.id=p_id)
    and b.status<>'cancelled' and exists(select 1 from public.foundry_billets piece
      where piece.company_id=b.company_id and piece.foundry_batch_id=b.id and piece.source_type='in_house' and piece.status<>'cancelled')
  union all
  select b.id,b.batch_number,b.alloy,b.temper,b.status,b.vendor_id
  from public.outsourced_billet_batches b
  where p_kind='purchased_billet_lot' and b.company_id=p_company and (p_id is null or b.id=p_id)
    and b.status<>'cancelled' and exists(select 1 from public.foundry_billets piece
      where piece.company_id=b.company_id and piece.outsourced_batch_id=b.id and piece.source_type='outsourced' and piece.status<>'cancelled');
$$;
revoke all on function private.fs_laboratory_billet_lots(uuid,text,uuid) from public,anon,authenticated;

create function private.fs_lock_physical_billet_quality(p_company uuid,p_foundry uuid,p_outsourced uuid)
returns void language plpgsql set search_path = pg_catalog as $$
begin
  if not pg_try_advisory_xact_lock(hashtextextended(concat(p_company,':fs-physical-billet-quality:',
    case when p_foundry is not null then 'cast:'||p_foundry else 'purchase:'||p_outsourced end),0)) then
    raise exception 'This billet lot has another laboratory or stock operation in progress. Refresh and retry.' using errcode='55P03';
  end if;
end $$;
revoke all on function private.fs_lock_physical_billet_quality(uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.fs_bind_canonical_billet_lot() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_link public.billet_lot_identity_links;
begin
  if tg_table_name='lab_requests' then
    if tg_op='UPDATE' and old.material_kind in ('cast_billet_lot','purchased_billet_lot') and
      row(new.company_id,new.material_kind,new.canonical_foundry_batch_id,new.canonical_outsourced_batch_id,
          new.sample_ref,new.tests,new.retest_of,new.created_by,new.created_at) is distinct from
      row(old.company_id,old.material_kind,old.canonical_foundry_batch_id,old.canonical_outsourced_batch_id,
          old.sample_ref,old.tests,old.retest_of,old.created_by,old.created_at) then
      raise exception 'A laboratory sample and its tests are fixed after its physical lot is recorded' using errcode='23514';
    end if;
    if new.material_kind in ('cast_billet_lot','purchased_billet_lot') then
      if new.billet_batch_id is not null or
        (new.material_kind='cast_billet_lot') is distinct from (new.canonical_foundry_batch_id is not null) or
        (new.material_kind='purchased_billet_lot') is distinct from (new.canonical_outsourced_batch_id is not null) or
        (tg_op='UPDATE' and old.material_kind<>new.material_kind) then
        raise exception 'A physical sample needs its exact cast heat or purchased lot' using errcode='23514';
      end if;
      -- Get the parent key before the advisory lock, including the review that creates a retest.
      if new.canonical_foundry_batch_id is not null then
        perform 1 from public.foundry_batches where company_id=new.company_id and id=new.canonical_foundry_batch_id for key share nowait;
      else
        perform 1 from public.outsourced_billet_batches where company_id=new.company_id and id=new.canonical_outsourced_batch_id for key share nowait;
      end if;
      if not found then raise exception 'Physical billet lot is unavailable' using errcode='23503'; end if;
      perform private.fs_lock_physical_billet_quality(new.company_id,new.canonical_foundry_batch_id,new.canonical_outsourced_batch_id);
      return new;
    end if;
  end if;
  if new.billet_batch_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.company_id::text||':fs-lot-quality:'||new.billet_batch_id::text,0));
    select * into v_link from public.billet_lot_identity_links where company_id=new.company_id and legacy_billet_batch_id=new.billet_batch_id;
  end if;
  if (new.canonical_foundry_batch_id is not null and new.canonical_foundry_batch_id is distinct from v_link.foundry_batch_id)
    or (new.canonical_outsourced_batch_id is not null and new.canonical_outsourced_batch_id is distinct from v_link.outsourced_batch_id) then
    raise exception 'Physical lot keys must come from the reviewed legacy identity link' using errcode='23514';
  end if;
  if tg_op='UPDATE' and (old.canonical_foundry_batch_id is not null or old.canonical_outsourced_batch_id is not null)
    and row(new.company_id,new.billet_batch_id) is distinct from row(old.company_id,old.billet_batch_id) then
    raise exception 'A laboratory or incoming release cannot be reassigned after physical identity is established' using errcode='23514';
  end if;
  new.canonical_foundry_batch_id:=v_link.foundry_batch_id;
  new.canonical_outsourced_batch_id:=v_link.outsourced_batch_id;
  return new;
end $$;

create function private.fs_physical_billet_lab_hold(p_company uuid,p_foundry uuid,p_outsourced uuid)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists(select 1 from (
    select distinct on (lower(lab.sample_ref)) lab.status,lab.decision
    from public.lab_requests lab
    where lab.company_id=p_company and lab.billet_batch_id is null
      and (lab.canonical_foundry_batch_id=p_foundry or lab.canonical_outsourced_batch_id=p_outsourced)
      and (lab.status<>'cancelled' or exists(select 1 from public.lab_results result where result.company_id=lab.company_id and result.request_id=lab.id))
    order by lower(lab.sample_ref),lab.created_at desc,lab.id desc
  ) latest where latest.status<>'reviewed' or latest.decision is distinct from 'release');
$$;
revoke all on function private.fs_physical_billet_lab_hold(uuid,uuid,uuid) from public,anon,authenticated;

create function private.fs_assert_billet_lot_quality(p_company uuid,p_foundry uuid,p_outsourced uuid)
returns void language plpgsql set search_path = pg_catalog as $$
declare
  v_legacy uuid;
  v_legacy_status text;
  v_acceptance uuid;
  v_lab_status text;
  v_lab_decision text;
begin
  if p_foundry is null and p_outsourced is null then return; end if;
  select legacy_billet_batch_id into v_legacy from public.billet_lot_identity_links where company_id=p_company
    and (foundry_batch_id=p_foundry or outsourced_batch_id=p_outsourced);
  if found then
    perform pg_advisory_xact_lock(hashtextextended(p_company::text||':fs-lot-quality:'||v_legacy::text,0));
    select status,identity_receipt_disposition_id into v_legacy_status,v_acceptance
      from public.billet_batches where company_id=p_company and id=v_legacy;
    if v_legacy_status is distinct from 'available' then
      raise exception 'Physical billet is held by the linked incoming lot' using errcode='23514';
    end if;
    select status,decision into v_lab_status,v_lab_decision from public.lab_requests
      where company_id=p_company and billet_batch_id=v_legacy and status<>'cancelled'
      order by created_at desc,id desc limit 1;
    if private.fs_linked_billet_quality_state(v_legacy_status,v_lab_status,v_lab_decision)='laboratory_hold' then
      raise exception 'Physical billet is held by its linked laboratory request' using errcode='23514';
    end if;
  end if;
  perform private.fs_lock_physical_billet_quality(p_company,p_foundry,p_outsourced);
  if private.fs_physical_billet_lab_hold(p_company,p_foundry,p_outsourced) then
    raise exception 'Physical billet lot is held for laboratory review' using errcode='23514';
  end if;
  if p_outsourced is not null and v_acceptance is not null then
    perform 1 from public.incoming_dispositions where company_id=p_company and id=v_acceptance and reversed_at is null for share;
    if not found then raise exception 'Physical billet is held because its receipt certificate acceptance was reversed' using errcode='23514'; end if;
  end if;
end $$;
revoke all on function private.fs_assert_billet_lot_quality(uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.fs_linked_billet_lab_gate() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.status not in ('allocated','issued','consumed') or
    (tg_op='UPDATE' and row(new.status,new.order_id,new.production_job_id,new.allocation_requirement_id) is not distinct from
      row(old.status,old.order_id,old.production_job_id,old.allocation_requirement_id)) then return new; end if;
  perform private.fs_assert_billet_lot_quality(new.company_id,new.foundry_batch_id,new.outsourced_batch_id);
  return new;
end $$;

-- Allocation, issue and consumption already run the linked-billet trigger.
-- Keep one check for them and for a press tap, which only inserts an event.
drop trigger zzz_fs_guard_received_billet_certificate on public.foundry_billets;
drop function private.fs_guard_received_billet_certificate();

create function private.fs_guard_press_push_billet_quality() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_foundry uuid; v_outsourced uuid;
begin
  if new.kind<>'push' or new.billet_id is null then return new; end if;
  select foundry_batch_id,outsourced_batch_id into v_foundry,v_outsourced from public.foundry_billets
    where company_id=new.company_id and id=new.billet_id;
  if not found then raise exception 'The billet linked to this press push is unavailable' using errcode='23514'; end if;
  perform private.fs_assert_billet_lot_quality(new.company_id,v_foundry,v_outsourced);
  return new;
end $$;
revoke all on function private.fs_guard_press_push_billet_quality() from public,anon,authenticated;
create trigger fs_guard_press_push_billet_quality before insert on public.production_push_events
  for each row execute function private.fs_guard_press_push_billet_quality();

create or replace function private.fs_retain_linked_billet_lab_request() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if old.canonical_foundry_batch_id is not null or old.canonical_outsourced_batch_id is not null then
    raise exception 'Laboratory history for a physical billet lot must be retained; record a reviewed disposition' using errcode='23514';
  end if;
  if old.billet_batch_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(old.company_id::text||':fs-lot-quality:'||old.billet_batch_id::text,0));
    if exists(select 1 from public.billet_lot_identity_links where company_id=old.company_id and legacy_billet_batch_id=old.billet_batch_id) then
      raise exception 'Laboratory history for a reconciled billet must be retained; record a reviewed disposition' using errcode='23514';
    end if;
  end if;
  return old;
end $$;

create function public.get_physical_billet_laboratory(p_kind text,p_id uuid,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_company uuid:=private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager','inventory_manager']);
  v_foundry uuid;
  v_outsourced uuid;
  v_legacy_hold boolean;
  v_count bigint;
  v_rows jsonb;
begin
  if p_id is null or p_kind is null or p_kind not in ('cast_billet_lot','purchased_billet_lot') or p_page is null or p_page not between 1 and 100000 then
    raise exception 'Invalid billet laboratory history request' using errcode='22023';
  end if;
  if not exists(select 1 from private.fs_laboratory_billet_lots(v_company,p_kind,p_id)) then return null; end if;
  v_foundry:=case when p_kind='cast_billet_lot' then p_id end;
  v_outsourced:=case when p_kind='purchased_billet_lot' then p_id end;
  select status<>'reviewed' or decision is distinct from 'release' into v_legacy_hold
    from public.lab_requests where company_id=v_company and billet_batch_id is not null and status<>'cancelled'
      and (canonical_foundry_batch_id=v_foundry or canonical_outsourced_batch_id=v_outsourced)
    order by created_at desc,id desc limit 1;
  select count(*) into v_count from public.lab_requests where company_id=v_company
    and (canonical_foundry_batch_id=v_foundry or canonical_outsourced_batch_id=v_outsourced);
  select coalesce(jsonb_agg(to_jsonb(lab) order by lab.created_at desc,lab.id desc),'[]'::jsonb) into v_rows from (
    select id,request_number,sample_ref,status,decision,created_at
    from public.lab_requests where company_id=v_company
      and (canonical_foundry_batch_id=v_foundry or canonical_outsourced_batch_id=v_outsourced)
    order by created_at desc,id desc limit 10 offset (p_page-1)*10
  ) lab;
  return jsonb_build_object('held',coalesce(v_legacy_hold,false) or private.fs_physical_billet_lab_hold(v_company,v_foundry,v_outsourced),
    'total',v_count,'rows',v_rows);
end $$;
revoke all on function public.get_physical_billet_laboratory(text,uuid,integer) from public,anon;
grant execute on function public.get_physical_billet_laboratory(text,uuid,integer) to authenticated;

-- Extend the existing reviewed command without copying or replacing its unrelated actions.
do $patch$
declare item record; definition text; updated text;
begin
  for item in select * from (values
    ('private.specialist_spec()'::regprocedure,
      $old$["production_job_id","billet_batch_id","material_note","estimated_charge"]$old$,
      $new$["production_job_id","billet_batch_id","canonical_foundry_batch_id","canonical_outsourced_batch_id","material_note","estimated_charge"]$new$),
    ('private.specialist_lookup(uuid,uuid,text,jsonb)'::regprocedure,
      $old$when 'billets' then private.specialist_read_allowed(p_role,'lab')$old$,
      $new$when 'billets' then private.specialist_read_allowed(p_role,'lab')
    when 'cast_billet_lot' then private.specialist_read_allowed(p_role,'lab')
    when 'purchased_billet_lot' then private.specialist_read_allowed(p_role,'lab')$new$),
    ('private.specialist_lookup(uuid,uuid,text,jsonb)'::regprocedure,
      $old$elsif k='billets' then$old$,
      $new$elsif k in ('cast_billet_lot','purchased_billet_lot') then
    select coalesce(jsonb_agg(jsonb_build_object('value',lot.id,'label',lot.batch_number,
      'context',concat_ws(' ',lot.alloy,lot.temper)) order by lower(lot.batch_number),lot.id),'[]'::jsonb) into v_res
    from (select * from private.fs_laboratory_billet_lots(p_company,k,v_sel)
      where s='' or position(s in lower(concat_ws(' ',batch_number,alloy,temper)))>0
      order by lower(batch_number),id limit 20) lot;
  elsif k='billets' then$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$v_a text:=p_m->>'action'; v_req public.lab_requests;$old$,
      $new$v_a text:=p_m->>'action'; v_req public.lab_requests; v_lot jsonb; v_lot_id uuid; v_previous_tests jsonb; v_previous_request uuid;$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$v_kind:=private.specialist_choice(p_m,'material_kind',array['production_job','billet_batch','other']);
    if (v_kind='production_job')<>(p_m ? 'production_job_id') or (v_kind='billet_batch')<>(p_m ? 'billet_batch_id') then raise exception 'NOV: Identify the material: a production job, a billet batch, or a description for other material.'; end if;$old$,
      $new$v_kind:=private.specialist_choice(p_m,'material_kind',array['production_job','billet_batch','cast_billet_lot','purchased_billet_lot','other']);
    if (v_kind='production_job')<>(p_m ? 'production_job_id') or (v_kind='billet_batch')<>(p_m ? 'billet_batch_id') then
      raise exception 'NOV: Identify the material: a production job, a billet batch, or a description for other material.';
    end if;
    if (v_kind='cast_billet_lot')<>(p_m ? 'canonical_foundry_batch_id')
      or (v_kind='purchased_billet_lot')<>(p_m ? 'canonical_outsourced_batch_id') then
      raise exception 'NOV: Select the exact material identity for the sample.';
    end if;$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$elsif not (p_m ? 'material_note') then raise exception 'NOV: Describe the material being tested.'; end if;$old$,
      $new$elsif v_kind in ('cast_billet_lot','purchased_billet_lot') then
      v_lot_id:=private.specialist_uuid(p_m,case when v_kind='cast_billet_lot' then 'canonical_foundry_batch_id' else 'canonical_outsourced_batch_id' end);
      if p_lock and v_kind='cast_billet_lot' then
        perform 1 from public.foundry_batches where id=v_lot_id and company_id=p_company for share nowait;
      elsif p_lock then
        perform 1 from public.outsourced_billet_batches where id=v_lot_id and company_id=p_company for share nowait;
      end if;
      select to_jsonb(lot) into v_lot from private.fs_laboratory_billet_lots(p_company,v_kind,v_lot_id) lot;
      if v_lot is null then raise exception 'NOV: Choose a physical lot from this company with recorded billets.'; end if;
    elsif not (p_m ? 'material_note') then raise exception 'NOV: Describe the material being tested.'; end if;$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$v_src:=jsonb_build_object('open',v_open);$old$,
      $new$v_src:=jsonb_build_object('open',v_open);
    if v_lot is not null then
      select id,tests into v_previous_request,v_previous_tests from public.lab_requests
        where company_id=p_company and lower(sample_ref)=lower(btrim(p_m->>'sample_ref')) and billet_batch_id is null
          and ((v_kind='cast_billet_lot' and canonical_foundry_batch_id=v_lot_id) or
               (v_kind='purchased_billet_lot' and canonical_outsourced_batch_id=v_lot_id))
        order by created_at desc,id desc limit 1;
      if v_previous_request is not null and
        (select jsonb_object_agg(test->>'code',test->>'method') from jsonb_array_elements(v_previous_tests) test) is distinct from
        (select jsonb_object_agg(test->>'code',btrim(test->>'method')) from jsonb_array_elements(p_m->'tests') test) then
        raise exception 'NOV: A replacement for this sample must retain its recorded tests and method revisions.';
      end if;
      v_src:=v_src||jsonb_build_object('physical_lot',v_lot,'previous_request',v_previous_request);
      v_facts:=v_facts||jsonb_build_object('Material',case when v_kind='cast_billet_lot' then 'Cast heat ' else 'Purchased billet lot ' end||
        (v_lot->>'batch_number'),'Alloy and temper',concat_ws(' ',v_lot->>'alloy',v_lot->>'temper'));
      v_effect:='Records this sample against the physical lot and holds its future allocation, issue and use until quality review clears it.';
    end if;$new$),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$material_note,lab_vendor_id,tests,promised_date,estimated_charge,created_by)
    values(p_request,p_company,v_num,btrim(p_mutation->>'sample_ref'),p_mutation->>'material_kind',nullif(p_mutation->>'production_job_id','')::uuid,nullif(p_mutation->>'billet_batch_id','')::uuid,$old$,
      $new$canonical_foundry_batch_id,canonical_outsourced_batch_id,material_note,lab_vendor_id,tests,promised_date,estimated_charge,created_by)
    values(p_request,p_company,v_num,btrim(p_mutation->>'sample_ref'),p_mutation->>'material_kind',nullif(p_mutation->>'production_job_id','')::uuid,nullif(p_mutation->>'billet_batch_id','')::uuid,
      (p_mutation->>'canonical_foundry_batch_id')::uuid,(p_mutation->>'canonical_outsourced_batch_id')::uuid,$new$),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$material_note,lab_vendor_id,tests,promised_date,estimated_charge,retest_of,created_by)
      values(p_request,p_company,v_num,v_req.sample_ref,v_req.material_kind,v_req.production_job_id,v_req.billet_batch_id,v_req.material_note,$old$,
      $new$canonical_foundry_batch_id,canonical_outsourced_batch_id,material_note,lab_vendor_id,tests,promised_date,estimated_charge,retest_of,created_by)
      values(p_request,p_company,v_num,v_req.sample_ref,v_req.material_kind,v_req.production_job_id,v_req.billet_batch_id,
        v_req.canonical_foundry_batch_id,v_req.canonical_outsourced_batch_id,v_req.material_note,$new$),
    ('private.specialist_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$when 'billet_batch' then 'billet batch '||bb.batch_number else coalesce(lr.material_note,'other material') end$old$,
      $new$when 'billet_batch' then 'billet batch '||bb.batch_number
            when 'cast_billet_lot' then 'cast heat '||fb.batch_number
            when 'purchased_billet_lot' then 'purchased billet lot '||ob.batch_number
            else coalesce(lr.material_note,'other material') end$new$),
    ('private.specialist_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$'source_href',case when od.id is not null then '/orders/'||od.id end,
        'details',jsonb_build_object('request_id',lr.id$old$,
      $new$'source_href',case when od.id is not null then '/orders/'||od.id
          when p_role in ('owner','admin','quality','factory_manager','production_manager') and fb.id is not null then '/foundry/'||fb.id
          when p_role in ('owner','admin','quality','factory_manager','production_manager') and ob.id is not null then '/foundry/outsourced-billets/'||ob.id end,
        'details',jsonb_build_object('request_id',lr.id$new$),
    ('private.specialist_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$'billet_batch',bb.batch_number,
          'material_note',lr.material_note$old$,
      $new$'billet_batch',bb.batch_number,'physical_lot',coalesce(fb.batch_number,ob.batch_number),
          'material_note',lr.material_note$new$),
    ('private.specialist_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$left join public.billet_batches bb on bb.id=lr.billet_batch_id and bb.company_id=lr.company_id$old$,
      $new$left join public.billet_batches bb on bb.id=lr.billet_batch_id and bb.company_id=lr.company_id
      left join public.foundry_batches fb on (fb.company_id,fb.id)=(lr.company_id,lr.canonical_foundry_batch_id)
      left join public.outsourced_billet_batches ob on (ob.company_id,ob.id)=(lr.company_id,lr.canonical_outsourced_batch_id)$new$),
    ('public.get_manual_billet_allocation_options(uuid,text,integer)'::regprocedure,
      $old$v_header:=jsonb_build_object('id',v_billet.id,$old$,
      $new$if private.fs_physical_billet_lab_hold(v_company,v_billet.foundry_batch_id,v_billet.outsourced_batch_id) then
    raise exception 'Physical billet lot is held for laboratory review' using errcode='23514';
  end if;
  v_header:=jsonb_build_object('id',v_billet.id,$new$),
    ('public.allocate_billets_by_priority(uuid)'::regprocedure,
      $old$and billet_diameter_inch=v_current.billet_diameter_inch
      order by$old$,
      $new$and billet_diameter_inch=v_current.billet_diameter_inch
        and not private.fs_physical_billet_lab_hold(v_company_id,foundry_batch_id,outsourced_batch_id)
      order by$new$),
    ('public.get_billet_identity_reconciliation(integer,text)'::regprocedure,
      $old$when b.identity_receipt_disposition_id is not null and (certificate.id is null or certificate.reversed_at is not null) then 'incoming_hold'
        else private.fs_linked_billet_quality_state(b.status, latest.status, latest.decision)$old$,
      $new$when b.status is distinct from 'available' or
          (b.identity_receipt_disposition_id is not null and (certificate.id is null or certificate.reversed_at is not null)) then 'incoming_hold'
        when private.fs_physical_billet_lab_hold(v_company,l.foundry_batch_id,l.outsourced_batch_id) then 'laboratory_hold'
        else private.fs_linked_billet_quality_state(b.status, latest.status, latest.decision)$new$),
    ('private.assurance_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$'releases',(select coalesce(jsonb_agg(jsonb_build_object('batch_number',bb.batch_number,'kg',sr.quantity_kg,'at',sr.released_at) order by sr.released_at,sr.id),'[]'::jsonb)
            from public.incoming_stock_releases sr join public.billet_batches bb on bb.id=sr.billet_batch_id where sr.company_id=p_company and sr.receipt_line_id=l.id)$old$,
      $new$'releases',(select coalesce(jsonb_agg(jsonb_build_object('batch_number',bb.batch_number,'kg',sr.quantity_kg,'at',sr.released_at,
              'physical_lot',coalesce(fb.batch_number,ob.batch_number),
              'physical_href',case when p_role in ('owner','admin','production_manager','production','factory_manager','quality','viewer') then
                case when fb.id is not null then '/foundry/'||fb.id when ob.id is not null then '/foundry/outsourced-billets/'||ob.id end end)
              order by sr.released_at,sr.id),'[]'::jsonb)
            from public.incoming_stock_releases sr join public.billet_batches bb on (bb.company_id,bb.id)=(sr.company_id,sr.billet_batch_id)
            left join public.foundry_batches fb on (fb.company_id,fb.id)=(sr.company_id,sr.canonical_foundry_batch_id)
            left join public.outsourced_billet_batches ob on (ob.company_id,ob.id)=(sr.company_id,sr.canonical_outsourced_batch_id)
            where sr.company_id=p_company and sr.receipt_line_id=l.id)$new$)
  ) as fragments(target,original,replacement) loop
    definition:=replace(pg_get_functiondef(item.target),E'\r\n',E'\n');
    -- Fragments carry the checkout's line endings; compare them in the same LF form as the definition.
    if (length(definition)-length(replace(definition,replace(item.original,E'\r\n',E'\n'),'')))<>length(replace(item.original,E'\r\n',E'\n')) then
      raise exception 'Unexpected definition for % at %',item.target,left(item.original,100);
    end if;
    updated:=replace(definition,replace(item.original,E'\r\n',E'\n'),replace(item.replacement,E'\r\n',E'\n'));
    execute updated;
  end loop;
end $patch$;

commit;
