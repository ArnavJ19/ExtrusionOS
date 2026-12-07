begin;
set local lock_timeout = '5s';

-- Make-to-stock estimates by alloy before press selection. Press planning uses measured diameter.
create function private.fs_released_billet_stock(
  p_company uuid,p_alloy text,p_diameter numeric,p_diameter_tolerance_mm numeric
)
returns table(batch text,temper text,kg numeric,pieces bigint)
language sql stable set search_path=pg_catalog as $$
  with free_lots as materialized (
    select b.company_id,b.foundry_batch_id,b.outsourced_batch_id,b.source_type,b.temper,
      sum(b.on_hand_kg) kg,count(*) pieces
    from private.fs_physical_billet_balances b
    left join public.foundry_billets piece on p_diameter_tolerance_mm is not null
      and (piece.company_id,piece.id)=(b.company_id,b.id)
    where b.company_id=p_company and b.status='cast' and b.on_hand_kg>0
      and b.alloy=p_alloy
      and (p_diameter is null
        or (p_diameter_tolerance_mm is null and b.billet_diameter_inch=p_diameter)
        or abs(piece.billet_diameter_mm-p_diameter*25.4)<=p_diameter_tolerance_mm)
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
revoke all on function private.fs_released_billet_stock(uuid,text,numeric,numeric) from public,anon,authenticated,service_role;

create or replace function private.fs_purchasing_billet_stock(p_company uuid,p_alloy text,p_diameter numeric)
returns table(batch text,temper text,kg numeric,pieces bigint)
language sql stable set search_path=pg_catalog as $$
  select * from private.fs_released_billet_stock(p_company,p_alloy,p_diameter,null)
  where p_diameter is not null
$$;
revoke all on function private.fs_purchasing_billet_stock(uuid,text,numeric) from public,anon,authenticated,service_role;

create or replace function private.fs_press_billet_free(p_company uuid,p_alloy text,p_diameter numeric)
returns numeric language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(sum(lot.kg),0)
  from private.fs_released_billet_stock(p_company,p_alloy,p_diameter,1) lot
  where p_diameter is not null
$$;
revoke all on function private.fs_press_billet_free(uuid,text,numeric) from public,anon,authenticated,service_role;

create or replace function private.ap10_stock_suggest(p_company uuid,p_run uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_week date := private.ap8_week(private.ist_today());
  v_idle jsonb;
  v_left numeric;
  t record;
  v_stock numeric;
  v_open numeric;
  v_need numeric;
  v_kg numeric;
  v_billets jsonb := '{}'::jsonb;
  v_alloy text;
  v_billet numeric;
  v_recovery numeric;
  v_n integer := 0;
  v_new integer := 0;
  v_hit uuid;
begin
  update public.stock_run_suggestions set status='expired'
    where company_id=p_company and status='suggested' and week_start<v_week;
  v_idle := private.ap10_idle_capacity(p_company);
  v_left := coalesce((v_idle ->> 'free_kg')::numeric,0);

  for t in
    select st.id,st.profile_id,st.finish,st.piece_length_m,st.target_kg,st.max_kg,
      p.alloy,p.recovery_target_percent,p.minimum_order_quantity_kg,
      private.ap10_demand_90d(p_company,st.profile_id) demand_kg
    from public.stock_targets st
    join public.aluminium_profiles p on (p.company_id,p.id)=(st.company_id,st.profile_id)
      and p.is_active and p.deleted_at is null
    where st.company_id=p_company and st.is_active
    order by demand_kg desc,p.profile_code,st.id
  loop
    v_n := v_n+1;
    exit when v_left<=0;
    v_alloy := nullif(upper(btrim(t.alloy)),'');
    continue when t.demand_kg<=0 or v_alloy is null;
    v_stock := private.ap10_target_stock(p_company,t.profile_id,t.finish,t.piece_length_m);
    select coalesce(sum(sg.suggested_kg),0) into v_open
    from public.stock_run_suggestions sg
    where sg.company_id=p_company and sg.target_id=t.id and sg.status='approved'
      and sg.decided_at>=now()-interval '21 days';
    v_need := least(t.target_kg,t.max_kg)-v_stock-v_open;
    continue when v_need<=0;

    if v_billets ? v_alloy then
      v_billet := (v_billets ->> v_alloy)::numeric;
    else
      select coalesce(sum(lot.kg),0) into v_billet
      from private.fs_released_billet_stock(p_company,v_alloy,null,null) lot;
    end if;
    v_recovery := least(greatest(coalesce(t.recovery_target_percent,80),40),98)/100.0;
    v_kg := floor(least(v_need,v_left,v_billet*v_recovery));
    v_billets := v_billets || jsonb_build_object(v_alloy,v_billet);
    continue when v_kg<greatest(coalesce(t.minimum_order_quantity_kg,0),50);

    v_hit := null;
    insert into public.stock_run_suggestions(company_id,target_id,profile_id,week_start,suggested_kg,basis,job_run_id)
      values (p_company,t.id,t.profile_id,v_week,v_kg,jsonb_build_object(
        'demand_90d_kg',t.demand_kg,'stock_kg',round(v_stock,1),'approved_open_kg',v_open,'target_kg',t.target_kg,
        'max_kg',t.max_kg,'free_capacity_kg',v_left,'billet_free_kg',round(v_billet,1),
        'alloy',v_alloy,'recovery_percent',v_recovery*100,'idle_hours',v_idle -> 'idle_hours',
        'limited_by',case when v_kg>=floor(v_need) then 'target' when v_kg>=floor(v_left) then 'capacity' else 'billets' end
      ),p_run)
      on conflict (company_id,target_id,week_start) where status in ('suggested','approved')
      do nothing returning id into v_hit;
    if v_hit is not null then v_new := v_new+1; end if;
    -- Keep the proposed metal and capacity out of the pool for the next target in this pass.
    v_left := v_left-v_kg;
    v_billets := v_billets || jsonb_build_object(v_alloy,greatest(v_billet-v_kg/v_recovery,0));
  end loop;
  return jsonb_build_object('examined',v_n,'proposals',v_new,'alerts',0);
end;
$$;
revoke all on function private.ap10_stock_suggest(uuid,uuid) from public,anon,authenticated,service_role;

commit;
