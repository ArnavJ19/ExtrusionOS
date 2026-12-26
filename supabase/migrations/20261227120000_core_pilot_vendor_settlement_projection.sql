begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Retain the original challan, cumulative receipt and coating calculations.
-- Only explanations already posted by the physical custody authority reduce
-- the outstanding vendor account. Claims remain separately disputed.
create or replace view private.fs_vendor_custody_rows as
select f.company_id,f.id,f.production_job_id,f.order_id,f.finishing_type,f.status,v.id vendor_id,v.vendor_name,
  e.document_number,e.movement_date sent_on,r.movement_date returned_on,e.sent_kg,
  coalesce(r.good_kg,0) good_kg,coalesce(r.rejected_kg,0) rejected_kg,
  case when r.movement_date is not null then round(coalesce(r.good_kg,0) + coalesce(r.rejected_kg,0) - e.sent_kg,3) end change_kg,
  m.coating_gain_kg::numeric(14,3) recorded_change_kg,
  greatest(0,round(e.sent_kg - coalesce(r.good_kg,0) - coalesce(r.rejected_kg,0) + coalesce(m.coating_gain_kg,0)-settlement.posted_kg,3)) outstanding_kg,
  greatest(0,coalesce(r.movement_date,private.business_today()) - e.movement_date) age_days,
  e.movement_date + policy.return_days due_on,policy.warning_days,
  f.color_code,f.shade_name,shade.accepted shade_accepted,shade.checked shade_checked,
  settlement.claimed_kg disputed_loss_kg,settlement.legacy_kg legacy_unposted_adjustment_kg
from private.fs_finishing_custody_events e
join public.finishing_jobs f on (f.company_id,f.id) = (e.company_id,e.finishing_id)
join public.vendors v on (v.company_id,v.id) = (e.company_id,e.vendor_id)
left join private.fs_vendor_job_work_policy policy on policy.company_id = e.company_id
left join lateral (
  select sum(a.coating_gain_kg) coating_gain_kg from public.metal_finishing_adjustments a
  where (a.company_id,a.finishing_id) = (e.company_id,e.finishing_id)
) m on true
left join lateral (
  select p.* from private.fs_finishing_custody_events p
  where (p.company_id,p.finishing_id) = (e.company_id,e.finishing_id) and p.phase <> 'sent_to_vendor'
  order by (p.phase = f.status) desc,p.recorded_at desc,p.phase limit 1
) r on true
left join lateral (
  select count(*) filter (where d.decision = 'match') accepted,count(*) checked
  from public.shade_decisions d where (d.company_id,d.finishing_job_id,d.status) = (e.company_id,e.finishing_id,'active')
) shade on true
cross join lateral (
  select coalesce(sum(a.quantity_kg) filter (where applied),0) posted_kg,
    coalesce(sum(a.quantity_kg) filter (where applied and a.category='lost_claimed'),0) claimed_kg,
    coalesce(sum(a.quantity_kg) filter (where not applied),0) legacy_kg
  from (select j.*,exists(select 1 from public.stock_custody_events x where x.company_id=j.company_id
    and x.source_type='finishing_custody_adjustment' and x.source_id=j.id and x.event_kind='finishing_custody_explained') applied
    from public.finishing_custody_adjustments j
    where j.company_id=f.company_id and j.finishing_job_id=f.id and j.reversed_at is null) a
) settlement
where e.phase = 'sent_to_vendor';
revoke all on private.fs_vendor_custody_rows from public,anon,authenticated,service_role;

-- Keep the established vendor stock balance writer and add an optional exact
-- adjustment source for its companion projection. The full custody account
-- is already excluded from the generic stock-source union.
create function private.fs_post_vendor_ledger_balance(p_company uuid,p_finishing uuid,p_event text,p_date date,p_adjustment uuid)
returns void language plpgsql set search_path = pg_catalog as $$
declare source record;
declare account public.stock_ledger_accounts;
declare previous numeric;
begin
  select * into source from private.fs_vendor_ledger_sources where (company_id,id)=(p_company,p_finishing);
  if not found then return; end if;
  insert into public.stock_ledger_accounts(company_id,material_kind,material_id,unit,observed_opening_quantity,opening_position,opened_with_source)
  values(p_company,'finishing_vendor',p_finishing,'kg',0,source.placement,true) on conflict do nothing;
  select * into account from public.stock_ledger_accounts a
  where (a.company_id,a.material_kind,a.material_id)=(p_company,'finishing_vendor',p_finishing) for update;
  select account.observed_opening_quantity+coalesce(sum(m.quantity),0) into previous from public.stock_movements m
  where (m.company_id,m.account_id)=(p_company,account.id);
  perform private.fs_post_stock(account,source.quantity-previous,0,source.placement,p_event,
    case when p_adjustment is null then 'finishing_custody' else 'finishing_custody_adjustment' end,
    coalesce(p_adjustment,p_finishing),source.label,null,auth.uid(),coalesce(p_date,private.business_today()));
end;
$$;
revoke all on function private.fs_post_vendor_ledger_balance(uuid,uuid,text,date,uuid) from public,anon,authenticated,service_role;

create or replace function private.fs_post_vendor_ledger_balance(p_company uuid,p_finishing uuid,p_event text,p_date date)
returns void language sql set search_path = pg_catalog as $$
  select private.fs_post_vendor_ledger_balance(p_company,p_finishing,p_event,p_date,null::uuid)
$$;
revoke all on function private.fs_post_vendor_ledger_balance(uuid,uuid,text,date) from public,anon,authenticated,service_role;

create function private.core_pilot_sync_vendor_settlement() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_kind text;
begin
  if tg_op='UPDATE' and (old.reversed_at is not null or new.reversed_at is null) then return new; end if;
  v_kind := case when tg_op='INSERT' then 'finishing_custody_explained' else 'finishing_custody_explanation_reversed' end;
  -- The prior trigger owns review and physical settlement. A reversal of
  -- an unapplied historic explanation must never create a physical credit.
  if exists(select 1 from public.stock_custody_events x where x.company_id=new.company_id and x.source_id=new.id
      and x.source_type='finishing_custody_adjustment' and x.event_kind=v_kind) then
    perform private.fs_post_vendor_ledger_balance(new.company_id,new.finishing_job_id,v_kind,private.business_today(),new.id);
  end if;
  return new;
end;
$$;
revoke all on function private.core_pilot_sync_vendor_settlement() from public,anon,authenticated,service_role;
create trigger zz_core_pilot_sync_vendor_settlement after insert or update of reversed_at
  on public.finishing_custody_adjustments for each row execute function private.core_pilot_sync_vendor_settlement();
create unique index core_pilot_vendor_settlement_once on public.stock_movements(company_id,account_id,source_id,movement_type)
  where source_type='finishing_custody_adjustment' and source_custody_event_id is null;

commit;
