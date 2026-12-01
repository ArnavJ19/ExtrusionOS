begin;
set local lock_timeout = '5s';

-- Receipt phases are cumulative. Multiple signed process adjustments contribute
-- to one balance without duplicating the challan in the custody register.
create or replace view private.fs_vendor_custody_rows as
select f.company_id,f.id,f.production_job_id,f.order_id,f.finishing_type,f.status,v.id vendor_id,v.vendor_name,
  e.document_number,e.movement_date sent_on,r.movement_date returned_on,e.sent_kg,
  coalesce(r.good_kg,0) good_kg,coalesce(r.rejected_kg,0) rejected_kg,
  case when r.movement_date is not null then round(coalesce(r.good_kg,0) + coalesce(r.rejected_kg,0) - e.sent_kg,3) end change_kg,
  m.coating_gain_kg::numeric(14,3) recorded_change_kg,
  greatest(0,round(e.sent_kg - coalesce(r.good_kg,0) - coalesce(r.rejected_kg,0) + coalesce(m.coating_gain_kg,0),3)) outstanding_kg,
  greatest(0,coalesce(r.movement_date,private.business_today()) - e.movement_date) age_days,
  e.movement_date + policy.return_days due_on,policy.warning_days,
  f.color_code,f.shade_name,shade.accepted shade_accepted,shade.checked shade_checked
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
where e.phase = 'sent_to_vendor';

create view private.fs_vendor_ledger_sources with (security_invoker=true) as
select r.company_id,r.id,'finishing_vendor'::text kind,r.document_number || ' / ' || r.vendor_name label,'kg'::text unit,
  r.outstanding_kg quantity,0 pieces,
  jsonb_build_object('custody','vendor','location',r.vendor_name,'vendor_id',r.vendor_id,'site_id',f.branch_id,
    'owner_type',case when t.customers=0 then 'company' when t.customers=1 and t.weighed_output>=r.sent_kg then 'customer' else 'unverified' end,
    'owner_id',case when t.customers=1 and t.weighed_output>=r.sent_kg then t.customer end) placement,
  r.id document_id
from private.fs_vendor_custody_rows r
join public.finishing_jobs f on (f.company_id,f.id)=(r.company_id,r.id)
cross join lateral (
  select count(distinct m.customer_id) customers,min(m.customer_id::text)::uuid customer,
    sum(m.quantity_kg) filter(where m.kind='output') weighed_output
  from public.toll_movements m where (m.company_id,m.production_job_id,m.status)=(r.company_id,r.production_job_id,'active')
    and m.kind in ('issue','output')
) t;

create function private.fs_post_vendor_ledger_balance(p_company uuid,p_finishing uuid,p_event text,p_date date)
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
    'finishing_custody',p_finishing,source.label,null,auth.uid(),coalesce(p_date,private.business_today()));
end;
$$;

create function private.fs_post_vendor_ledger_event() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_table_name='fs_finishing_custody_events' then
    perform private.fs_post_vendor_ledger_balance(new.company_id,new.finishing_id,
      case when new.phase='sent_to_vendor' then 'vendor_issue' else 'vendor_receipt' end,new.movement_date);
  else
    perform private.fs_post_vendor_ledger_balance(new.company_id,new.finishing_id,'vendor_process_adjustment',private.business_today());
  end if;
  return null;
end;
$$;

select private.fs_post_vendor_ledger_balance(company_id,id,'vendor_opening',private.business_today())
from private.fs_vendor_ledger_sources;
create trigger fs_post_vendor_ledger_event after insert on private.fs_finishing_custody_events
for each row execute function private.fs_post_vendor_ledger_event();
create trigger fs_post_vendor_ledger_event after insert on public.metal_finishing_adjustments
for each row execute function private.fs_post_vendor_ledger_event();

create or replace view private.fs_stock_sources with (security_invoker=true) as
select * from private.fs_stock_physical_sources
union all
select r.company_id,r.customer_id,'customer_metal',c.customer_name,'kg',
  sum(r.received_kg)-coalesce(m.out_kg,0)-coalesce(o.out_kg,0),0,
  jsonb_build_object('owner_type','customer','owner_id',r.customer_id,'custody','customer_account'),r.customer_id
from public.toll_receipts r join public.customers c on (c.company_id,c.id)=(r.company_id,r.customer_id)
left join lateral (select sum(quantity_kg) out_kg from public.toll_movements where (company_id,customer_id)=(r.company_id,r.customer_id)
  and status='active' and kind in ('return_metal','return_scrap','explained_loss')) m on true
left join lateral (select sum(quantity_kg) out_kg from public.toll_profile_returns where (company_id,customer_id)=(r.company_id,r.customer_id)) o on true
group by r.company_id,r.customer_id,c.customer_name,m.out_kg,o.out_kg
union all select * from private.fs_vendor_ledger_sources;

revoke all on private.fs_vendor_ledger_sources from public,anon,authenticated,service_role;
revoke all on function private.fs_post_vendor_ledger_balance(uuid,uuid,text,date),private.fs_post_vendor_ledger_event()
from public,anon,authenticated,service_role;
commit;
