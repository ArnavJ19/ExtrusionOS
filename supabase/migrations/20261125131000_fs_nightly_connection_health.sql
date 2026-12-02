begin;
set local lock_timeout = '5s';

create function private.fs_connection_reference_issues(p_company uuid)
returns table(issue text,entity_type text,entity_id uuid)
language plpgsql stable set search_path=pg_catalog as $$
declare t public.entity_types; stmt text;
begin
  return query select 'unregistered_reference'::text,l.source_table,l.id from private.fs_record_source_links l
    where l.company_id=p_company and not exists (select 1 from public.entity_types e
      where lower(btrim(l.entity_type)) in (e.type_key,e.table_name));
  for t in select * from public.entity_types loop
    stmt := format('select ''missing_source''::text,l.source_table,l.id from private.fs_record_source_links l
      where l.company_id=$1 and lower(btrim(l.entity_type)) in ($2,$3)
      and not exists(select 1 from public.%I d where d.id=l.entity_id and %s%s)',t.table_name,
      case when t.type_key='company' then 'd.id=$1' else 'd.company_id=$1' end,
      case when exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||t.table_name)
        and attname='deleted_at' and not attisdropped) then ' and d.deleted_at is null' else '' end);
    return query execute stmt using p_company,t.type_key,t.table_name;
  end loop;
end;
$$;

create function private.fs_connection_issues(p_company uuid)
returns table(issue text,entity_type text,entity_id uuid)
language sql stable set search_path=pg_catalog as $$
  with a as materialized (select * from public.stock_ledger_accounts where company_id=p_company),
  balances as materialized (select a.id,
      row(a.observed_opening_quantity+coalesce(sum(m.quantity),0),a.opening_pieces+coalesce(sum(m.quantity_pieces),0),
        a.opening_length_m+coalesce(sum(m.length_m),0))::private.fs_stock_amount q
    from a left join public.stock_movements m on (m.company_id,m.account_id)=(a.company_id,a.id)
    group by a.id,a.observed_opening_quantity,a.opening_pieces,a.opening_length_m)
  select * from private.fs_connection_reference_issues(p_company)
  union all
  select 'job_missing_order_line','production_job',j.id from public.production_jobs j
    where j.company_id=p_company and j.order_id is not null and j.status<>'cancelled' and not exists (
      select 1 from public.production_job_lines l join public.order_items i on (i.company_id,i.id)=(l.company_id,l.order_item_id)
      where (l.company_id,l.production_job_id)=(j.company_id,j.id) and i.order_id=j.order_id)
  union all
  select 'finished_stock_missing_origin','profile_stock_batch',b.id from public.profile_stock_batches b where b.company_id=p_company
    and b.status not in ('transformed','scrap','dispatched') and (b.origin_type='legacy_unverified'
      or (b.origin_type='opening_balance' and nullif(btrim(b.origin_reference),'') is null)
      or (b.origin_type='production_surplus' and b.production_job_id is null and b.packaging_job_id is null))
  union all
  select 'dispatched_bundle_missing_inspection','dispatch',d.id from public.packing_list_items p
    join public.dispatches d on (d.company_id,d.id)=(p.company_id,p.dispatch_id)
    where p.company_id=p_company and d.delivery_status in ('dispatched','delivered','returned','damaged') and not exists (
      select 1 from public.quality_inspections q where q.company_id=p.company_id and q.status='approved'
        and case when p.profile_stock_batch_id is not null then q.profile_stock_batch_id=p.profile_stock_batch_id
          else q.production_job_id=coalesce(p.production_job_id,p.source_line_id)
            and (p.finishing_job_id is null or q.finishing_job_id=p.finishing_job_id) end)
  union all
  select 'invoice_missing_packing_line','invoice',i.invoice_id from public.invoice_items i
    where i.company_id=p_company and i.line_kind='goods' and not exists (select 1 from public.packing_list_items p
      where (p.company_id,p.id,p.dispatch_id)=(i.company_id,i.packing_list_item_id,i.packing_dispatch_id))
  union all
  select 'finished_stock_ledger_mismatch','profile_stock_batch',b.id from public.profile_stock_batches b
    left join a on (a.company_id,a.profile_stock_batch_id)=(b.company_id,b.id) left join balances s on s.id=a.id
    where b.company_id=p_company and (s.q is distinct from private.fs_finished_amount(b)
      or s.q is distinct from private.fs_stock_custody_balance(a,private.fs_finished_position(b)))
  union all
  select 'finished_stock_opening_unverified','profile_stock_batch',b.id from public.profile_stock_batches b
    join a on (a.company_id,a.profile_stock_batch_id)=(b.company_id,b.id) where b.company_id=p_company
    and (private.fs_finished_amount(b)).kg>0 and a.opening_snapshot->>'basis'='observed_projection'
    and not exists(select 1 from public.stock_opening_verifications r where (r.company_id,r.account_id)=(a.company_id,a.id))
  union all
  select 'billet_ledger_mismatch','foundry_billet',b.id from public.foundry_billets b
    left join a on (a.company_id,a.foundry_billet_id)=(b.company_id,b.id) left join balances s on s.id=a.id
    where b.company_id=p_company and (s.q).kg is distinct from private.fs_billet_on_hand(b)
  union all
  select 'billet_history_unverified','billet_history',b.id from private.billet_batches b
    where b.company_id=p_company and b.status in ('available','reserved') and b.available_weight_kg>0 and not exists
      (select 1 from public.billet_history_verifications v where (v.company_id,v.legacy_lot_id)=(b.company_id,b.id))
  union all
  select 'inventory_ledger_mismatch','inventory_item',i.id from public.inventory_items i
    left join a on (a.company_id,a.inventory_item_id)=(i.company_id,i.id) left join balances s on s.id=a.id
    where i.company_id=p_company and (coalesce((s.q).kg,0) is distinct from i.current_stock
      or (a.id is not null and a.unit is distinct from i.unit))
  union all
  select 'maintenance_ledger_mismatch','maintenance_spare_part',p.id from public.maintenance_spare_parts p
    left join a on (a.company_id,a.maintenance_spare_part_id)=(p.company_id,p.id) left join balances s on s.id=a.id
    where p.company_id=p_company and ((s.q).kg is distinct from p.current_stock or a.unit is distinct from p.unit)
  union all
  select 'finishing_ledger_mismatch','finishing_job',f.id from public.finishing_jobs f
    left join a on (a.company_id,a.finishing_job_id)=(f.company_id,f.id)
    where f.company_id=p_company and f.status in ('received','completed','rejected')
      and (private.fs_stock_custody_balance(a,'finishing_accepted')).kg is distinct from coalesce(f.output_weight_kg,0)
  union all
  select 'terminal_finishing_vendor_balance','finishing_job',f.id from public.finishing_jobs f
    join a on (a.company_id,a.finishing_job_id)=(f.company_id,f.id)
    where f.company_id=p_company and f.status in ('completed','rejected') and a.opening_custody like 'vendor:%'
      and (private.fs_stock_custody_balance(a,a.opening_custody)).kg<>0;
$$;
revoke all on function private.fs_connection_reference_issues(uuid),private.fs_connection_issues(uuid) from public,anon,authenticated,service_role;

create function private.fs_collect_connection_health(p_company uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
  with issues as materialized (select * from private.fs_connection_issues(p_company)),
  counts as (select issue,count(*) total from issues group by issue)
  select jsonb_build_object('as_of_date',private.business_today(),'total',(select count(*) from issues),'groups',
    coalesce((select jsonb_agg(jsonb_build_object('issue',g.issue,'count',g.total,'sample',
      (select jsonb_agg(to_jsonb(r) order by r.entity_type,r.entity_id) from (select distinct i.entity_type,i.entity_id
        from issues i where i.issue=g.issue order by i.entity_type,i.entity_id limit 10) r)) order by g.issue)
      from counts g),'[]'::jsonb));
$$;
revoke all on function private.fs_collect_connection_health(uuid) from public,anon,authenticated,service_role;

alter function private.ap_job_registry() rename to ap_job_registry_before_connection_health;
create function private.ap_job_registry() returns table(job_key text,schedule text,label text,description text)
language sql immutable set search_path=pg_catalog as $$
  select * from private.ap_job_registry_before_connection_health()
  union all select 'connections.health','nightly','Reconcile connection health','Checks stock and vendor custody balances, lot openings and source links.';
$$;

alter function private.ap_job_execute(uuid,text,uuid) rename to ap_job_execute_before_connection_health;
create function private.ap_job_execute(p_company uuid,p_job text,p_run uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if p_job='connections.health' then
    return jsonb_build_object('examined',1,'proposals',0,'alerts',0,'details',private.fs_collect_connection_health(p_company));
  end if;
  return private.ap_job_execute_before_connection_health(p_company,p_job,p_run);
end;
$$;
revoke all on function private.ap_job_registry(),private.ap_job_execute(uuid,text,uuid),
  private.ap_job_registry_before_connection_health(),private.ap_job_execute_before_connection_health(uuid,text,uuid)
  from public,anon,authenticated,service_role;

create function private.fs_run_nightly_connection_health() returns void
language plpgsql set search_path=pg_catalog as $$
declare c uuid;
begin
  for c in select id from public.companies order by id loop
    perform private.ap_job_once(c,'connections.health',private.ap_job_window('nightly',now()),'cron',null);
  end loop;
end;
$$;
revoke all on function private.fs_run_nightly_connection_health() from public,anon,authenticated,service_role;

-- Reuse the nightly Autopilot slot when it already runs the job registry.
-- Local replay can run the same entry point without pg_cron.
do $$ begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    if exists(select 1 from cron.job where jobname='autopilot-nightly' and database=current_database()
      and active and command like '%private.ap_jobs_run%nightly%') then return; end if;
    execute $sql$select cron.schedule('fs-connection-health','0 19 * * *','select private.fs_run_nightly_connection_health()')$sql$;
  end if;
end $$;

create function public.get_connection_health_trend() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin']);
begin
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.started_at desc,r.id desc),'[]'::jsonb) from (
    select id,started_at,status,trigger_source,case when status='succeeded' then details end snapshot
    from public.system_job_runs where company_id=c and job_key='connections.health'
    order by started_at desc,id desc limit 30) r);
end;
$$;
revoke all on function public.get_connection_health_trend() from public,anon,authenticated,service_role;
grant execute on function public.get_connection_health_trend() to authenticated;

commit;
