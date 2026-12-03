begin;
set local lock_timeout = '5s';

-- RLS on the pieces, ledger accounts and movements applies to dashboard callers.
create view private.fs_physical_billet_balances with (security_invoker=true) as
select b.company_id,b.id,b.foundry_batch_id,b.outsourced_batch_id,b.source_type,b.status,
  b.order_id,b.allocation_requirement_id,b.production_job_id,b.billet_diameter_inch,
  upper(btrim(b.alloy)) alloy,upper(btrim(b.temper)) temper,
  a.observed_opening_quantity+coalesce(m.quantity,0) on_hand_kg
from public.foundry_billets b
join public.stock_ledger_accounts a on (a.company_id,a.foundry_billet_id)=(b.company_id,b.id)
left join lateral (
  select sum(movement.quantity) quantity from public.stock_movements movement
  where (movement.company_id,movement.account_id)=(a.company_id,a.id)
) m on true
where b.status in ('cast','allocated');
revoke all on private.fs_physical_billet_balances from public,anon,authenticated;
grant select on private.fs_physical_billet_balances to authenticated;

create or replace function public.get_stock_snapshot() returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
  with billets as materialized (
    select * from private.fs_physical_billet_balances
    where company_id=(select private.get_current_user_company_id()) and on_hand_kg>0
  ), open_reservations as (
    select r.profile_stock_batch_id,
      sum(greatest(coalesce(r.initial_reserved_weight_kg,r.reserved_weight_kg)-coalesce(c.kg,0),0)) kg,
      sum(greatest(coalesce(r.initial_reserved_pieces,r.reserved_pieces,0)-coalesce(c.pieces,0),0)) pieces
    from public.profile_stock_reservations r
    left join lateral (
      select sum(x.consumed_weight_kg) kg,sum(coalesce(x.consumed_pieces,0)) pieces
      from public.profile_stock_consumptions x where x.reservation_id=r.id and x.company_id=r.company_id
    ) c on true
    where r.status='active'
    group by r.profile_stock_batch_id
  ), stock as (
    select b.*,coalesce(r.kg,0) reserved_kg,coalesce(r.pieces,0) reserved_pieces
    from public.profile_stock_batches b left join open_reservations r on r.profile_stock_batch_id=b.id
    where b.dealer_id is null
  )
  select jsonb_build_object(
    'billetKg',coalesce((select sum(on_hand_kg) from billets),0),
    'billetBatchCount',(select count(distinct (source_type,coalesce(foundry_batch_id,outsourced_batch_id))) from billets),
    'billetPieceCount',(select count(*) from billets),
    'billetUnmappedLegacyCount',case when (select private.get_current_user_role()) in
      ('owner','admin','inventory_manager','production_manager','factory_manager','quality') then (
        select count(*) from public.billet_batches old
        where old.company_id=(select private.get_current_user_company_id())
          and old.status in ('available','reserved') and old.available_weight_kg>0
          and not exists(select 1 from public.billet_lot_identity_links l
            where (l.company_id,l.legacy_billet_batch_id)=(old.company_id,old.id))
      ) end,
    'billetByAlloy',coalesce((
      select jsonb_agg(jsonb_build_object('alloy',alloy,'kg',kg) order by kg desc,alloy)
      from (select coalesce(nullif(alloy,''),'UNSPECIFIED') alloy,sum(on_hand_kg) kg from billets group by 1) b
    ),'[]'::jsonb),
    'finishedKg',coalesce((select sum(greatest(total_weight_kg-reserved_kg,0)) from stock where status in ('available','reserved') and qc_status in ('released','not_required')),0),
    'finishedPieces',coalesce((select sum(greatest(quantity_pieces-reserved_pieces,0)) from stock where status in ('available','reserved') and qc_status in ('released','not_required')),0),
    'reservedKg',coalesce((select sum(reserved_kg) from stock),0),
    'holdKg',coalesce((select sum(total_weight_kg) from stock where qc_status='on_hold' and status in ('available','reserved')),0),
    'finishedByFinish',coalesce((
      select jsonb_agg(jsonb_build_object('finish',finish,'kg',kg) order by kg desc)
      from (select coalesce(nullif(btrim(finish),''),'Mill finish') finish,sum(greatest(total_weight_kg-reserved_kg,0)) kg
        from stock where status in ('available','reserved') and qc_status in ('released','not_required') group by 1) f
    ),'[]'::jsonb),
    'consumableItemCount',(select count(*) from public.inventory_items where is_active),
    'lowItemCount',(select count(*) from public.inventory_items where is_active and current_stock<=reorder_level),
    'outOfStockCount',(select count(*) from public.inventory_items where is_active and current_stock<=0)
  )
$$;

-- Evaluate lot gates once per free lot and temper. Stock reports can still show held pieces on hand.
create function private.fs_purchasing_billet_stock(p_company uuid,p_alloy text,p_diameter numeric)
returns table(batch text,temper text,kg numeric,pieces bigint)
language sql stable set search_path=pg_catalog as $$
  with free_lots as materialized (
    select b.company_id,b.foundry_batch_id,b.outsourced_batch_id,b.source_type,b.temper,
      sum(b.on_hand_kg) kg,count(*) pieces
    from private.fs_physical_billet_balances b
    where b.company_id=p_company and b.status='cast' and b.on_hand_kg>0
      and b.alloy=p_alloy and b.billet_diameter_inch=p_diameter
      and b.order_id is null and b.allocation_requirement_id is null and b.production_job_id is null
    group by b.company_id,b.foundry_batch_id,b.outsourced_batch_id,b.source_type,b.temper
  )
  select coalesce(cast_lot.batch_number,purchased.batch_number),s.temper,s.kg,s.pieces
  from free_lots s
  left join public.foundry_batches cast_lot on (cast_lot.company_id,cast_lot.id)=(s.company_id,s.foundry_batch_id)
  left join public.outsourced_billet_batches purchased on (purchased.company_id,purchased.id)=(s.company_id,s.outsourced_batch_id)
  left join public.billet_lot_identity_links link on link.company_id=s.company_id
    and (link.foundry_batch_id=s.foundry_batch_id or link.outsourced_batch_id=s.outsourced_batch_id)
  left join public.billet_batches legacy on (legacy.company_id,legacy.id)=(link.company_id,link.legacy_billet_batch_id)
  left join lateral (
    select status,decision from public.lab_requests
    where (company_id,billet_batch_id)=(link.company_id,link.legacy_billet_batch_id) and status<>'cancelled'
    order by created_at desc,id desc limit 1
  ) lab on true
  where ((s.source_type='in_house' and cast_lot.status in ('ready','issued')
      and private.fs_batch_chemistry_releasable(cast_lot.id,s.company_id))
    or (s.source_type='outsourced' and purchased.status='received'
      and private.fs_purchased_billet_receipt_current(s.company_id,purchased.id)))
    and not private.fs_physical_billet_lab_hold(s.company_id,s.foundry_batch_id,s.outsourced_batch_id)
    and (link.id is null or (
      private.fs_linked_billet_quality_state(legacy.status,lab.status,lab.decision)='linked_checks_clear'
      and (purchased.id is null or legacy.identity_receipt_disposition_id is null or exists(
        select 1 from public.incoming_dispositions d
        where (d.company_id,d.id)=(legacy.company_id,legacy.identity_receipt_disposition_id) and d.reversed_at is null
      ))
    ))
$$;
revoke all on function private.fs_purchasing_billet_stock(uuid,text,numeric) from public,anon,authenticated;

create or replace function private.control_billet_plan(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  v_groups jsonb:='[]'::jsonb;
  g record;
  v_free numeric;
  v_free_rows jsonb;
  v_demand_coverage numeric;
  v_coverage numeric;
  v_open numeric;
  v_tentative numeric;
  v_supply jsonb;
  p public.procurement_policies;
  v_net numeric;
  v_proposed numeric;
  v_warnings jsonb;
  v_unmapped bigint;
  v_covered integer:=0;
begin
  for g in
    with requirements as materialized (
      select upper(btrim(r.alloy)) alloy,r.billet_diameter_inch diameter,nullif(upper(btrim(r.temper)),'') temper,
        r.id requirement_id,r.billets_short,round(r.billets_short*r.billet_weight_kg,3) kg,
        o.id,o.order_number,o.expected_dispatch_date need_by
      from public.order_billet_requirements r join public.orders o on (o.company_id,o.id)=(r.company_id,r.order_id)
      where r.company_id=p_company and o.deleted_at is null and r.status<>'cancelled'
        and o.current_stage not in ('closed','cancelled','dispatched','delivered','payment_pending')
        and r.billets_short>0 and r.billet_weight_kg>0
    ), grades as (
      select alloy,diameter,temper,sum(kg) needed from requirements where temper is not null group by alloy,diameter,temper
    )
    select r.alloy,r.diameter,sum(r.kg) demand_kg,min(r.need_by) need_by,
      count(*) filter(where r.need_by is null) undated,count(*) filter(where r.temper is null) unknown_temper,
      jsonb_agg(jsonb_build_object('order_id',r.id,'order_number',r.order_number,'requirement_id',r.requirement_id,'kg',r.kg,
        'billets_short',r.billets_short,'need_by',r.need_by) order by r.need_by nulls last,r.order_number,r.requirement_id) orders,
      coalesce((select jsonb_object_agg(temper,needed) from grades where (alloy,diameter)=(r.alloy,r.diameter)),'{}'::jsonb) temper_demand
    from requirements r group by r.alloy,r.diameter order by r.alloy,r.diameter
  loop
    with stock as materialized (
      select * from private.fs_purchasing_billet_stock(p_company,g.alloy,g.diameter) s
      where g.temper_demand ? s.temper
    ), by_temper as (
      select temper,sum(kg) kg from stock group by temper
    )
    select coalesce((select sum(kg) from by_temper),0),
      coalesce((select sum(least(kg,(g.temper_demand->>temper)::numeric)) from by_temper),0),
      coalesce((select jsonb_agg(jsonb_build_object('batch',batch,'temper',temper,'kg',kg,'pieces',pieces)
        order by batch,temper) from stock),'[]'::jsonb)
    into v_free,v_demand_coverage,v_free_rows;

    select count(*) into v_unmapped from public.billet_batches legacy
    where legacy.company_id=p_company and legacy.status in ('available','reserved') and legacy.available_weight_kg>0
      and upper(btrim(legacy.alloy))=g.alloy and (legacy.diameter_mm is null or abs(legacy.diameter_mm-g.diameter*25.4)<=1)
      and not exists(select 1 from public.billet_lot_identity_links l
        where (l.company_id,l.legacy_billet_batch_id)=(legacy.company_id,legacy.id));

    select coalesce(sum(remaining) filter(where po_status='open'),0),coalesce(sum(remaining) filter(where po_status='draft'),0),
      coalesce(jsonb_agg(jsonb_build_object('po_number',po_number,'status',po_status,'remaining_kg',remaining)
        order by po_number) filter(where remaining>0),'[]'::jsonb)
    into v_open,v_tentative,v_supply from (
      select po.po_number,po.status po_status,greatest(l.ordered_quantity-coalesce((
        select sum(rl.received_quantity) from public.purchase_receipt_lines rl
        where rl.company_id=l.company_id and rl.purchase_order_line_id=l.id),0),0) remaining
      from public.procurement_supply_links s join public.purchase_order_lines l on (l.company_id,l.id)=(s.company_id,s.purchase_order_line_id)
      join public.purchase_orders po on (po.company_id,po.id)=(l.company_id,l.purchase_order_id)
      where s.company_id=p_company and upper(s.alloy)=g.alloy and s.diameter_inch=g.diameter and lower(btrim(l.unit))='kg'
    ) x;

    select * into p from public.procurement_policies where company_id=p_company and upper(alloy)=g.alloy and diameter_inch=g.diameter;
    -- Extra weight of one temper can cover safety stock, but cannot cover orders for another.
    v_coverage:=v_demand_coverage+least(coalesce(p.safety_stock_kg,0),v_free-v_demand_coverage);
    v_net:=round(g.demand_kg+coalesce(p.safety_stock_kg,0)-v_coverage-v_open,3);
    if v_net<=0 then v_covered:=v_covered+1; continue; end if;
    v_warnings:='[]'::jsonb;
    if p.id is null then v_warnings:=v_warnings||jsonb_build_array('No approved purchasing policy: lead time, minimum order and pack size are not applied.'); end if;
    if g.undated>0 then v_warnings:=v_warnings||jsonb_build_array(format('%s order(s) have no dispatch date; their need-by date is unknown.',g.undated)); end if;
    if g.unknown_temper>0 then v_warnings:=v_warnings||jsonb_build_array(format('%s requirement(s) need a recorded temper to match physical billet stock.',g.unknown_temper)); end if;
    if v_unmapped>0 then v_warnings:=v_warnings||jsonb_build_array(format('%s historical %s lot(s) need physical reconciliation before they can contribute stock.',v_unmapped,g.alloy)); end if;
    if v_free>v_coverage then v_warnings:=v_warnings||jsonb_build_array('Surplus stock for one temper cannot cover orders requiring another temper.'); end if;
    if v_tentative>0 then v_warnings:=v_warnings||jsonb_build_array('Draft purchase orders are tentative and are not netted as confirmed supply.'); end if;
    v_proposed:=greatest(v_net,coalesce(p.min_order_kg,0));
    if p.pack_kg is not null then v_proposed:=ceil(v_proposed/p.pack_kg)*p.pack_kg; end if;
    v_groups:=v_groups||jsonb_build_array(jsonb_build_object('alloy',g.alloy,'diameter_inch',g.diameter,
      'demand_kg',g.demand_kg,'free_stock_kg',v_free,
      'open_supply_kg',v_open,'tentative_supply_kg',v_tentative,'safety_stock_kg',coalesce(p.safety_stock_kg,0),
      'net_shortage_kg',v_net,'proposed_kg',round(v_proposed,3),'need_by',g.need_by,'order_by',g.need_by-coalesce(p.lead_days,0),
      'demand',g.orders,'supply',jsonb_build_object('free_batches',v_free_rows,'covering_stock_kg',v_coverage,'purchase_orders',v_supply),
      'warnings',v_warnings,'policy',case when p.id is null then null else jsonb_build_object('lead_days',p.lead_days,
        'min_order_kg',p.min_order_kg,'pack_kg',p.pack_kg,'safety_stock_kg',p.safety_stock_kg,'revision',p.revision) end));
  end loop;
  return jsonb_build_object('shortages',v_groups,'covered_groups',v_covered);
end $$;

-- Keep the old action name resolvable for historical results and close both paths to a new write.
do $patch$
declare item record; definition text; branch_start integer; branch_end integer;
begin
  for item in select * from (values
    ('private.assurance_context(uuid,uuid,jsonb,boolean)'::regprocedure,
      E'\n    elsif a=''incoming.release'' then\n',E'\n    else\n      if exists(select 1 from public.incoming_stock_releases where company_id=p_company and receipt_acceptance_id=idp.id)'),
    ('private.assurance_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      E'\n  elsif a=''incoming.release'' then\n',E'\n  elsif a=''incoming.reverse'' then\n')
  ) as branches(target,start_marker,end_marker) loop
    definition:=replace(pg_get_functiondef(item.target),E'\r\n',E'\n');
    branch_start:=strpos(definition,item.start_marker);
    branch_end:=strpos(substring(definition from branch_start),item.end_marker);
    if branch_start=0 or branch_end<=length(item.start_marker) then
      raise exception 'Missing historical billet release branch in %',item.target;
    end if;
    execute overlay(definition placing item.start_marker||
      $message$      raise exception 'NOV: Open the receipt and use Release measured billets with the supplier certificate and individual weights.';$message$
      from branch_start for branch_end-1);
  end loop;
end $patch$;

do $patch$
declare item record; definition text;
begin
  for item in select * from (values
    ('private.control_rows(uuid,uuid,text,text,text,uuid)'::regprocedure,
      $old$'free_stock_kg',l.free_stock_kg,'open_supply_kg'$old$,
      $new$'free_stock_kg',l.free_stock_kg,'covering_stock_kg',l.supply->'covering_stock_kg','open_supply_kg'$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$    v_kind:=private.specialist_choice(p_m,'material_kind',array['production_job','billet_batch','cast_billet_lot','purchased_billet_lot','other']);$old$,
      $new$    if p_m->>'material_kind'='billet_batch' or p_m ? 'billet_batch_id' then
      raise exception 'NOV: Choose the exact cast heat or purchased lot. Review or retest a historical sample from its existing record.';
    end if;
    v_kind:=private.specialist_choice(p_m,'material_kind',array['production_job','cast_billet_lot','purchased_billet_lot','other']);$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$if (v_kind='production_job')<>(p_m ? 'production_job_id') or (v_kind='billet_batch')<>(p_m ? 'billet_batch_id') then
      raise exception 'NOV: Identify the material: a production job, a billet batch, or a description for other material.';$old$,
      $new$if (v_kind='production_job')<>(p_m ? 'production_job_id') then
      raise exception 'NOV: Identify the production job for the sample.';$new$),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$    elsif v_kind='billet_batch' then
      select * into v_bb from public.billet_batches where id=private.specialist_uuid(p_m,'billet_batch_id') and company_id=p_company;
      if v_bb.id is null then raise exception 'NOV: Choose a billet batch of this company.'; end if;
$old$,''),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$ when 'billet_batch' then 'Billet batch '||v_bb.batch_number$old$,''),
    ('private.specialist_ctx_lab(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$ v_bb public.billet_batches;$old$,''),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$production_job_id,billet_batch_id,canonical_foundry_batch_id,canonical_outsourced_batch_id,material_note,lab_vendor_id,tests,promised_date,estimated_charge,created_by)
    values(p_request,p_company,v_num,btrim(p_mutation->>'sample_ref'),p_mutation->>'material_kind',nullif(p_mutation->>'production_job_id','')::uuid,nullif(p_mutation->>'billet_batch_id','')::uuid,$old$,
      $new$production_job_id,canonical_foundry_batch_id,canonical_outsourced_batch_id,material_note,lab_vendor_id,tests,promised_date,estimated_charge,created_by)
    values(p_request,p_company,v_num,btrim(p_mutation->>'sample_ref'),p_mutation->>'material_kind',nullif(p_mutation->>'production_job_id','')::uuid,$new$)
  ) as fragments(target,original,replacement) loop
    definition:=replace(pg_get_functiondef(item.target),E'\r\n',E'\n');
    if length(definition)-length(replace(definition,replace(item.original,E'\r\n',E'\n'),''))<>length(replace(item.original,E'\r\n',E'\n')) then
      raise exception 'Unexpected definition for % at %',item.target,left(item.original,100);
    end if;
    execute replace(definition,replace(item.original,E'\r\n',E'\n'),replace(item.replacement,E'\r\n',E'\n'));
  end loop;
end $patch$;
commit;
