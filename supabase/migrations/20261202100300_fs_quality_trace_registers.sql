begin;
set local lock_timeout = '5s';

alter table public.inspection_plans
  add column drawing_revision_id uuid,
  add column standard_reference text check (length(standard_reference) between 3 and 120),
  add column temper text check (length(temper) between 1 and 40),
  add column surface_class text check (length(surface_class) between 1 and 80),
  add constraint fs_plan_drawing_fk foreign key (company_id,drawing_revision_id) references public.drawing_revisions(company_id,id);

create function public.set_quality_plan_specification(p_id uuid,p_standard text,p_temper text,p_surface text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager']);
declare p public.inspection_plans;
declare r public.drawing_revisions;
begin
  select * into p from public.inspection_plans where (company_id,id) = (c,p_id) for update;
  if p.id is null or p.status <> 'draft' or p.profile_id is null then
    raise exception 'Select a draft inspection plan for a profile' using errcode = '23514';
  end if;
  r := private.drawing_released(c,p.profile_id);
  if r.id is null then raise exception 'Release the approved profile drawing first' using errcode = '23514'; end if;
  if length(btrim(coalesce(p_standard,''))) not between 3 and 120 or length(btrim(coalesce(p_temper,''))) not between 1 and 40
    or length(btrim(coalesce(p_surface,''))) not between 1 and 80 then
    raise exception 'Enter the drawing standard, temper and surface class' using errcode = '22023';
  end if;
  update public.inspection_plans set drawing_revision_id = r.id,standard_reference = btrim(p_standard),
    temper = btrim(p_temper),surface_class = btrim(p_surface) where id = p_id;
  return p_id;
end;
$$;

create function private.fs_plan_drawing_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare revision public.drawing_revisions;
begin
  if old.status <> 'draft' and (old.drawing_revision_id,old.standard_reference,old.temper,old.surface_class)
    is distinct from (new.drawing_revision_id,new.standard_reference,new.temper,new.surface_class) then
    raise exception 'Create a new inspection plan revision to change an approved specification' using errcode = '23514';
  end if;
  if new.status = 'approved' and old.status = 'draft' and new.drawing_revision_id is not null then
    revision := private.drawing_released(new.company_id,new.profile_id);
    if new.drawing_revision_id is distinct from revision.id then
      raise exception 'The drawing changed while you were preparing this plan. Refresh its specification before approval' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
create trigger fs_plan_drawing_guard before update on public.inspection_plans
for each row execute function private.fs_plan_drawing_guard();

create view private.fs_trace_nodes as
select b.company_id, 'heat'::text kind, b.id, coalesce(b.heat_number,b.batch_number) label, b.status,
  jsonb_build_object('alloy', b.alloy, 'temper', b.temper, 'date', b.production_date) detail
from public.foundry_batches b
union all select b.company_id, 'billet', b.id, b.billet_code, b.status,
  jsonb_build_object('alloy', b.alloy, 'temper', b.temper, 'weight_kg', coalesce(b.measured_weight_kg,b.weight_kg))
from public.foundry_billets b
union all select b.company_id, 'supplier_lot', b.id, b.batch_number, b.status,
  jsonb_build_object('alloy', b.alloy, 'temper', b.temper, 'date', b.received_date)
from public.outsourced_billet_batches b
union all select b.company_id, 'legacy_lot', b.id, b.batch_number, b.status,
  jsonb_build_object('alloy', b.alloy, 'temper', b.temper, 'date', b.received_date)
from public.billet_batches b
union all select s.company_id, 'scrap', s.id, s.scrap_number, s.status,
  jsonb_build_object('alloy', s.alloy, 'date', s.received_date) from public.foundry_aluminium_scrap s
union all select s.company_id, 'charge_lot', s.id, s.source_number, s.status,
  jsonb_build_object('alloy', s.alloy, 'date', s.received_date) from public.foundry_external_aluminium_sources s
union all select j.company_id, 'job', j.id, j.job_number, j.status,
  jsonb_build_object('press', m.machine_name, 'die', d.die_number, 'operator', coalesce(operator.full_name,j.operator_name),
    'drawing', j.drawing_revision, 'date', j.completed_at, 'weight_kg', j.actual_quantity_kg)
from public.production_jobs j left join public.machines m on (m.company_id,m.id) = (j.company_id,j.machine_id)
left join public.dies d on (d.company_id,d.id) = (j.company_id,j.die_id)
left join lateral (
  select u.full_name from public.production_push_events e
  join public.app_users u on (u.company_id,u.id) = (e.company_id,e.operator_id)
  where (e.company_id,e.production_job_id) = (j.company_id,j.id) and e.kind = 'push'
  order by e.event_at desc,e.id limit 1
) operator on true
union all select f.company_id, 'finishing', f.id, coalesce(v.vendor_name,'In-house') || ' / ' || f.finishing_type, f.status,
  jsonb_build_object('custody', v.vendor_name, 'date', f.received_date, 'weight_kg', f.output_weight_kg)
from public.finishing_jobs f left join public.vendors v on (v.company_id,v.id) = (f.company_id,f.vendor_id)
union all select f.company_id, 'packaging', f.id, f.packaging_number, f.status,
  jsonb_build_object('date', f.scheduled_date, 'weight_kg', f.profile_weight_kg) from public.packaging_jobs f
union all select b.company_id, 'stock', b.id, b.bundle_number, b.status,
  jsonb_build_object('custody', b.location, 'alloy', b.alloy, 'temper', b.temper, 'qc_status', b.qc_status, 'weight_kg', b.total_weight_kg)
from public.profile_stock_batches b
union all select t.company_id, 'transformation', t.id, initcap(t.kind) || ' ' || left(t.id::text,8), t.status,
  jsonb_build_object('date', t.recorded_at, 'weight_kg', t.output_kg) from public.bundle_transformations t
union all select p.company_id, 'packed', p.id, p.bundle_number, d.delivery_status,
  jsonb_build_object('date', p.created_at, 'weight_kg', private.packing_net_kg(p), 'dispatch', d.dispatch_number)
from public.packing_list_items p join public.dispatches d on (d.company_id,d.id) = (p.company_id,p.dispatch_id)
union all select d.company_id, 'dispatch', d.id, d.dispatch_number, d.delivery_status,
  jsonb_build_object('date', d.actual_dispatched_at, 'weight_kg', d.total_weight_kg) from public.dispatches d
union all select i.company_id, 'invoice', i.id, i.invoice_number, i.status,
  jsonb_build_object('date', i.invoice_date) from public.invoices i where i.deleted_at is null
union all select l.company_id, 'order_line', l.id, coalesce(nullif(l.item_description,''),'Order line') || ' / ' || o.order_number,
  o.current_stage, jsonb_build_object('weight_kg', l.quantity_kg)
from public.order_items l join public.orders o on (o.company_id,o.id) = (l.company_id,l.order_id);

create function private.fs_trace_bundle_report(p_company uuid, p_packed uuid) returns jsonb
language sql stable set search_path = pg_catalog as $$
  with ancestry as materialized (
    select * from private.fs_trace_walk(p_company,'packed',p_packed,false,true)
  ), heats as materialized (
    select h.id, coalesce(h.heat_number,h.batch_number) heat_number, h.alloy, h.temper,
      t.composition, t.result, t.tested_at
    from ancestry a join public.foundry_batches h on (h.company_id,h.id,a.kind) = (p_company,a.id,'heat')
    left join lateral (
      select z.composition,z.result,z.tested_at from public.foundry_chemistry_tests z
      where (z.company_id,z.foundry_batch_id) = (h.company_id,h.id) and z.approved_at is not null
        and jsonb_typeof(z.composition) = 'object' and z.composition <> '{}'::jsonb
      order by z.tested_at desc,z.id desc limit 1
    ) t on true
  ), qc as (
    select q.id, q.inspected_at, q.readings, coalesce(p.version::text,'') plan_version, p.standard_reference,
      p.temper specification_temper, p.surface_class,
      coalesce(d.revision_label,'') revision, coalesce(e->'items','[]') characteristics
    from private.fs_quality_records q
    left join public.drawing_revisions d on (d.company_id,d.id) = (q.company_id,q.revision_id)
    left join public.inspection_plans p on (p.company_id,p.id) = (q.company_id,q.plan_id)
    cross join lateral private.inspection_plan_evaluation(q.id) e
    where q.company_id = p_company and q.kind = 'final' and q.outcome = 'pass'
      and (exists (select 1 from ancestry a where (a.kind,a.id) = ('stock',q.stock_id))
        or q.stock_id is null and (exists (select 1 from ancestry a where (a.kind,a.id) = ('finishing',q.finishing_job_id))
          or q.finishing_job_id is null and exists (select 1 from ancestry a where (a.kind,a.id) = ('job',q.job_id))))
    order by q.inspected_at desc,q.id limit 20
  )
  select jsonb_build_object(
    'complete', exists (select 1 from heats) and not exists (select 1 from heats where composition is null)
      and not exists (select 1 from ancestry a where a.kind = 'supplier_lot')
      and not exists (select 1 from ancestry a where a.kind = 'job' and not exists (
        select 1 from public.lineage_edges e where (e.company_id,e.child_kind,e.child_id,e.parent_kind) = (p_company,'job',a.id,'billet')
      )),
    'heats',coalesce((select jsonb_agg(to_jsonb(h) - 'id' order by heat_number) from heats h),'[]'),
    'qc',coalesce((select jsonb_agg(to_jsonb(q) - 'id' order by inspected_at desc) from qc q),'[]')
  );
$$;

create function public.get_quality_trace(p_reference text,p_kind text default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager','inventory_manager','dispatch_manager','accounts']);
declare reference text := btrim(coalesce(p_reference,''));
declare matches jsonb;
declare root record;
declare results jsonb;
begin
  if length(reference) not between 1 and 180 then raise exception 'Enter a valid trace identifier' using errcode = '22023'; end if;
  reference := regexp_replace(reference, '^EOS[-:](BUNDLE|BILLET|JOB|HEAT|INVOICE|DISPATCH|LOT):', '', 'i');
  select coalesce(jsonb_agg(to_jsonb(n) - 'company_id' - 'detail' order by n.kind,n.id),'[]') into matches
  from (select * from private.fs_trace_nodes
    where company_id = c and (p_kind is null or kind = p_kind) and (id::text = lower(reference) or lower(label) = lower(reference))
    order by kind,id limit 20) n;
  if jsonb_array_length(matches) <> 1 then return jsonb_build_object('matches',matches); end if;
  select * into root from jsonb_to_record(matches->0) x(kind text,id uuid);
  with nodes as materialized (
    select 'upstream' direction,a.kind,a.id from private.fs_trace_walk(c,root.kind,root.id,false) a
    where (a.kind,a.id) <> (root.kind,root.id)
    union all select 'downstream',d.kind,d.id from private.fs_trace_walk(c,root.kind,root.id,true) d
    where (d.kind,d.id) <> (root.kind,root.id)
    union all select 'selected',root.kind,root.id
  ), listed as (
    select q.direction,n.kind,n.id,n.label,n.status,n.detail,
      case when n.kind = 'stock' then (select private.fs_quality_stock_hold(b) from public.profile_stock_batches b where b.id = n.id and b.company_id = c)
        when n.kind = 'job' then coalesce(private.fs_quality_recall_hold(c,n.kind,n.id),private.fs_quality_job_hold(c,n.id))
        else private.fs_quality_recall_hold(c,n.kind,n.id) end hold
    from nodes q join private.fs_trace_nodes n on (n.company_id,n.kind,n.id) = (c,q.kind,q.id)
    order by (q.direction <> 'selected'),q.direction,n.kind,n.label,n.id limit 150
  ), bundles as materialized (select distinct id from nodes where kind = 'packed'),
  report as materialized (select b.id,private.fs_trace_bundle_report(c,b.id) evidence from bundles b)
  select jsonb_build_object('matches',matches,
    'total', (select count(*) from nodes), 'nodes', coalesce((select jsonb_agg(to_jsonb(l)) from listed l),'[]'),
    'bundle_count',(select count(*) from report), 'fully_traced',(select count(*) from report where (evidence->>'complete')::boolean),
    'edges',coalesce((select jsonb_agg(to_jsonb(e)) from (
      select distinct parent_kind,parent_id,child_kind,child_id,quantity_kg
      from public.lineage_edges e
      where e.company_id = c
        and exists (select 1 from listed l where (l.kind,l.id) = (e.parent_kind,e.parent_id))
        and exists (select 1 from listed l where (l.kind,l.id) = (e.child_kind,e.child_id))
      order by parent_kind,parent_id,child_kind,child_id limit 300
    ) e),'[]'),
    'quality',coalesce((select jsonb_agg(to_jsonb(q) - 'company_id' - 'inspector_id' order by inspected_at desc,id)
      from (select q.* from private.fs_quality_records q where q.company_id = c and exists (
        select 1 from nodes l where (l.kind,l.id) in (('job',q.job_id),('stock',q.stock_id),('legacy_lot',q.legacy_lot_id))
      ) order by q.inspected_at desc,q.id limit 25) q),'[]')) into results;
  return results;
end;
$$;

create function public.get_quality_dispatch_report(p_dispatch uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','dispatch_manager','accounts']);
declare result jsonb;
begin
  select jsonb_build_object('dispatch', d.dispatch_number, 'date', d.dispatch_date, 'customer', coalesce(customer.company_name,customer.customer_name),
    'bundles', coalesce((select jsonb_agg(jsonb_build_object(
      'bundle', p.bundle_number,'weight_kg',private.packing_net_kg(p),'profile',profile.profile_code,
      'held',private.fs_quality_recall_hold(c,'packed',p.id) is not null or exists (
        select 1 from private.fs_trace_walk(c,'packed',p.id,false,true) a
        where a.kind = 'job' and private.fs_quality_job_hold(c,a.id) is not null
          or a.kind = 'stock' and exists (
            select 1 from public.profile_stock_batches b
            where (b.company_id,b.id) = (c,a.id) and private.fs_quality_stock_hold(b) is not null
          )
      ),
      'evidence',private.fs_trace_bundle_report(c,p.id)) order by p.bundle_number,p.id)
      from public.packing_list_items p left join public.aluminium_profiles profile on (profile.company_id,profile.id) = (p.company_id,p.profile_id)
      where (p.company_id,p.dispatch_id) = (c,d.id)),'[]')) into result
  from public.dispatches d join public.orders o on (o.company_id,o.id) = (d.company_id,d.order_id)
  join public.customers customer on (customer.company_id,customer.id) = (o.company_id,o.customer_id)
  where (d.company_id,d.id) = (c,p_dispatch);
  return result;
end;
$$;

create function public.get_quality_recalls(p_id uuid default null,p_page integer default 1,p_search text default '') returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager','inventory_manager','dispatch_manager']);
declare rows jsonb;
declare item jsonb;
declare total bigint;
begin
  if p_page not between 1 and 10000 or length(p_search) > 120 then raise exception 'Invalid recall page' using errcode = '22023'; end if;
  if p_id is null then
    select count(*) into total from public.quality_recalls r where r.company_id = c and (p_search = '' or strpos(lower(r.reason),lower(p_search)) > 0);
    select coalesce(jsonb_agg(to_jsonb(r) order by closed_at nulls first,opened_at desc,id),'[]') into rows from (
      select r.id,r.source_kind,r.source_id,r.reason,r.opened_at,r.closed_at,n.label,u.full_name owner_name
      from public.quality_recalls r left join private.fs_trace_nodes n on (n.company_id,n.kind,n.id) = (r.company_id,r.source_kind,r.source_id)
      left join public.app_users u on (u.company_id,u.id) = (r.company_id,r.owner_id)
      where r.company_id = c and (p_search = '' or strpos(lower(r.reason),lower(p_search)) > 0)
      order by r.closed_at nulls first,r.opened_at desc,r.id limit 10 offset (p_page-1)*10
    ) r;
    return jsonb_build_object('rows',rows,'total',total);
  end if;
  select to_jsonb(r) - 'company_id' - 'owner_id' - 'closed_by' || jsonb_build_object(
    'label',n.label,'owner_name',u.full_name,
    'affected',coalesce((select jsonb_agg(to_jsonb(a)) from (
      select d.id,d.kind,d.label,d.status,d.detail
      from private.fs_trace_walk(c,r.source_kind,r.source_id,true,true) w
      join private.fs_trace_nodes d on (d.company_id,d.kind,d.id) = (c,w.kind,w.id)
      order by d.kind,d.label,d.id limit 150
    ) a),'[]'),
    'tasks',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'title',t.title,'status',t.status,'description',t.description) order by t.id)
      from private.fs_quality_recall_notices x join public.tasks t on (t.company_id,t.id) = (x.company_id,x.task_id)
      where (x.company_id,x.recall_id) = (c,r.id)),'[]')) into item
  from public.quality_recalls r left join private.fs_trace_nodes n on (n.company_id,n.kind,n.id) = (r.company_id,r.source_kind,r.source_id)
  left join public.app_users u on (u.company_id,u.id) = (r.company_id,r.owner_id)
  where (r.company_id,r.id) = (c,p_id);
  return item;
end;
$$;

create view private.fs_quality_connection_issues as
select j.company_id,'job_order_line'::text category,'job'::text kind,j.id,coalesce(j.job_number,j.id::text) label,
  'Job has no verified order line'::text reason
from public.production_jobs j where j.order_id is not null and j.status <> 'cancelled'
and not exists (select 1 from public.production_job_lines l where (l.company_id,l.production_job_id) = (j.company_id,j.id))
union all select b.company_id,'stock_origin','stock',b.id,coalesce(b.bundle_number,b.id::text),'Stock has no keyed production or opening source'
from public.profile_stock_batches b where b.status in ('available','reserved','in_transit') and b.origin_type <> 'opening_balance'
and b.origin_type not in ('customer_return','dealer_receipt','dealer_manual')
and not exists (select 1 from public.lineage_edges e where (e.company_id,e.child_kind,e.child_id) = (b.company_id,'stock',b.id))
union all select i.company_id,'invoice_packing','invoice',i.id,i.invoice_number,'Goods line has no verified packed line'
from public.invoice_items l join public.invoices i on (i.company_id,i.id) = (l.company_id,l.invoice_id)
where l.line_kind = 'goods' and i.status not in ('draft','cancelled') and i.deleted_at is null
and not exists (select 1 from public.invoice_packing_links a where (a.company_id,a.invoice_item_id) = (l.company_id,l.id))
union all select p.company_id,'dispatch_inspection','packed',p.id,coalesce(p.bundle_number,p.id::text),'Dispatched bundle has no approved inspection on its keyed path'
from public.packing_list_items p join public.dispatches d on (d.company_id,d.id) = (p.company_id,p.dispatch_id)
where d.actual_dispatched_at is not null and private.fs_trace_bundle_report(p.company_id,p.id)->'qc' = '[]'::jsonb
union all select r.company_id,'ledger_balance','stock',r.material_id,coalesce(r.label,r.material_id::text),'Operational balance differs from its stock ledger'
from private.fs_stock_reconciliation r where r.state = 'difference'
union all select g.company_id,'soft_reference','drawing',g.id,g.drawing_number,'Drawing has no matching typed record'
from public.technical_drawings g where g.related_entity_id is not null and (
  g.related_entity_type = 'profile' and not exists (select 1 from public.aluminium_profiles p where (p.company_id,p.id) = (g.company_id,g.related_entity_id))
  or g.related_entity_type = 'die' and not exists (select 1 from public.dies d where (d.company_id,d.id) = (g.company_id,g.related_entity_id))
);

create table private.fs_quality_connection_runs (
  company_id uuid not null references public.companies(id),
  business_date date not null,
  issue_counts jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (company_id,business_date)
);
alter table private.fs_quality_connection_runs enable row level security;
revoke all on private.fs_quality_connection_runs from public, anon, authenticated, service_role;

create function private.fs_record_quality_connection_health(p_company uuid) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare data jsonb;
begin
  select coalesce(jsonb_object_agg(category,total),'{}') into data from (
    select category,count(*) total from private.fs_quality_connection_issues where company_id = p_company group by category
  ) issues;
  insert into private.fs_quality_connection_runs(company_id,business_date,issue_counts)
  values (p_company,private.business_today(),data) on conflict (company_id,business_date)
  do update set issue_counts = excluded.issue_counts,recorded_at = excluded.recorded_at;
  return data;
end;
$$;

alter function private.ap_job_execute(uuid,text,uuid) rename to ap_job_execute_before_quality_health;
create function private.ap_job_execute(p_company uuid,p_job text,p_run uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare result jsonb := private.ap_job_execute_before_quality_health(p_company,p_job,p_run);
begin
  if p_job = 'stock.reconcile' then
    result := jsonb_set(result,'{details}',coalesce(result->'details','{}') ||
      jsonb_build_object('quality_connection_health',private.fs_record_quality_connection_health(p_company)));
  end if;
  return result;
end;
$$;

create function public.get_quality_data_health(p_page integer default 1,p_category text default '') returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin']);
declare rows jsonb;
declare total bigint;
begin
  if p_page not between 1 and 10000 or length(p_category)>80 then raise exception 'Invalid data health page' using errcode = '22023'; end if;
  with issues as materialized (
    select category,kind,id,label,reason from private.fs_quality_connection_issues where company_id = c and (p_category = '' or category = p_category)
  )
  select (select count(*) from issues),coalesce((select jsonb_agg(to_jsonb(x)) from
    (select * from issues order by category,label,id limit 10 offset (p_page-1)*10) x),'[]') into total,rows;
  return jsonb_build_object('rows',rows,'total',total,'trend',coalesce((
    select jsonb_agg(to_jsonb(t) order by business_date desc) from (
      select business_date,issue_counts from private.fs_quality_connection_runs where company_id = c order by business_date desc limit 14
    ) t
  ),'[]'));
end;
$$;

create function public.get_quality_monthly_trace() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin']);
begin
  return coalesce((select jsonb_agg(to_jsonb(x) order by month desc) from (
    select month,count(*) shipments,round(avg(percent),1) average_percent from (
      select date_trunc('month',d.actual_dispatched_at at time zone 'Asia/Kolkata')::date as month,
        100.0 * count(*) filter (where (private.fs_trace_bundle_report(c,p.id)->>'complete')::boolean) / count(*) percent
      from public.dispatches d join public.packing_list_items p on (p.company_id,p.dispatch_id) = (d.company_id,d.id)
      where d.company_id = c and d.actual_dispatched_at >= now() - interval '12 months'
      group by d.id,d.actual_dispatched_at
    ) t group by month
  ) x),'[]');
end;
$$;

revoke all on private.fs_trace_nodes,private.fs_quality_connection_issues from public,anon,authenticated,service_role;
revoke all on function private.fs_plan_drawing_guard(),public.set_quality_plan_specification(uuid,text,text,text),
  private.fs_trace_bundle_report(uuid,uuid),private.fs_record_quality_connection_health(uuid),
  private.ap_job_execute(uuid,text,uuid),public.get_quality_trace(text,text),public.get_quality_dispatch_report(uuid),
  public.get_quality_recalls(uuid,integer,text),public.get_quality_data_health(integer,text),public.get_quality_monthly_trace()
from public,anon,authenticated,service_role;
grant execute on function public.set_quality_plan_specification(uuid,text,text,text),public.get_quality_trace(text,text),public.get_quality_dispatch_report(uuid),
  public.get_quality_recalls(uuid,integer,text),public.get_quality_data_health(integer,text),public.get_quality_monthly_trace()
to authenticated;
commit;
