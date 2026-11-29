begin;
set local lock_timeout = '5s';

-- Stage evidence extends the existing development and die trial records.
alter table public.development_projects
  add column received_inspection text check (received_inspection in ('accepted','rejected')),
  add column received_inspection_note text,
  add column received_inspected_at timestamptz,
  add column received_inspected_by uuid references public.app_users(id),
  add column inspected_die_id uuid references public.dies(id),
  add column sample_trial_id uuid references public.die_trials(id);

create table public.development_trial_evidence (
  trial_id uuid primary key references public.die_trials(id),
  company_id uuid not null references public.companies(id),
  project_id uuid not null references public.development_projects(id),
  measurements text not null check (length(btrim(measurements)) between 5 and 500),
  corrections text check (corrections is null or length(btrim(corrections)) between 5 and 500),
  photo_path text,
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp()
);
create index development_trial_evidence_project on public.development_trial_evidence(company_id,project_id,recorded_at desc);
alter table public.development_trial_evidence enable row level security;
revoke all on public.development_trial_evidence from public,anon,authenticated;
create trigger fs_development_trial_evidence_immutable before update or delete on public.development_trial_evidence
  for each row execute function private.olo_append_only();

create function private.fs_development_guard_trial() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if exists(select 1 from public.development_trial_evidence e where e.company_id = old.company_id and e.trial_id = old.id)
  then raise exception 'AP: This development trial is historical evidence. Record a new trial.' using errcode = '42501'; end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;
revoke all on function private.fs_development_guard_trial() from public,anon,authenticated;
create trigger fs_development_guard_trial before update or delete on public.die_trials
  for each row execute function private.fs_development_guard_trial();

alter function public.fs_development(text,jsonb) rename to fs_development_core;
revoke all on function public.fs_development_core(text,jsonb) from public,anon,authenticated;
alter function public.fs_development_core(text,jsonb) set schema private;

create function public.fs_development(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; d public.development_projects; v_trial_record public.die_trials; v_note text; v_result text; v_photo text; v_trial uuid; v_press text;
  v_output jsonb; v_dimension text; v_corrections text;
begin
  if p_command not in ('get','move','update','record_receipt','record_trial','select_sample','trial_photo') then
    return private.fs_development_core(p_command,p_payload);
  end if;
  if p_command in ('get','trial_photo') then
    select * into c from private.ap_ctx(array['owner','admin','sales_manager','sales','factory_manager','production_manager','production','quality']);
  elsif p_command in ('move','update') then
    select * into c from private.ap_ctx(array['owner','admin','sales_manager','sales','factory_manager','production_manager','quality']);
  else
    select * into c from private.ap_ctx(array['owner','admin','factory_manager','production_manager','quality']);
  end if;
  if p_command = 'trial_photo' then
    perform private.ap_keys(p_payload,array['trial_id']);
    select e.photo_path into v_photo from public.development_trial_evidence e
      where e.company_id = c.company_id and e.trial_id = private.ap_uuid(p_payload,'trial_id');
    if v_photo is null then raise exception 'AP: This trial has no photo.'; end if;
    return jsonb_build_object('path',v_photo);
  end if;
  if p_command = 'get' then
    v_output := private.fs_development_core(p_command,p_payload);
    select * into d from public.development_projects where id = private.ap_uuid(p_payload,'id') and company_id = c.company_id;
    return v_output || jsonb_build_object('trial_evidence',coalesce((select jsonb_agg(jsonb_build_object('trial_id',t.id,'result',t.trial_result,
      'measurements',e.measurements,'corrections',e.corrections,'has_photo',e.photo_path is not null) order by t.trial_date desc,e.recorded_at desc)
      from public.development_trial_evidence e join public.die_trials t on t.id = e.trial_id and t.company_id = e.company_id
      where e.company_id = c.company_id and e.project_id = d.id and t.die_id = d.die_id),'[]'));
  end if;

  select * into d from public.development_projects where id = private.ap_uuid(p_payload,'id') and company_id = c.company_id for update;
  if d.id is null then raise exception 'AP: Development not found.'; end if;
  if d.stage in ('released','dropped') then raise exception 'AP: This development is closed.'; end if;
  if p_command = 'update' then
    if p_payload ? 'sample_reference' and d.sample_trial_id is not null
      and p_payload ->> 'sample_reference' is distinct from d.sample_reference
    then raise exception 'AP: Change the sample reference in the passing trial section.'; end if;
    if p_payload ? 'customer_approval_reference' and (d.sample_trial_id is null or d.stage not in ('sample_submitted','customer_approval'))
    then raise exception 'AP: Submit the linked trial sample before recording customer approval.'; end if;
    return private.fs_development_core(p_command,p_payload);
  end if;
  if p_command = 'record_receipt' then
    perform private.ap_keys(p_payload,array['id','result','note']);
    if d.stage not in ('die_ordered','die_received') or d.die_id is null then raise exception 'AP: Link the delivered die before inspecting it.'; end if;
    v_result := p_payload ->> 'result';
    if v_result is null or v_result not in ('accepted','rejected') then raise exception 'AP: Choose the die inspection result.'; end if;
    v_note := private.ap_text(p_payload ->> 'note','Die receipt inspection',5,500);
    update public.development_projects set received_inspection = v_result, received_inspection_note = v_note, inspected_die_id = d.die_id,
      received_inspected_at = clock_timestamp(), received_inspected_by = c.actor_id, updated_at = clock_timestamp() where id = d.id;
    insert into public.development_events(company_id,project_id,from_stage,to_stage,note,evidence,owner_id,recorded_by)
      values(c.company_id,d.id,d.stage,d.stage,v_note,jsonb_build_object('receipt_inspection',v_result,'die_id',d.die_id),d.owner_id,c.actor_id);
    return jsonb_build_object('id',d.id,'result',v_result);
  elsif p_command = 'record_trial' then
    perform private.ap_keys(p_payload,array['id','result','dimensional_status','measurements','corrections','photo_path']);
    if d.stage <> 'trial' or d.die_id is null then raise exception 'AP: Move the received die to trials before recording a trial.'; end if;
    v_result := p_payload ->> 'result'; v_dimension := p_payload ->> 'dimensional_status';
    if v_result is null or v_result not in ('pass','fail','conditional') or v_dimension is null or v_dimension not in ('within_tolerance','marginal','out_of_spec')
    then raise exception 'AP: Record a trial and dimensional result.'; end if;
    if v_result = 'pass' and v_dimension <> 'within_tolerance' then raise exception 'AP: A passed trial needs dimensions within tolerance.'; end if;
    v_note := private.ap_text(p_payload ->> 'measurements','Trial measurements',5,500);
    v_corrections := private.ap_text(p_payload ->> 'corrections','Correction or next action',5,500,v_result <> 'pass');
    v_photo := nullif(p_payload ->> 'photo_path','');
    if v_photo is not null and (v_photo !~ ('^' || c.company_id || '/development-trials/' || d.id || '/[A-Za-z0-9._-]{5,200}$')
      or not exists(select 1 from storage.objects o where o.bucket_id = 'documents' and o.name = v_photo))
    then raise exception 'AP: The trial photo must be uploaded to this development.'; end if;
    select m.machine_name into v_press from public.machines m where m.company_id = c.company_id and m.id = (d.feasibility ->> 'press_id')::uuid;
    insert into public.die_trials(company_id,die_id,trial_date,trial_result,dimensional_status,correction_required,remarks,trial_by,trial_press)
    values(c.company_id,d.die_id,private.ist_today(),v_result,v_dimension,v_result <> 'pass',v_note,c.actor_id,v_press) returning id into v_trial;
    insert into public.development_trial_evidence(trial_id,company_id,project_id,measurements,corrections,photo_path,recorded_by)
      values(v_trial,c.company_id,d.id,v_note,v_corrections,v_photo,c.actor_id);
    update public.development_projects set sample_trial_id = null, customer_approval_reference = null, updated_at = clock_timestamp() where id = d.id;
    return jsonb_build_object('trial_id',v_trial,'result',v_result);
  elsif p_command = 'select_sample' then
    perform private.ap_keys(p_payload,array['id','trial_id','reference']);
    if d.stage not in ('trial','sample_submitted','customer_approval') then raise exception 'AP: Select the trial for the customer sample after trials begin.'; end if;
    select dt.* into v_trial_record from public.development_trial_evidence e join public.die_trials dt on dt.id = e.trial_id and dt.company_id = e.company_id
      where e.company_id = c.company_id and e.project_id = d.id and dt.die_id = d.die_id
      order by dt.trial_date desc,e.recorded_at desc,dt.id limit 1;
    if v_trial_record.id is distinct from private.ap_uuid(p_payload,'trial_id') or v_trial_record.trial_result <> 'pass'
    then raise exception 'AP: The latest documented die trial must pass before it can be selected for the sample.'; end if;
    v_note := private.ap_text(p_payload ->> 'reference','Sample reference',2,120);
    update public.development_projects set sample_trial_id = v_trial_record.id, sample_reference = v_note,
      customer_approval_reference = case when sample_trial_id = v_trial_record.id and sample_reference = v_note then customer_approval_reference else null end,
      updated_at = clock_timestamp() where id = d.id;
    return jsonb_build_object('trial_id',v_trial_record.id,'sample_reference',v_note);
  end if;

  v_result := p_payload ->> 'to_stage';
  if d.stage = 'feasibility' and v_result = 'die_quotation' then
    if coalesce(d.feasibility ->> 'verdict','') <> 'feasible' then raise exception 'AP: Record a feasible verdict before quoting the die.'; end if;
    if d.drawing_reference is null or d.feasibility ->> 'ccd_mm' is null or d.feasibility ->> 'weight_kg_per_m' is null
      or d.feasibility ->> 'min_wall_mm' is null or d.feasibility ->> 'tongue_ratio' is null
      or not exists(select 1 from public.machines m where m.company_id = c.company_id and m.id = (d.feasibility ->> 'press_id')::uuid
        and m.machine_type = 'extrusion_press' and m.is_active)
    then raise exception 'AP: Record the drawing, feasibility measurements and active press before quoting the die.'; end if;
  elsif (d.stage = 'die_ordered' and v_result = 'die_received') or (d.stage = 'die_received' and v_result = 'trial') then
    if d.die_id is null or d.inspected_die_id is distinct from d.die_id or d.received_inspection is distinct from 'accepted'
    then raise exception 'AP: Record an accepted receipt inspection for the linked die before moving on.'; end if;
  elsif (d.stage = 'trial' and v_result = 'sample_submitted') or (d.stage = 'customer_approval' and v_result = 'released') then
    if not exists(select 1 from public.development_trial_evidence e join public.die_trials x on x.id = e.trial_id and x.company_id = e.company_id
      where e.company_id = c.company_id and e.project_id = d.id and e.trial_id = d.sample_trial_id and x.die_id = d.die_id and x.trial_result = 'pass')
    then raise exception 'AP: Select a passing trial for the customer sample first.'; end if;
    if v_result = 'released' and not exists(select 1 from public.dies x where x.company_id = c.company_id and x.id = d.die_id
      and x.profile_id = d.profile_id and x.die_status in ('active','approved') and x.deleted_at is null)
    then raise exception 'AP: Release requires an approved die for the linked production profile.'; end if;
  end if;
  return private.fs_development_core(p_command,p_payload);
end
$$;
revoke all on function public.fs_development(text,jsonb) from public,anon;
grant execute on function public.fs_development(text,jsonb) to authenticated;

-- Approved requirements can create a linked requisition or a foundry planning task.
create table public.mrp_supply_handoffs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  plan_id uuid not null references public.mrp_weekly_plans(id),
  line_key text not null,
  task_id uuid not null references public.tasks(id),
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique(company_id,plan_id,line_key)
);
create index mrp_supply_handoffs_open_lookup on public.mrp_supply_handoffs(company_id,line_key,created_at desc);
alter table public.mrp_supply_handoffs enable row level security;
revoke all on public.mrp_supply_handoffs from public,anon,authenticated;
alter table public.purchase_requisitions drop constraint purchase_requisitions_source_table_check;
alter table public.purchase_requisitions add constraint purchase_requisitions_source_table_check
  check (source_table in ('inventory_items','packaging_materials','mrp_supply_handoffs'));

alter function public.fs_mrp(text,jsonb) rename to fs_mrp_core;
revoke all on function public.fs_mrp_core(text,jsonb) from public,anon,authenticated;
alter function public.fs_mrp_core(text,jsonb) set schema private;

create function public.fs_mrp(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; p public.mrp_weekly_plans; v_line jsonb; v_out jsonb; v_requisition uuid; v_handoff uuid; v_task uuid; v_key text; v_target text[];
begin
  if p_command not in ('plan','action','raise') then return private.fs_mrp_core(p_command,p_payload); end if;
  select * into c from private.ap_ctx(array['owner','admin','factory_manager','inventory_manager','accounts','production_manager']);
  if p_command = 'plan' then
    v_out := private.fs_mrp_core(p_command,p_payload);
    if v_out #>> '{approved,id}' is null then return v_out; end if;
    return jsonb_set(v_out,'{approved,handoffs}',coalesce((select jsonb_object_agg(h.line_key,jsonb_build_object('task_id',h.task_id,'requisition_id',r.id))
      from public.mrp_supply_handoffs h left join public.purchase_requisitions r on r.company_id = c.company_id and r.source_table = 'mrp_supply_handoffs' and r.source_id = h.id
      where h.company_id = c.company_id and h.plan_id = (v_out #>> '{approved,id}')::uuid),'{}'));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':fs4-mrp',0));
  if p_command = 'action' then
    select h.id into v_handoff from public.mrp_supply_handoffs h where h.company_id = c.company_id
      and h.plan_id = private.ap_uuid(p_payload,'plan_id') and h.line_key = p_payload ->> 'line_key';
    if v_handoff is not null and p_payload ->> 'action' = 'po_raised'
      and not exists(select 1 from public.purchase_orders o where o.company_id = c.company_id
        and upper(o.po_number) = upper(btrim(p_payload ->> 'reference')) and o.status not in ('draft','cancelled'))
    then raise exception 'AP: Enter the number of an issued purchase order from this company.'; end if;
    if v_handoff is not null and p_payload ->> 'action' = 'cast_planned'
      and not exists(select 1 from public.foundry_batches b where b.company_id = c.company_id
        and upper(b.batch_number) = upper(btrim(p_payload ->> 'reference')) and b.status <> 'cancelled')
    then raise exception 'AP: Enter the number of a foundry batch from this company.'; end if;
    v_out := private.fs_mrp_core(p_command,p_payload);
    update public.tasks t set status = 'completed', completed_at = clock_timestamp(), updated_at = clock_timestamp()
      from public.mrp_supply_handoffs h where h.company_id = c.company_id and h.plan_id = (v_out ->> 'plan_id')::uuid
      and h.line_key = v_out ->> 'line_key' and t.company_id = c.company_id and t.id = h.task_id and t.status in ('open','in_progress');
    update public.purchase_requisitions r
      set status = case when v_out ->> 'action' = 'po_raised' then 'ordered' else 'cancelled' end,
        reference = p_payload ->> 'reference', status_note = p_payload ->> 'note', decided_by = c.actor_id, decided_at = clock_timestamp()
      from public.mrp_supply_handoffs h where h.company_id = c.company_id and h.plan_id = (v_out ->> 'plan_id')::uuid and h.line_key = v_out ->> 'line_key'
        and r.company_id = c.company_id and r.source_table = 'mrp_supply_handoffs' and r.source_id = h.id and r.status = 'open';
    return v_out;
  end if;
  perform private.ap_keys(p_payload,array['plan_id','line_key']);
  select * into p from public.mrp_weekly_plans where company_id = c.company_id and id = private.ap_uuid(p_payload,'plan_id') and status = 'approved';
  v_key := private.ap_text(p_payload ->> 'line_key','Plan line',3,160);
  select x into v_line from jsonb_array_elements(p.lines) x where x ->> 'line_key' = v_key;
  if v_line is null then raise exception 'AP: An approved material plan line is required.'; end if;
  if exists(select 1 from public.mrp_plan_actions a where a.company_id = c.company_id and a.plan_id = p.id and a.line_key = v_key)
  then raise exception 'AP: This line is already actioned.'; end if;
  select h.task_id,r.id into v_task,v_requisition from public.mrp_supply_handoffs h
    left join public.purchase_requisitions r on r.company_id = c.company_id and r.source_table = 'mrp_supply_handoffs' and r.source_id = h.id
    where h.company_id = c.company_id and h.plan_id = p.id and h.line_key = v_key;
  if v_task is not null then return jsonb_build_object('task_id',v_task,'requisition_id',v_requisition,'existing',true); end if;

  if exists(select 1 from public.mrp_supply_handoffs h join public.tasks t on t.id = h.task_id and t.company_id = h.company_id
    where h.company_id = c.company_id and h.line_key = v_key and t.status in ('open','in_progress'))
  then raise exception 'AP: An earlier approved plan already has an open handoff for this material. Review that task first.'; end if;
  v_target := case when v_line ->> 'action' = 'cast' then array['production_manager','factory_manager','owner','admin']
    else array['inventory_manager','factory_manager','owner','admin'] end;
  insert into public.tasks(company_id,task_type,title,description,priority,assigned_to,created_by,due_date)
  values(c.company_id,'manual',case when v_line ->> 'action' = 'cast' then 'Plan melt for ' else 'Purchase ' end || (v_line ->> 'label'),
    'Approved material requirement ' || (v_line ->> 'quantity') || ' ' || coalesce(v_line ->> 'unit','') ||
      '. Open Production > Material plan to review its order and job drivers. Record the purchase order or cast against the approved line.',
    'normal',private.olo_pick_assignee(c.company_id,v_target),c.actor_id,(v_line ->> 'need_by')::date)
  returning id into v_task;
  insert into public.mrp_supply_handoffs(company_id,plan_id,line_key,task_id,created_by)
    values(c.company_id,p.id,v_key,v_task,c.actor_id) returning id into v_handoff;
  if v_line ->> 'action' = 'buy' then
    insert into public.purchase_requisitions(company_id,source_table,source_id,item_label,unit,quantity,need_by,task_id,created_by)
      values(c.company_id,'mrp_supply_handoffs',v_handoff,v_line ->> 'label',v_line ->> 'unit',(v_line ->> 'quantity')::numeric,
        (v_line ->> 'need_by')::date,v_task,c.actor_id) returning id into v_requisition;
  end if;
  return jsonb_build_object('task_id',v_task,'requisition_id',v_requisition,'existing',false);
end
$$;
revoke all on function public.fs_mrp(text,jsonb) from public,anon;
grant execute on function public.fs_mrp(text,jsonb) to authenticated;

create function private.fs_mrp_requisition_result() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare h public.mrp_supply_handoffs; v_actor uuid;
begin
  select * into h from public.mrp_supply_handoffs x where x.company_id = new.company_id and x.id = new.source_id;
  if h.id is null then raise exception 'AP: Material plan handoff not found.'; end if;
  if new.status = 'ordered' and not exists(select 1 from public.purchase_orders o where o.company_id = new.company_id
    and upper(o.po_number) = upper(btrim(new.reference)) and o.status not in ('draft','cancelled'))
  then raise exception 'AP: Enter the number of an issued purchase order from this company.'; end if;
  v_actor := coalesce(new.decided_by,auth.uid(),h.created_by);
  insert into public.mrp_plan_actions(company_id,plan_id,line_key,action,reference,note,recorded_by)
  values(new.company_id,h.plan_id,h.line_key,case when new.status = 'ordered' then 'po_raised' else 'not_needed' end,
    new.reference,new.status_note,v_actor) on conflict (plan_id,line_key) do nothing;
  update public.tasks set status = case when new.status = 'ordered' then 'completed' else 'cancelled' end,
    completed_at = case when new.status = 'ordered' then clock_timestamp() end,updated_at = clock_timestamp()
    where company_id = new.company_id and id = h.task_id and status in ('open','in_progress');
  return new;
end
$$;
revoke all on function private.fs_mrp_requisition_result() from public,anon,authenticated;
create trigger fs_mrp_requisition_result after update of status on public.purchase_requisitions
  for each row when (new.source_table = 'mrp_supply_handoffs' and old.status = 'open' and new.status in ('ordered','cancelled'))
  execute function private.fs_mrp_requisition_result();

alter function public.ap_reorder(text,jsonb) rename to fs_ap_reorder_core;
revoke all on function public.fs_ap_reorder_core(text,jsonb) from public,anon,authenticated;
alter function public.fs_ap_reorder_core(text,jsonb) set schema private;

create function public.ap_reorder(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record;
begin
  if p_command = 'update_requisition' then
    select * into c from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager']);
    if exists(select 1 from public.purchase_requisitions r where r.company_id = c.company_id
      and r.id = private.ap_uuid(p_payload,'id') and r.source_table = 'mrp_supply_handoffs')
    then perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':fs4-mrp',0)); end if;
  end if;
  return private.fs_ap_reorder_core(p_command,p_payload);
end
$$;
revoke all on function public.ap_reorder(text,jsonb) from public,anon;
grant execute on function public.ap_reorder(text,jsonb) to authenticated;

commit;
