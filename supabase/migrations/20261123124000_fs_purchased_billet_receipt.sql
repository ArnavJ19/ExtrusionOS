begin;
set local lock_timeout='5s';

alter table public.outsourced_billet_batches
  add column purchase_receipt_line_id uuid,
  add column supplier_heat_number text,
  add column receipt_lot_label text,
  add constraint fs_purchased_billet_receipt_line_fk foreign key(company_id,purchase_receipt_line_id)
    references public.purchase_receipt_lines(company_id,id) on delete restrict,
  add constraint fs_purchased_billet_supplier_heat check (
    (purchase_receipt_line_id is null and supplier_heat_number is null and receipt_lot_label is null) or
    (purchase_receipt_line_id is not null and vendor_id is not null
      and supplier_heat_number is not null and length(btrim(supplier_heat_number)) between 2 and 40
      and receipt_lot_label is not null and receipt_lot_label ~ '^[A-Z0-9][A-Z0-9/_-]{1,39}$')
  );
create index fs_purchased_billet_receipt_line_idx on public.outsourced_billet_batches(company_id,purchase_receipt_line_id)
  where purchase_receipt_line_id is not null;
create unique index fs_purchased_billet_receipt_label_idx on public.outsourced_billet_batches(company_id,receipt_lot_label)
  where receipt_lot_label is not null;

create unique index fs_incoming_disposition_source_key on public.incoming_dispositions(company_id,receipt_line_id,id);
alter table public.incoming_stock_releases
  alter column billet_batch_id drop not null,
  add column receipt_acceptance_id uuid,
  add constraint fs_purchased_billet_receipt_acceptance_fk foreign key(company_id,receipt_line_id,receipt_acceptance_id)
    references public.incoming_dispositions(company_id,receipt_line_id,id) on delete restrict,
  add constraint fs_incoming_billet_release_has_source check (
    (billet_batch_id is not null and receipt_acceptance_id is null) or
    (billet_batch_id is null and receipt_acceptance_id is not null and canonical_outsourced_batch_id is not null)
  );
create unique index fs_purchased_billet_direct_release_once on public.incoming_stock_releases(company_id,canonical_outsourced_batch_id)
  where receipt_acceptance_id is not null;
create index fs_purchased_billet_acceptance_idx on public.incoming_stock_releases(company_id,receipt_acceptance_id)
  where receipt_acceptance_id is not null;

create function private.fs_protect_purchased_billet_receipt() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='INSERT' then
    if new.purchase_receipt_line_id is not null and current_user in ('anon','authenticated') then
      raise exception 'Use the reviewed incoming receipt to create this purchased billet lot' using errcode='42501';
    end if;
  elsif new.purchase_receipt_line_id is distinct from old.purchase_receipt_line_id or
      (old.purchase_receipt_line_id is not null and
        (to_jsonb(new)-'updated_at' is distinct from to_jsonb(old)-'updated_at')) then
    raise exception 'Purchased billet receipt details are fixed after release' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_protect_purchased_billet_receipt() from public,anon,authenticated;
create trigger fs_protect_purchased_billet_receipt before insert or update on public.outsourced_billet_batches
  for each row execute function private.fs_protect_purchased_billet_receipt();

create function private.fs_protect_purchased_billet_receipt_piece() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='INSERT' then
    if current_user in ('anon','authenticated') and exists(select 1 from public.outsourced_billet_batches
      where (company_id,id)=(new.company_id,new.outsourced_batch_id) and purchase_receipt_line_id is not null) then
      raise exception 'Create the measured billets through their reviewed receipt' using errcode='42501';
    end if;
    return new;
  end if;
  if not exists(select 1 from public.outsourced_billet_batches
    where (company_id,id) in ((new.company_id,new.outsourced_batch_id),(old.company_id,old.outsourced_batch_id))
      and purchase_receipt_line_id is not null) then return new; end if;
  if new.measured_weight_kg is distinct from old.measured_weight_kg and current_user in ('anon','authenticated') then
    raise exception 'Use the billet stock workflow to record a measurement correction' using errcode='42501';
  end if;
  if row(new.company_id,new.outsourced_batch_id,new.source_type,new.billet_number,new.billet_code,new.weight_kg,
        new.alloy,new.temper,new.billet_length_mm,new.billet_diameter_mm,new.billet_diameter_inch) is distinct from
     row(old.company_id,old.outsourced_batch_id,old.source_type,old.billet_number,old.billet_code,old.weight_kg,
        old.alloy,old.temper,old.billet_length_mm,old.billet_diameter_mm,old.billet_diameter_inch) then
    raise exception 'Received billet identity and original measurements are fixed after release' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_protect_purchased_billet_receipt_piece() from public,anon,authenticated;
create trigger fs_protect_purchased_billet_receipt_piece before insert or update on public.foundry_billets
  for each row execute function private.fs_protect_purchased_billet_receipt_piece();

create function private.fs_protect_purchased_billet_receipt_identity() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if exists(select 1 from public.outsourced_billet_batches
    where (company_id,id)=(new.company_id,new.outsourced_batch_id) and purchase_receipt_line_id is not null) then
    raise exception 'This purchased billet lot already has a reviewed receipt identity' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_protect_purchased_billet_receipt_identity() from public,anon,authenticated;
create trigger fs_protect_purchased_billet_receipt_identity before insert on public.billet_lot_identity_links
  for each row execute function private.fs_protect_purchased_billet_receipt_identity();

create function private.fs_purchased_billet_acceptance_remaining(p_decision public.incoming_dispositions) returns numeric
language sql stable set search_path=pg_catalog as $$
  select greatest(p_decision.quantity-coalesce(sum(release.quantity_kg),0),0)
  from public.incoming_stock_releases release
  left join public.billet_batches legacy on (legacy.company_id,legacy.id)=(release.company_id,release.billet_batch_id)
  where (release.company_id,release.receipt_line_id)=(p_decision.company_id,p_decision.receipt_line_id)
    and coalesce(release.receipt_acceptance_id,legacy.identity_receipt_disposition_id,p_decision.id)=p_decision.id
$$;
revoke all on function private.fs_purchased_billet_acceptance_remaining(public.incoming_dispositions) from public,anon,authenticated;

create function private.fs_review_purchased_billet_receipt(
  p_company uuid,p_line public.purchase_receipt_lines,p_mutation jsonb,p_balance jsonb,p_lock boolean
) returns jsonb language plpgsql set search_path=pg_catalog as $$
declare
  v_decision public.incoming_dispositions;
  v_po public.purchase_orders;
  v_receipt public.purchase_receipts;
  v_number text;
  v_heat text;
  v_alloy text;
  v_temper text;
  v_count integer;
  v_weight numeric;
  v_total numeric:=0;
  v_limit numeric;
  v_threshold numeric;
  v_weighbridge text;
  v_piece jsonb;
  v_diameter_inch numeric;
  v_diameter_mm numeric;
  v_length_mm numeric;
  v_remaining numeric;
begin
  if p_balance->>'unit' is distinct from 'kg' then raise exception 'NOV: Only purchase lines measured in kg can be released as billet stock.'; end if;
  if p_lock then
    perform 1 from public.incoming_dispositions where company_id=p_company and receipt_line_id=p_line.id
      and id=(p_mutation->>'receipt_acceptance_id')::uuid for share;
    perform 1 from public.purchase_orders where company_id=p_company and id=p_line.purchase_order_id for share;
  end if;
  select * into v_decision from public.incoming_dispositions where company_id=p_company and receipt_line_id=p_line.id
    and id=(p_mutation->>'receipt_acceptance_id')::uuid and reversed_at is null
    and disposition in ('accept','concession') and certificate_ref is not null;
  if not found then raise exception 'NOV: Select a current quality decision with a mill test certificate for this receipt line.'; end if;
  select * into v_po from public.purchase_orders where company_id=p_company and id=p_line.purchase_order_id;
  select * into v_receipt from public.purchase_receipts where company_id=p_company and id=p_line.receipt_id;
  if not exists(select 1 from public.vendors where company_id=p_company and id=v_po.vendor_id) then
    raise exception 'NOV: Verify the supplier on the purchase order before releasing the billets.';
  end if;

  v_number:=upper(private.assurance_text(p_mutation,'receipt_lot_label',2,40));
  v_heat:=private.assurance_text(p_mutation,'heat_number',2,40);
  v_alloy:=upper(private.assurance_text(p_mutation,'alloy',2,20));
  v_temper:=upper(private.assurance_text(p_mutation,'temper',1,10));
  if v_number !~ '^[A-Z0-9][A-Z0-9/_-]{1,39}$' or v_alloy !~ '^[A-Z0-9-]{2,20}$' or v_temper !~ '^[A-Z0-9]{1,10}$' then
    raise exception 'NOV: Use the billet lot number, alloy and temper recorded for this material.';
  end if;
  if exists(select 1 from public.billet_batches where company_id=p_company and upper(batch_number)=v_number) or
     exists(select 1 from public.outsourced_billet_batches where company_id=p_company
       and (receipt_lot_label=v_number or upper(batch_number)=v_number)) then
    raise exception 'NOV: Billet lot % already exists. Reconcile the receipt with the existing lot before posting stock.',v_number;
  end if;
  v_diameter_inch:=private.assurance_number(p_mutation,'diameter_inch',0.01,32,2);
  v_diameter_mm:=private.assurance_number(p_mutation,'diameter_mm',20,800,2);
  v_length_mm:=private.assurance_number(p_mutation,'length_mm',0.01,99999999.99,2);
  if jsonb_typeof(p_mutation->'billet_weights_kg') is distinct from 'array' then raise exception 'NOV: Enter measured weights for the billets.'; end if;
  v_count:=jsonb_array_length(p_mutation->'billet_weights_kg');
  if v_count not between 1 and 1000 then raise exception 'NOV: Enter from 1 to 1,000 measured billet weights per release.'; end if;
  for v_piece in select value from jsonb_array_elements(p_mutation->'billet_weights_kg') loop
    v_weight:=private.assurance_number(jsonb_build_object('billet_weight_kg',v_piece),'billet_weight_kg',0.001,1000000,3);
    v_total:=v_total+v_weight;
  end loop;
  v_remaining:=least((p_balance->>'releasable')::numeric,private.fs_purchased_billet_acceptance_remaining(v_decision));
  if v_total>v_remaining then
    raise exception 'NOV: Only % kg remains for this certificate. Earlier releases without a reconciled certificate are included in the balance.',trim_scale(greatest(v_remaining,0));
  end if;

  select metal_receipt_max_kg,metal_receipt_weighbridge_threshold_kg into v_limit,v_threshold
    from public.company_settings where company_id=p_company;
  v_limit:=coalesce(v_limit,60000);
  v_threshold:=coalesce(v_threshold,10000);
  if p_mutation ? 'weighbridge_reference' then
    v_weighbridge:=private.assurance_text(p_mutation,'weighbridge_reference',1,120);
  end if;
  if v_total>v_limit then raise exception 'NOV: The measured lot exceeds the company receipt limit of % kg.',trim_scale(v_limit); end if;
  if v_total>=v_threshold and v_weighbridge is null then raise exception 'NOV: A lot of % kg or more needs its weighbridge slip reference.',trim_scale(v_threshold); end if;
  return jsonb_build_object('approval',v_decision.id,'certificate',v_decision.certificate_ref,
    'supplier_id',v_po.vendor_id,'supplier',v_po.vendor_name_snapshot,'receipt_date',v_receipt.receipt_date,
    'receipt_reference',v_receipt.reference,'po_number',v_po.po_number,'remaining',v_remaining,'lot',v_number,
    'heat',v_heat,'alloy',v_alloy,'temper',v_temper,'count',v_count,'weight',v_total,
    'diameter_inch',v_diameter_inch,'diameter_mm',v_diameter_mm,'length_mm',v_length_mm,'weighbridge_reference',v_weighbridge);
end $$;
revoke all on function private.fs_review_purchased_billet_receipt(uuid,public.purchase_receipt_lines,jsonb,jsonb,boolean) from public,anon,authenticated;

create function private.fs_release_purchased_billet_receipt(p_company uuid,p_actor uuid,p_request uuid,p_mutation jsonb,p_context jsonb)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare
  v_line uuid:=(p_mutation->>'receipt_line_id')::uuid;
  v_review jsonb:=p_context->'source'->'physical';
  v_lot text:=v_review->>'lot';
  v_batch_number text;
  v_inch numeric:=(v_review->>'diameter_inch')::numeric;
  v_mm numeric:=(v_review->>'diameter_mm')::numeric;
  v_length numeric:=(v_review->>'length_mm')::numeric;
begin
  insert into public.outsourced_billet_batches(id,company_id,vendor_id,received_date,alloy,temper,billet_count,
    billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,weighbridge_reference,created_by,purchase_receipt_line_id,supplier_heat_number,receipt_lot_label)
  values(p_request,p_company,(v_review->>'supplier_id')::uuid,(v_review->>'receipt_date')::date,v_review->>'alloy',v_review->>'temper',
    (v_review->>'count')::integer,v_inch,v_mm,v_length,(v_review->>'weight')::numeric,v_review->>'weighbridge_reference',p_actor,v_line,v_review->>'heat',v_lot)
  returning batch_number into v_batch_number;

  insert into public.foundry_billets(company_id,source_type,outsourced_batch_id,billet_code,billet_number,
    billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,measured_weight_kg,status)
  select p_company,'outsourced',p_request,'OUT-'||v_batch_number||'-'||w.position,w.position::integer,
    v_inch,v_mm,v_length,v_review->>'alloy',v_review->>'temper',w.kg::numeric,w.kg::numeric,'cast'
    from jsonb_array_elements_text(p_mutation->'billet_weights_kg') with ordinality w(kg,position);

  insert into public.incoming_stock_releases(company_id,receipt_line_id,canonical_outsourced_batch_id,receipt_acceptance_id,quantity_kg,released_by)
  values(p_company,v_line,p_request,(v_review->>'approval')::uuid,(v_review->>'weight')::numeric,p_actor);
  perform private.assurance_record(p_company,'incoming',v_line,p_mutation->>'action',p_actor,btrim(p_mutation->>'note'),
    (p_context->'review'->'facts')||jsonb_build_object('Purchased lot ID',p_request,'Purchased lot number',v_batch_number,
      'Quality decision ID',v_review->>'approval'));
  return jsonb_build_object('label','Purchased billet lot '||v_batch_number||' released',
    'href','/tasks/assurance/incoming/'||v_line,'message','The measured billets are now in physical stores stock.');
end $$;
revoke all on function private.fs_release_purchased_billet_receipt(uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated;

create function private.fs_purchased_billet_receipt_current(p_company uuid,p_lot uuid) returns boolean
language sql stable set search_path=pg_catalog as $$
  select not exists(select 1 from public.outsourced_billet_batches lot
    where lot.company_id=p_company and lot.id=p_lot and lot.purchase_receipt_line_id is not null
      and not exists(select 1 from public.incoming_stock_releases r join public.incoming_dispositions d
        on (d.company_id,d.receipt_line_id,d.id)=(r.company_id,r.receipt_line_id,r.receipt_acceptance_id)
        where (r.company_id,r.canonical_outsourced_batch_id,r.receipt_line_id)=(lot.company_id,lot.id,lot.purchase_receipt_line_id)
          and d.disposition in ('accept','concession') and d.certificate_ref is not null and d.reversed_at is null))
$$;
revoke all on function private.fs_purchased_billet_receipt_current(uuid,uuid) from public,anon,authenticated;

create or replace function public.handle_available_billet_allocation() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  -- Stores records the receipt. Allocation keeps its existing Production permissions.
  if tg_op='INSERT' and exists(select 1 from public.outsourced_billet_batches
    where (company_id,id)=(new.company_id,new.outsourced_batch_id) and purchase_receipt_line_id is not null) then
    return new;
  end if;
  if new.status='cast' and new.order_id is null then
    perform public.allocate_billets_by_priority(new.company_id);
  end if;
  return new;
end $$;

-- Keep the installed assurance commands, trigger grants and legacy behaviours.
do $patch$
declare item record; definition text;
begin
  for item in select * from (values
    ('private.assurance_action_allowed(text,text)'::regprocedure,
      $old$when p_action='incoming.release' then$old$,
      $new$when p_action in ('incoming.release','incoming.release_physical') then$new$),
    ('private.assurance_assert_shape(jsonb)'::regprocedure,
      $old$when 'incoming.release' then array['receipt_line_id','quantity_kg','batch_number','alloy','temper']$old$,
      $new$when 'incoming.release' then array['receipt_line_id','quantity_kg','batch_number','alloy','temper']
    when 'incoming.release_physical' then array['receipt_line_id','receipt_acceptance_id','receipt_lot_label','alloy','temper','heat_number','diameter_inch','diameter_mm','length_mm','billet_weights_kg']$new$),
    ('private.assurance_assert_shape(jsonb)'::regprocedure,
      $old$when 'incoming.release' then array['diameter_mm','heat_number']$old$,
      $new$when 'incoming.release' then array['diameter_mm','heat_number']
    when 'incoming.release_physical' then array['weighbridge_reference']$new$),
    ('private.assurance_context(uuid,uuid,jsonb,boolean)'::regprocedure,
      $old$elsif a in ('incoming.dispose','incoming.return','incoming.release','incoming.reverse') then$old$,
      $new$elsif a in ('incoming.dispose','incoming.return','incoming.release','incoming.release_physical','incoming.reverse') then$new$),
    ('private.assurance_context(uuid,uuid,jsonb,boolean)'::regprocedure,
      $old$    elsif a='incoming.release' then$old$,
      $new$    elsif a='incoming.release_physical' then
      v_val:=private.fs_review_purchased_billet_receipt(p_company,rl,p_mutation,v_bal,p_lock);
      v_source:=v_source||jsonb_build_object('physical',v_val);
      v_title:='Release measured purchased billets';
      v_effect:='Records each measured billet in physical stores stock against the selected supplier certificate and receipt line.';
      v_facts:=v_facts||jsonb_build_object('Receipt lot label',v_val->>'lot','Supplier',v_val->>'supplier',
        'Supplier heat',v_val->>'heat','Mill test certificate',v_val->>'certificate','Receipt',coalesce(v_val->>'receipt_reference',v_val->>'receipt_date'),
        'Billets',v_val->>'count','Quantity',trim_scale((v_val->>'weight')::numeric)||' kg',
        'Alloy and temper',(v_val->>'alloy')||' '||(v_val->>'temper'),'Nominal diameter (in)',v_val->>'diameter_inch',
        'Measured diameter (mm)',v_val->>'diameter_mm','Billet length (mm)',v_val->>'length_mm');
      if v_val->>'weighbridge_reference' is not null then v_facts:=v_facts||jsonb_build_object('Weighbridge slip',v_val->>'weighbridge_reference'); end if;
    elsif a='incoming.release' then$new$),
    ('private.assurance_context(uuid,uuid,jsonb,boolean)'::regprocedure,
      $old$      if idp.disposition in ('accept','concession') and (v_bal->>'accepted')$old$,
      $new$      if exists(select 1 from public.incoming_stock_releases where company_id=p_company and receipt_acceptance_id=idp.id) then
        raise exception 'NOV: A physical billet lot depends on this certificate. Reconcile the released stock before reversing it.';
      end if;
      if idp.disposition in ('accept','concession') and (v_bal->>'accepted')$new$),
    ('private.assurance_context(uuid,uuid,jsonb,boolean)'::regprocedure,
      $old$      if exists(select 1 from public.billet_batches where company_id=p_company and upper(batch_number)=v_text) then$old$,
      $new$      if exists(select 1 from public.billet_batches where company_id=p_company and upper(batch_number)=v_text)
        or exists(select 1 from public.outsourced_billet_batches where company_id=p_company and purchase_receipt_line_id is not null
          and (receipt_lot_label=v_text or upper(batch_number)=v_text)) then$new$),
    ('private.assurance_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$  elsif a='incoming.release' then$old$,
      $new$  elsif a='incoming.release_physical' then
    return private.fs_release_purchased_billet_receipt(p_company,p_actor,p_request,p_mutation,p_context);
  elsif a='incoming.release' then$new$),
    ('private.assurance_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$'certificate_ref',d.certificate_ref,'evidence',d.evidence,$old$,
      $new$'certificate_ref',d.certificate_ref,'evidence',d.evidence,
              'billet_releasable',case when p_id is not null and pol.unit='kg' and d.reversed_at is null
                  and d.disposition in ('accept','concession') and d.certificate_ref is not null
                then least((b->>'releasable')::numeric,private.fs_purchased_billet_acceptance_remaining(d)) end,$new$),
    ('private.assurance_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$'batch_number',bb.batch_number,'kg',sr.quantity_kg,'at',sr.released_at,$old$,
      $new$'batch_number',coalesce(bb.batch_number,ob.batch_number),'kg',sr.quantity_kg,'at',sr.released_at,
              'receipt_lot_label',ob.receipt_lot_label,'supplier_heat',ob.supplier_heat_number,'certificate_ref',certificate.certificate_ref,$new$),
    ('private.assurance_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$from public.incoming_stock_releases sr join public.billet_batches bb$old$,
      $new$from public.incoming_stock_releases sr left join public.billet_batches bb$new$),
    ('private.assurance_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$where sr.company_id=p_company and sr.receipt_line_id=l.id))),$old$,
      $new$left join public.incoming_dispositions certificate on (certificate.company_id,certificate.id)=(sr.company_id,sr.receipt_acceptance_id)
            where sr.company_id=p_company and sr.receipt_line_id=l.id))),$new$),
    ('private.fs_bind_canonical_billet_lot()'::regprocedure,
      $old$  if new.billet_batch_id is not null then$old$,
      $new$  if tg_table_name='incoming_stock_releases' then
    if tg_op='UPDATE' and (old.billet_batch_id is null or new.billet_batch_id is null) then
      if new is distinct from old then raise exception 'A physical billet receipt release cannot be reassigned' using errcode='23514'; end if;
      return new;
    end if;
    if new.billet_batch_id is null then
      if not exists(select 1 from public.outsourced_billet_batches lot join public.incoming_dispositions d
        on (d.company_id,d.receipt_line_id)=(lot.company_id,lot.purchase_receipt_line_id)
        where (lot.company_id,lot.id,lot.purchase_receipt_line_id,lot.weight_kg)=
          (new.company_id,new.canonical_outsourced_batch_id,new.receipt_line_id,new.quantity_kg)
          and d.id=new.receipt_acceptance_id and d.reversed_at is null
          and d.disposition in ('accept','concession') and d.certificate_ref is not null) then
        raise exception 'A purchased lot release needs the certified receipt source and its exact weight' using errcode='23514';
      end if;
      return new;
    end if;
  end if;
  if new.billet_batch_id is not null then$new$),
    ('public.sync_outsourced_billets()'::regprocedure,
      $old$  if new.status = 'cancelled' then$old$,
      $new$  if new.purchase_receipt_line_id is not null then return new; end if;
  if new.status = 'cancelled' then$new$),
    ('public.sync_outsourced_billet_expense()'::regprocedure,
      $old$  if pg_trigger_depth() > 1 then return coalesce(new, old); end if;$old$,
      $new$  if pg_trigger_depth() > 1 then return coalesce(new, old); end if;
  if tg_op='DELETE' and old.purchase_receipt_line_id is not null then return old; end if;
  if tg_op<>'DELETE' and new.purchase_receipt_line_id is not null then return new; end if;$new$),
    ('private.fs_assert_billet_lot_quality(uuid,uuid,uuid)'::regprocedure,
      $old$  if p_outsourced is not null and v_acceptance is not null then$old$,
      $new$  if not private.fs_purchased_billet_receipt_current(p_company,p_outsourced) then
    raise exception 'Physical billet is held because its receipt certificate is unavailable or reversed' using errcode='23514';
  end if;
  if p_outsourced is not null and v_acceptance is not null then$new$),
    ('public.get_manual_billet_allocation_options(uuid,text,integer)'::regprocedure,
      $old$  if private.fs_physical_billet_lab_hold(v_company,v_billet.foundry_batch_id,v_billet.outsourced_batch_id) then$old$,
      $new$  if not private.fs_purchased_billet_receipt_current(v_company,v_billet.outsourced_batch_id) then
    raise exception 'Physical billet is held because its receipt certificate is unavailable or reversed' using errcode='23514';
  end if;
  if private.fs_physical_billet_lab_hold(v_company,v_billet.foundry_batch_id,v_billet.outsourced_batch_id) then$new$),
    ('public.allocate_billets_by_priority(uuid)'::regprocedure,
      $old$and not private.fs_physical_billet_lab_hold(v_company_id,foundry_batch_id,outsourced_batch_id)$old$,
      $new$and private.fs_purchased_billet_receipt_current(v_company_id,outsourced_batch_id)
        and not private.fs_physical_billet_lab_hold(v_company_id,foundry_batch_id,outsourced_batch_id)$new$),
    ('private.trace_step(uuid,text,uuid,boolean)'::regprocedure,
      $old$elsif p_type='receipt_line' then return query select 'billet_batch',r.billet_batch_id,$old$,
      $new$elsif p_type='receipt_line' then return query select
      case when r.canonical_outsourced_batch_id is not null then 'outsourced_batch'
        when r.canonical_foundry_batch_id is not null then 'foundry_batch' else 'billet_batch' end,
      coalesce(r.canonical_outsourced_batch_id,r.canonical_foundry_batch_id,r.billet_batch_id),$new$),
    ('private.trace_step(uuid,text,uuid,boolean)'::regprocedure,
      $old$elsif p_type='billet_batch' then return query select 'receipt_line',$old$,
      $new$elsif p_type in ('outsourced_batch','foundry_batch') then return query
      select 'receipt_line',r.receipt_line_id,'released_as',r.quantity_kg from public.incoming_stock_releases r where r.company_id=p_company
        and (case p_type when 'outsourced_batch' then r.canonical_outsourced_batch_id else r.canonical_foundry_batch_id end)=p_id;
    elsif p_type='billet_batch' then return query select 'receipt_line',$new$)
  ) as fragments(target,original,replacement) loop
    definition:=replace(pg_get_functiondef(item.target),E'\r\n',E'\n');
    -- Fragments carry the checkout's line endings; compare them in the same LF form as the definition.
    if length(definition)-length(replace(definition,replace(item.original,E'\r\n',E'\n'),''))<>length(replace(item.original,E'\r\n',E'\n')) then
      raise exception 'Unexpected definition for % at %',item.target,left(item.original,100);
    end if;
    execute replace(definition,replace(item.original,E'\r\n',E'\n'),replace(item.replacement,E'\r\n',E'\n'));
  end loop;
end $patch$;

commit;
