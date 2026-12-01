begin;
set local lock_timeout = '5s';

create unique index if not exists fs_quality_ncr_company_key on public.quality_ncrs(company_id,id);
create unique index if not exists fs_quality_returns_company_key on public.return_authorizations(company_id,id);
create unique index if not exists fs_quality_credit_company_key on public.credit_notes(company_id,id);
create table private.fs_quality_case_details (
  company_id uuid not null,
  ncr_id uuid not null,
  invoice_item_id uuid not null,
  return_id uuid,
  credit_id uuid,
  recall_id uuid,
  corrective_task_id uuid references public.tasks(id),
  cost_inr numeric(14,2) check (cost_inr >= 0),
  check_on date,
  checked_on date,
  checked_by uuid,
  effectiveness_note text,
  primary key (company_id,ncr_id),
  foreign key (company_id,ncr_id) references public.quality_ncrs(company_id,id),
  foreign key (company_id,invoice_item_id) references public.invoice_packing_links(company_id,invoice_item_id),
  foreign key (company_id,return_id) references public.return_authorizations(company_id,id),
  foreign key (company_id,credit_id) references public.credit_notes(company_id,id),
  foreign key (company_id,recall_id) references public.quality_recalls(company_id,id),
  foreign key (company_id,checked_by) references public.app_users(company_id,id)
);
alter table private.fs_quality_case_details enable row level security;
revoke all on private.fs_quality_case_details from public,anon,authenticated,service_role;

create table public.quality_rework_orders (
  id uuid primary key,
  company_id uuid not null,
  ncr_id uuid not null,
  inspection_id uuid not null,
  method text not null check (method in ('re_age','re_finish','re_cut','other')),
  instructions text not null check (length(instructions) between 8 and 1000),
  input_kg numeric(14,3) not null check (input_kg > 0),
  good_kg numeric(14,3) check (good_kg >= 0),
  rejected_kg numeric(14,3) check (rejected_kg >= 0),
  loss_kg numeric(14,3) check (loss_kg >= 0),
  cost_inr numeric(14,2) check (cost_inr >= 0),
  work_evidence text,
  ordered_by uuid not null,
  ordered_at timestamptz not null default clock_timestamp(),
  worked_at timestamptz,
  reinspected_by uuid,
  reinspected_at timestamptz,
  reinspection jsonb,
  resolution_id uuid references public.quality_rework_resolutions(id),
  unique (company_id,inspection_id),
  foreign key (company_id,ncr_id) references public.quality_ncrs(company_id,id),
  foreign key (company_id,inspection_id) references public.quality_inspections(company_id,id),
  foreign key (company_id,ordered_by) references public.app_users(company_id,id),
  foreign key (company_id,reinspected_by) references public.app_users(company_id,id),
  check (good_kg + rejected_kg + loss_kg = input_kg)
);
create index fs_quality_rework_by_case on public.quality_rework_orders(company_id,ncr_id,ordered_at);
alter table public.quality_rework_orders enable row level security;
revoke all on public.quality_rework_orders from public,anon,authenticated,service_role;

create function public.log_quality_bundle_complaint(p_request uuid,p_invoice uuid,p_bundle uuid,p_summary text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','sales_manager','sales','dispatch_manager']);
declare link public.invoice_packing_links;
declare i public.invoices;
declare details private.fs_quality_case_details;
declare case_id uuid;
declare job_id uuid;
declare trace jsonb;
begin
  select a.* into link from public.invoice_packing_links a where (a.company_id,a.invoice_id,a.packing_item_id) = (c,p_invoice,p_bundle);
  select * into i from public.invoices where (company_id,id) = (c,p_invoice)
    and status not in ('draft','cancelled') and deleted_at is null;
  if link.invoice_item_id is null or i.id is null then raise exception 'Choose an issued invoice and one of its packed bundles' using errcode = '23514'; end if;
  case_id := (public.ap_ncr('log_complaint',jsonb_build_object('request_id',p_request,'customer_id',i.customer_id,
    'dispatch_id',link.dispatch_id,'order_id',i.order_id,'description',p_summary))->>'ncr_id')::uuid;
  select * into details from private.fs_quality_case_details where (company_id,ncr_id) = (c,case_id) for update;
  if details.ncr_id is not null then
    if details.invoice_item_id is distinct from link.invoice_item_id then raise exception 'The complaint already identifies a different bundle' using errcode = '23514'; end if;
    return case_id;
  end if;
  select case when count(*) = 1 then min(id::text)::uuid end into job_id
  from private.fs_trace_walk(c,'packed',p_bundle,false,true) where kind = 'job';
  trace := private.fs_trace_bundle_report(c,p_bundle);
  update public.quality_ncrs n set production_job_id = job_id,
    die_id = (select j.die_id from public.production_jobs j where (j.company_id,j.id) = (c,job_id)),
    profile_id = (select p.profile_id from public.packing_list_items p where (p.company_id,p.id) = (c,p_bundle)),
    evidence = n.evidence || jsonb_build_object('invoice_id',i.id,'bundle_id',p_bundle,'trace',trace)
  where (n.company_id,n.id) = (c,case_id);
  insert into private.fs_quality_case_details(company_id,ncr_id,invoice_item_id) values(c,case_id,link.invoice_item_id);
  return case_id;
end;
$$;

create function public.quality_case_command(p_command text,p_id uuid,p jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid;
declare n public.quality_ncrs;
declare link public.invoice_packing_links;
declare d private.fs_quality_case_details;
declare task uuid;
declare stock uuid;
declare reference uuid;
declare target uuid;
begin
  if p_command = 'read' then
    c := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager']);
  else
    c := private.commercial_actor(array['owner','admin','quality','factory_manager']);
  end if;
  select * into n from public.quality_ncrs where (company_id,id) = (c,p_id);
  if n.id is null then return null; end if;
  if p_command <> 'read' then
    select * into n from public.quality_ncrs where (company_id,id) = (c,p_id) for update;
  end if;
  select * into d from private.fs_quality_case_details where (company_id,ncr_id) = (c,p_id);
  if p_command = 'read' then
    return jsonb_build_object('details',
      (select to_jsonb(d) - 'company_id' || jsonb_build_object('invoice_id',l.invoice_id,'invoice',i.invoice_number,
        'bundle',b.bundle_number,'bundle_id',b.id,'task_status',t.status)
      from public.invoice_packing_links l
      join public.invoices i on (i.company_id,i.id) = (l.company_id,l.invoice_id)
      join public.packing_list_items b on (b.company_id,b.id) = (l.company_id,l.packing_item_id)
      left join public.tasks t on (t.company_id,t.id) = (d.company_id,d.corrective_task_id)
      where (l.company_id,l.invoice_item_id) = (c,d.invoice_item_id)),
      'reworks',coalesce((select jsonb_agg(to_jsonb(r) - 'company_id' order by r.ordered_at desc,r.id)
        from public.quality_rework_orders r where (r.company_id,r.ncr_id) = (c,p_id)),'[]'),
      'eligible',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'label',q.batch_number,'kg',q.quantity_checked_kg) order by q.id)
        from (select q.* from public.quality_inspections q where (q.company_id,q.production_job_id,q.status) = (c,n.production_job_id,'rework')
          and not exists (select 1 from public.quality_rework_resolutions r where (r.company_id,r.source_inspection_id) = (c,q.id))
          and not exists (select 1 from public.quality_rework_orders r where (r.company_id,r.inspection_id) = (c,q.id)) limit 20) q),'[]'));
  end if;
  if n.status <> 'open' or d.ncr_id is null then raise exception 'Confirm the linked NCR before recording case work' using errcode = '23514'; end if;
  select * into link from public.invoice_packing_links where (company_id,invoice_item_id) = (c,d.invoice_item_id);
  if p_command = 'contain' then
    if d.recall_id is not null then return jsonb_build_object('recall_id',d.recall_id); end if;
    select profile_stock_batch_id into stock from public.packing_list_items where (company_id,id) = (c,link.packing_item_id);
    target := coalesce(stock,n.production_job_id);
    if target is null then raise exception 'Establish a physical source for this bundle before opening containment' using errcode = '23514'; end if;
    reference := private.fs_open_quality_recall(c,case when stock is null then 'job' else 'stock' end,target,n.id,'Containment from ' || n.ncr_number);
    update private.fs_quality_case_details set recall_id = reference where (company_id,ncr_id) = (c,p_id);
    return jsonb_build_object('recall_id',reference);
  elsif p_command = 'plan' then
    if d.corrective_task_id is not null then raise exception 'Corrective action has already been assigned' using errcode = '23514'; end if;
    if length(btrim(coalesce(p->>'cause',''))) not between 5 and 2000
      or length(btrim(coalesce(p->>'action',''))) not between 5 and 2000
      or (p->>'cost') is null or (p->>'cost')::numeric not between 0 and 9999999999
      or (p->>'check_on')::date < private.business_today() or (p->>'check_on') is null then
      raise exception 'Enter root cause, corrective action, cost and effectiveness date' using errcode = '22023';
    end if;
    insert into public.tasks(company_id,task_type,title,description,priority,status,related_entity_type,related_entity_id,assigned_to,due_date,created_by)
    values(c,'quality_corrective_action','Corrective action for ' || n.ncr_number,btrim(p->>'action'),'high','open',
      'quality_ncr',n.id,auth.uid(),(p->>'check_on')::date,auth.uid()) returning id into task;
    update public.quality_ncrs set cause=btrim(p->>'cause'),action=btrim(p->>'action'),updated_at=clock_timestamp() where id=p_id;
    update private.fs_quality_case_details set corrective_task_id=task,cost_inr=(p->>'cost')::numeric,check_on=(p->>'check_on')::date
    where (company_id,ncr_id)=(c,p_id);
  elsif p_command = 'effectiveness' then
    if d.check_on is null or d.check_on > private.business_today() or not exists (
      select 1 from public.tasks where (company_id,id,status) = (c,d.corrective_task_id,'completed')
    ) or length(btrim(coalesce(p->>'evidence',''))) not between 8 and 1000 then
      raise exception 'Complete the corrective task and record the effectiveness evidence on or after its review date' using errcode = '23514';
    end if;
    if d.checked_on is not null then raise exception 'Effectiveness evidence already recorded' using errcode = '23514'; end if;
    update private.fs_quality_case_details set checked_on=private.business_today(),checked_by=auth.uid(),effectiveness_note=btrim(p->>'evidence')
    where (company_id,ncr_id)=(c,p_id);
  elsif p_command = 'link' then
    reference := nullif(p->>'return_id','')::uuid;
    target := nullif(p->>'credit_id','')::uuid;
    if (reference is not null and not exists (select 1 from public.return_authorizations r where
        (r.company_id,r.id,r.packing_list_item_id)=(c,reference,link.packing_item_id)))
      or (target is not null and not exists (select 1 from public.credit_notes r where
        (r.company_id,r.id,r.invoice_id,r.status)=(c,target,link.invoice_id,'issued')))
      or (reference is null and target is null) then
      raise exception 'Choose a matching return or issued credit note for this bundle or invoice' using errcode = '23514';
    end if;
    update private.fs_quality_case_details set return_id=coalesce(reference,return_id),credit_id=coalesce(target,credit_id)
    where (company_id,ncr_id)=(c,p_id);
  else
    raise exception 'Unknown NCR action' using errcode = '22023';
  end if;
  return jsonb_build_object('id',p_id);
end;
$$;

create function private.fs_guard_quality_case_closure() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if old.status is distinct from new.status and new.status = 'closed' and (
    exists (select 1 from private.fs_quality_case_details d where (d.company_id,d.ncr_id) = (new.company_id,new.id)
      and (d.checked_on is null or d.cost_inr is null or exists (
        select 1 from public.quality_recalls r where (r.company_id,r.id) = (d.company_id,d.recall_id) and r.closed_at is null)))
    or exists (select 1 from public.quality_rework_orders r where (r.company_id,r.ncr_id) = (new.company_id,new.id) and r.resolution_id is null)
  ) then raise exception 'Complete containment, rework and the effectiveness check before closing the NCR' using errcode = '23514'; end if;
  return new;
end;
$$;
create trigger fs_guard_quality_case_closure before update of status on public.quality_ncrs
for each row execute function private.fs_guard_quality_case_closure();

create function private.fs_guard_tracked_rework_resolution() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare r public.quality_rework_orders;
begin
  select * into r from public.quality_rework_orders where (company_id,inspection_id) = (new.company_id,new.source_inspection_id);
  if r.id is not null and (r.reinspected_at is null or r.reinspected_by is distinct from auth.uid()
    or (new.approved_weight_kg,new.rejected_weight_kg) is distinct from (r.good_kg,r.rejected_kg+r.loss_kg)) then
    raise exception 'Record re-inspection against the completed rework order before release' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger fs_guard_tracked_rework_resolution before insert on public.quality_rework_resolutions
for each row execute function private.fs_guard_tracked_rework_resolution();

create function public.quality_rework_command(p_command text,p_id uuid,p jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager']);
declare q public.quality_inspections;
declare r public.quality_rework_orders;
declare n public.quality_ncrs;
declare plan uuid;
declare result uuid;
declare good numeric := (p->>'good')::numeric;
declare rejected numeric := (p->>'rejected')::numeric;
declare loss numeric := (p->>'loss')::numeric;
declare cost numeric := (p->>'cost')::numeric;
declare evidence text := btrim(coalesce(p->>'evidence',''));
begin
  if p_command = 'open' then
    select * into n from public.quality_ncrs where (company_id,id,status) = (c,(p->>'ncr')::uuid,'open') for update;
    select * into q from public.quality_inspections where (company_id,id,status) = (c,(p->>'inspection')::uuid,'rework') for update;
    if n.id is null or q.id is null or n.production_job_id is null or n.production_job_id is distinct from q.production_job_id
      or exists (select 1 from public.quality_rework_resolutions x where (x.company_id,x.source_inspection_id) = (c,q.id)) then
      raise exception 'Choose an unresolved rework inspection on the open NCR job' using errcode = '23514';
    end if;
    insert into public.quality_rework_orders(id,company_id,ncr_id,inspection_id,method,instructions,input_kg,ordered_by)
    values(p_id,c,n.id,q.id,p->>'method',evidence,q.quantity_checked_kg,auth.uid())
    on conflict (company_id,inspection_id) do nothing returning id into result;
    if result is null then raise exception 'A rework order already exists for this inspection' using errcode = '23514'; end if;
    insert into public.lineage_edges(company_id,source_table,source_id,parent_kind,parent_id,child_kind,child_id,quantity_kg,occurred_at,material)
    values(c,'quality_rework_orders',result,'job',q.production_job_id,'rework',result,q.quantity_checked_kg,clock_timestamp(),false);
    return result;
  end if;
  select * into r from public.quality_rework_orders where (company_id,id) = (c,p_id) for update;
  if r.id is null then raise exception 'Rework order is unavailable' using errcode = 'P0002'; end if;
  if p_command = 'record' then
    if r.worked_at is not null or num_nonnulls(good,rejected,loss,cost) <> 4 or least(good,rejected,loss,cost) < 0
      or good+rejected+loss <> r.input_kg or length(evidence) not between 8 and 1000 then
      raise exception 'Good, rejected and lost kilograms must reconcile to rework input with evidence and cost' using errcode = '23514';
    end if;
    update public.quality_rework_orders set good_kg=good,rejected_kg=rejected,loss_kg=loss,cost_inr=cost,
      work_evidence=evidence,worked_at=clock_timestamp() where id=p_id;
  elsif p_command = 'release' then
    if r.worked_at is null or length(evidence) not between 8 and 1000 or p->>'passed' is distinct from 'true' then
      raise exception 'Record a passing re-inspection and its report reference' using errcode = '23514';
    end if;
    if r.resolution_id is not null then return p_id; end if;
    select * into q from public.quality_inspections where (company_id,id) = (c,r.inspection_id);
    plan := coalesce(q.inspection_plan_id,private.applicable_inspection_plan(c,q.profile_id));
    if exists (
      select 1 from public.inspection_plan_items i where (i.company_id,i.plan_id) = (c,plan)
      and case when i.unit = 'visual' then p->'readings'->>i.id::text is distinct from 'true'
      else nullif(p->'readings'->>i.id::text,'')::numeric is null
        or p->'readings'->>i.id::text in ('NaN','Infinity','-Infinity')
        or nullif(p->'readings'->>i.id::text,'')::numeric < i.lower_limit
        or nullif(p->'readings'->>i.id::text,'')::numeric > i.upper_limit end
    ) then raise exception 'Re-inspection requires a passing reading for every characteristic in the plan' using errcode = '23514'; end if;
    update public.quality_rework_orders set reinspected_by=auth.uid(),reinspected_at=clock_timestamp(),
      reinspection=jsonb_build_object('reference',evidence,'plan',plan,'readings',p->'readings') where id=p_id;
    result := public.resolve_quality_rework_atomic(r.inspection_id,r.good_kg,r.rejected_kg+r.loss_kg,
      (select coalesce(full_name,email) from public.app_users where (company_id,id)=(c,auth.uid())),evidence);
    update public.quality_rework_orders set resolution_id=result where id=p_id;
  else raise exception 'Unknown rework action' using errcode = '22023';
  end if;
  return p_id;
end;
$$;

create function public.get_quality_rework_report(p_month date) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager']);
begin
  return coalesce((select jsonb_agg(to_jsonb(q) order by method,cause) from (
    select r.method,coalesce(n.cause,'Cause pending') cause,count(*) orders,count(r.resolution_id) released,
      sum(r.input_kg) input_kg,sum(r.good_kg) good_kg,sum(r.rejected_kg) rejected_kg,sum(r.loss_kg) loss_kg,sum(r.cost_inr) cost_inr
    from public.quality_rework_orders r join public.quality_ncrs n on (n.company_id,n.id) = (r.company_id,r.ncr_id)
    where r.company_id=c and (r.ordered_at at time zone 'Asia/Kolkata')::date >= p_month
      and (r.ordered_at at time zone 'Asia/Kolkata')::date < p_month + interval '1 month'
    group by r.method,coalesce(n.cause,'Cause pending')
  ) q),'[]');
end;
$$;

revoke all on function private.fs_guard_quality_case_closure(),private.fs_guard_tracked_rework_resolution(),
  public.log_quality_bundle_complaint(uuid,uuid,uuid,text),public.quality_case_command(text,uuid,jsonb),
  public.quality_rework_command(text,uuid,jsonb),public.get_quality_rework_report(date)
from public,anon,authenticated,service_role;
grant execute on function public.log_quality_bundle_complaint(uuid,uuid,uuid,text),public.quality_case_command(text,uuid,jsonb),
  public.quality_rework_command(text,uuid,jsonb),public.get_quality_rework_report(date) to authenticated;
commit;
