begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The breakdown spare issue remains the stock authority. This immutable link
-- identifies the work order and prevents a retried request from issuing again,
-- including after the existing owner/admin spare-return correction.
create table private.work_order_spare_issue_requests (
  company_id uuid not null references public.companies(id),
  request_id uuid not null,
  work_order_id uuid not null references public.maintenance_work_orders(id),
  spare_part_id uuid not null references public.maintenance_spare_parts(id),
  quantity numeric(12,3) not null check (quantity > 0),
  actor_id uuid not null references public.app_users(id),
  reason text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(company_id, request_id)
);
alter table private.work_order_spare_issue_requests enable row level security;
revoke all on private.work_order_spare_issue_requests from public, anon, authenticated, service_role;
create trigger work_order_spare_issue_requests_immutable before update or delete on private.work_order_spare_issue_requests
  for each row execute function private.fs_immutable_ledger();
create index work_order_spare_issue_requests_work_order on private.work_order_spare_issue_requests(company_id, work_order_id);

create function private.issue_work_order_spare(p_company uuid, p_actor uuid, p jsonb) returns uuid
language plpgsql set search_path = pg_catalog
as $$
declare
  w public.maintenance_work_orders;
  r private.work_order_spare_issue_requests;
  request_id uuid := nullif(p->>'request_id','')::uuid;
  part_id uuid := nullif(p->>'spare_part_id','')::uuid;
  quantity numeric := (p->>'quantity_used')::numeric;
  note text := btrim(coalesce(p->>'note',''));
  needed numeric;
  issued numeric;
begin
  if p - array['id','request_id','spare_part_id','quantity_used','note'] <> '{}'::jsonb
     or request_id is null or part_id is null or quantity is null or quantity::text in ('NaN','Infinity','-Infinity')
     or quantity <= 0 or quantity > 100000 or quantity <> round(quantity,3)
     or length(note) not between 5 and 300 then
    raise exception 'Record the actual spare quantity and issue reason' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('work-order-spare:' || request_id::text, 0));
  select * into r from private.work_order_spare_issue_requests x
    where x.company_id=p_company and x.request_id=issue_work_order_spare.request_id;
  if found then
    if r.work_order_id is distinct from (p->>'id')::uuid or r.spare_part_id <> part_id
       or r.quantity <> quantity or r.actor_id <> p_actor or r.reason <> note then
      raise exception 'This spare issue identity was already used for different observations' using errcode='23514';
    end if;
    return r.work_order_id;
  end if;
  select * into w from public.maintenance_work_orders x where x.company_id=p_company and x.id=(p->>'id')::uuid for update;
  if not found or w.status <> 'in_progress' or w.source_kind <> 'breakdown' then
    raise exception 'Choose an in-progress work order linked to a breakdown' using errcode='23514';
  end if;
  perform 1 from public.breakdown_logs b
    where b.company_id=p_company and b.id=w.source_id and b.machine_ref_id=w.machine_id and b.status <> 'resolved' for update;
  if not found then raise exception 'The linked machine breakdown is missing or closed' using errcode='23514'; end if;
  select x.quantity_required into needed from public.maintenance_work_order_parts x
    where x.company_id=p_company and x.work_order_id=w.id and x.spare_part_id=part_id;
  if not found then raise exception 'Add the spare requirement before issue' using errcode='23514'; end if;
  select coalesce(sum(u.quantity_used),0) into issued from public.breakdown_spare_part_usage u
    where u.company_id=p_company and u.breakdown_id=w.source_id and u.spare_part_id=part_id;
  if issued + quantity > needed then raise exception 'Spare issue exceeds the remaining recorded requirement' using errcode='23514'; end if;

  insert into public.breakdown_spare_part_usage(id,company_id,breakdown_id,spare_part_id,quantity_used,notes)
  values (request_id,p_company,w.source_id,part_id,quantity,note);
  insert into private.work_order_spare_issue_requests(company_id,request_id,work_order_id,spare_part_id,quantity,actor_id,reason)
  values(p_company,request_id,w.id,part_id,quantity,p_actor,note);
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values(p_company,p_actor,'maintenance_work_order.spare_issued','maintenance_work_order',w.id,
    jsonb_build_object('usage_id',request_id,'breakdown_id',w.source_id,'spare_part_id',part_id,'quantity',quantity,'reason',note));
  return w.id;
end;
$$;
revoke all on function private.issue_work_order_spare(uuid,uuid,jsonb) from public, anon, authenticated, service_role;

do $migration$
declare definition text := replace(pg_get_functiondef('public.die_engineering_command(text,jsonb)'::regprocedure),chr(13),'');
  view_definition text := replace(pg_get_functiondef('private.p9_work_order_view(uuid,uuid,boolean,uuid)'::regprocedure),chr(13),'');
  release_definition text := replace(pg_get_functiondef('private.return_machine_to_service_atomic(uuid,text)'::regprocedure),chr(13),'');
  auth_anchor constant text := '  elsif p_command in (''work_order.start'',''work_order.part'',''work_order.complete'') then a := private.olo_actor(private.olo_reader_roles());';
  case_anchor constant text := '  when ''work_order.start'', ''work_order.part'', ''work_order.complete'' then';
  view_anchor constant text := '''quantity_required'', x.quantity_required, ''current_stock'', s.current_stock, ''shortage'', greatest(x.quantity_required - coalesce(s.current_stock, 0), 0),';
  where_anchor constant text := '    where x.company_id = p_company and x.work_order_id = w.id;';
  release_anchor constant text := '  select id into v_last from public.breakdown_logs where company_id = v_company_id and machine_ref_id = p_machine_id';
begin
  if length(definition) - length(replace(definition, auth_anchor, '')) <> length(auth_anchor)
     or length(definition) - length(replace(definition, case_anchor, '')) <> length(case_anchor) then
    raise exception 'Review the installed maintenance work-order command before integrating spare issue';
  end if;
  definition := replace(definition, auth_anchor,
    '  elsif p_command = ''work_order.issue'' then a := private.olo_actor(array[''owner'',''admin'',''inventory_manager'']);
' || auth_anchor);
  execute replace(definition, case_anchor, $case$
  when 'work_order.issue' then
    v_source := private.issue_work_order_spare(company, actor, p);
    return private.p9_work_order_view(company, v_source, maintenance_cost, actor);

  $case$ || case_anchor);
  if length(view_definition) - length(replace(view_definition, view_anchor, '')) <> length(view_anchor)
     or length(view_definition) - length(replace(view_definition, where_anchor, '')) <> length(where_anchor) then
    raise exception 'Review the installed work-order part summary before adding issue progress';
  end if;
  view_definition := replace(view_definition, view_anchor, $view$
    'quantity_required', x.quantity_required, 'quantity_issued', issued.quantity, 'current_stock', s.current_stock,
    'shortage', greatest(x.quantity_required - coalesce(issued.quantity, 0) - coalesce(s.current_stock, 0), 0),
  $view$);
  execute replace(view_definition, where_anchor, $where$
    left join lateral (
      select sum(u.quantity_used) quantity
      from public.breakdown_spare_part_usage u
      where w.source_kind='breakdown' and u.company_id=w.company_id and u.breakdown_id=w.source_id and u.spare_part_id=x.spare_part_id
    ) issued on true
  $where$ || where_anchor);
  if length(release_definition) - length(replace(release_definition, release_anchor, '')) <> length(release_anchor) then
    raise exception 'Review the machine release command before adding the work-order hold';
  end if;
  execute replace(release_definition, release_anchor, $release$
  if exists (select 1 from public.maintenance_work_orders w
    where w.company_id=v_company_id and w.machine_id=p_machine_id and w.source_kind='breakdown'
      and w.status not in ('done','cancelled')) then
    raise exception 'Complete or formally cancel the open breakdown work order before returning the machine to service' using errcode='23514';
  end if;
  $release$ || release_anchor);
end
$migration$;

commit;
