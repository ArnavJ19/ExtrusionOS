begin;
set local lock_timeout = '5s';

alter table public.production_job_lines
  add column allocation_id uuid not null default gen_random_uuid() unique,
  add column actual_kg numeric(14,3) check (actual_kg >= 0),
  add column actual_pieces integer check (actual_pieces >= 0),
  add column actual_metres numeric(14,3) check (actual_metres >= 0),
  add constraint fs_job_line_actual_shape check (num_nonnulls(actual_kg,actual_pieces,actual_metres) in (0,3));

create function private.fs_line_committed(p_company uuid,p_order uuid,p_line uuid,p_exclude uuid default null)
returns numeric language sql stable set search_path = pg_catalog as $$
  select coalesce(sum(case when j.status='completed' and j.actual_quantity_kg>0
    then coalesce(l.actual_kg,j.actual_quantity_kg)
    else coalesce(l.planned_kg,j.planned_quantity_kg) end),0)
  from public.production_jobs j
  left join public.production_job_lines l on (l.company_id,l.production_job_id,l.order_item_id)=(j.company_id,j.id,p_line)
  where (j.company_id,j.order_id)=(p_company,p_order) and j.status<>'cancelled'
    and j.id is distinct from p_exclude
    and (l.order_item_id is not null or not exists (
      select 1 from public.production_job_lines q where (q.company_id,q.production_job_id)=(j.company_id,j.id)
    ) and (j.source_line_id=p_line or j.source_line_id is null and j.profile_id=(
      select profile_id from public.order_items i where (i.company_id,i.id)=(p_company,p_line)
    )));
$$;

create function private.fs_assert_line_room(p_company uuid,p_order uuid,p_job uuid,p_line uuid,p_kg numeric)
returns void language plpgsql set search_path = pg_catalog as $$
declare i public.order_items;
declare target numeric;
declare dealer numeric;
declare allocated numeric;
declare other numeric;
begin
  select * into i from public.order_items where (company_id,order_id,id)=(p_company,p_order,p_line) for update nowait;
  if i.id is null then raise exception 'Production order line does not belong to the selected order' using errcode='23514'; end if;
  target:=i.quantity_kg;
  if target is null and (select count(*) from public.order_items x where (x.company_id,x.order_id)=(p_company,p_order))=1 then
    select coalesce(o.production_quantity_kg,o.manufacturing_weight_kg) into target
    from public.orders o where (o.company_id,o.id)=(p_company,p_order);
  end if;
  if target is null or target<=0 then raise exception 'Order line lacks an authoritative kilogram quantity for safe production planning' using errcode='23514'; end if;
  other:=private.fs_line_committed(p_company,p_order,p_line,p_job);
  select coalesce(sum(fulfilled_weight_kg),0) into dealer from public.order_dealer_stock_fulfillments
  where (company_id,order_id,order_item_id)=(p_company,p_order,p_line) and credited_at is null;
  select coalesce(sum(a.covered_weight_kg),0) into allocated from public.order_stock_allocations a
  join public.profile_stock_reservations r on (r.company_id,r.id)=(a.company_id,a.reservation_id)
  where (a.company_id,a.order_item_id)=(p_company,p_line) and r.status in ('active','consumed');
  if other+dealer+coalesce(p_kg,0)>target+0.001 then
    raise exception 'Production commitment exceeds the order line remaining kilogram balance' using errcode='23514';
  end if;
  if allocated>0 and (coalesce(i.manufacturing_weight_kg,i.quantity_kg) is null
    or other+allocated+coalesce(p_kg,0)>coalesce(i.manufacturing_weight_kg,i.quantity_kg)+0.001) then
    raise exception 'Stock allocation and production exceed the remaining order-line requirement' using errcode='23514';
  end if;
end;
$$;

create or replace function private.guard_production_order_balance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare order_row public.orders;
declare lines bigint;
declare plan record;
declare line record;
declare used numeric;
declare target numeric;
declare wanted numeric:=case when new.status='completed' then coalesce(new.actual_quantity_kg,0) else coalesce(new.planned_quantity_kg,0) end;
begin
  if tg_op='UPDATE' and (old.order_id,old.source_line_id,old.status,old.planned_quantity_kg,old.actual_quantity_kg,old.actual_pieces,old.actual_meters)
    is not distinct from (new.order_id,new.source_line_id,new.status,new.planned_quantity_kg,new.actual_quantity_kg,new.actual_pieces,new.actual_meters) then return new; end if;
  if new.order_id is null or new.status='cancelled' then return new; end if;
  select * into order_row from public.orders where (company_id,id)=(new.company_id,new.order_id) for update nowait;
  if order_row.id is null or order_row.current_stage in ('closed','cancelled','delivered','payment_pending') then
    raise exception 'Order is not available for production commitment' using errcode='23514';
  end if;
  select count(*) total,sum(planned_kg) planned,sum(actual_kg) actual,sum(actual_pieces) pieces,sum(actual_metres) metres,
    count(actual_kg) recorded into plan from public.production_job_lines
    where (company_id,production_job_id)=(new.company_id,new.id);
  if plan.total>1 then
    if tg_op='UPDATE' and (old.order_id,old.source_line_id,old.profile_id,old.die_id,old.finishing_type)
      is distinct from (new.order_id,new.source_line_id,new.profile_id,new.die_id,new.finishing_type) then
      raise exception 'Remove the shared line plan before changing the job source or specification' using errcode='23514';
    end if;
    if plan.planned is distinct from new.planned_quantity_kg then
      raise exception 'Shared line plans must account for the job planned kilograms' using errcode='23514';
    end if;
    if new.status='completed' and (plan.recorded<>plan.total or (plan.actual,plan.pieces,plan.metres)
      is distinct from (new.actual_quantity_kg,new.actual_pieces::bigint,new.actual_meters)) then
      raise exception 'Job completion must match measured kilograms, pieces and metres for every shared line' using errcode='23514';
    end if;
    for line in select * from public.production_job_lines l where (l.company_id,l.production_job_id)=(new.company_id,new.id) order by l.order_item_id loop
      perform private.fs_assert_line_room(new.company_id,new.order_id,new.id,line.order_item_id,
        case when new.status='completed' then line.actual_kg else line.planned_kg end);
    end loop;
    return new;
  end if;
  select count(*) into lines from public.order_items where (company_id,order_id)=(new.company_id,new.order_id);
  if lines>0 then
    if new.source_line_id is null then raise exception 'Select the exact order line before committing production quantity'; end if;
    perform private.fs_assert_line_room(new.company_id,new.order_id,new.id,new.source_line_id,wanted);
  else
    target:=coalesce(order_row.production_quantity_kg,order_row.manufacturing_weight_kg,0);
    select coalesce(sum(case when j.status='completed' and j.actual_quantity_kg>0 then j.actual_quantity_kg else j.planned_quantity_kg end),0)
    into used from public.production_jobs j where (j.company_id,j.order_id)=(new.company_id,new.order_id)
      and j.status<>'cancelled' and j.id is distinct from new.id;
    used:=used+(select coalesce(sum(fulfilled_weight_kg),0) from public.order_dealer_stock_fulfillments
      where (company_id,order_id)=(new.company_id,new.order_id) and credited_at is null);
    if target<=0 or used+wanted>target+0.001 then raise exception 'Production commitment exceeds the order line remaining kilogram balance'; end if;
  end if;
  return new;
exception when lock_not_available then
  raise exception 'Order or line balance is being changed. Refresh before retrying production planning.' using errcode='55P03';
end;
$$;
drop trigger aa_guard_stock_production_capacity on public.production_jobs;
drop trigger guard_production_order_balance on public.production_jobs;
create trigger guard_production_order_balance before insert or update of company_id,order_id,source_line_id,planned_quantity_kg,
  actual_quantity_kg,actual_pieces,actual_meters,status on public.production_jobs
for each row execute function private.guard_production_order_balance();

create function private.fs_keep_shared_job_specification() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if (old.company_id,old.order_id,old.profile_id,old.die_id,old.finishing_type,old.source_line_id,old.drawing_revision,old.length_per_piece_m)
    is distinct from (new.company_id,new.order_id,new.profile_id,new.die_id,new.finishing_type,new.source_line_id,new.drawing_revision,new.length_per_piece_m)
    and (select count(*) from public.production_job_lines where (company_id,production_job_id)=(old.company_id,old.id))>1 then
    raise exception 'Remove the shared line plan before changing the job source or specification' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger fs_keep_shared_job_specification before update on public.production_jobs
for each row execute function private.fs_keep_shared_job_specification();

create or replace function private.fs_trace_sync_job_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op='UPDATE' and (old.order_id,old.source_line_id,old.company_id) is distinct from (new.order_id,new.source_line_id,new.company_id) then
    delete from public.production_job_lines where (company_id,production_job_id)=(old.company_id,old.id);
  end if;
  if new.source_line_id is not null and (select count(*) from public.production_job_lines where (company_id,production_job_id)=(new.company_id,new.id))<=1 then
    insert into public.production_job_lines(company_id,order_id,production_job_id,order_item_id,planned_kg)
    select new.company_id,new.order_id,new.id,i.id,coalesce(new.planned_quantity_kg,0)
    from public.order_items i where (i.company_id,i.order_id,i.id,i.profile_id)=(new.company_id,new.order_id,new.source_line_id,new.profile_id)
    on conflict (company_id,production_job_id,order_item_id) do update set planned_kg=excluded.planned_kg;
  end if;
  return null;
end;
$$;

alter function private.stock_line_quantities(uuid,uuid) rename to stock_line_quantities_before_job_links;
create function private.stock_line_quantities(p_company uuid,p_line uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select private.stock_line_quantities_before_job_links(p_company,p_line) ||
    jsonb_build_object('production_committed_kg',private.fs_line_committed(p_company,i.order_id,p_line))
  from public.order_items i where (i.company_id,i.id)=(p_company,p_line);
$$;

create function public.production_job_line_command(p_command text,p_job uuid,p_expected timestamptz default null,p_lines jsonb default '[]')
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid;
declare j public.production_jobs;
declare primary_line public.order_items;
declare candidate record;
declare total numeric;
declare count_items integer;
declare changed integer;
begin
  c:=private.commercial_actor(case when p_command='read' then
    array['owner','admin','factory_manager','production_manager','production','quality'] else
    array['owner','admin','factory_manager','production_manager','production'] end);
  if p_command='read' then
    select * into j from public.production_jobs where (company_id,id)=(c,p_job);
    if j.id is null then return null; end if;
    select * into primary_line from public.order_items where (company_id,id)=(c,j.source_line_id);
    return jsonb_build_object('status',j.status,'expected',j.updated_at,'planned_kg',j.planned_quantity_kg,'primary',j.source_line_id,
      'lines',coalesce((select jsonb_agg(jsonb_build_object('id',l.order_item_id,'label',coalesce(i.item_description,i.section_code,'Order line'),
        'planned_kg',l.planned_kg,'actual_kg',l.actual_kg,'actual_pieces',l.actual_pieces,'actual_metres',l.actual_metres) order by l.order_item_id)
        from public.production_job_lines l join public.order_items i on (i.company_id,i.id)=(l.company_id,l.order_item_id)
        where (l.company_id,l.production_job_id)=(c,p_job)),'[]'),
      'choices',coalesce((select jsonb_agg(to_jsonb(q) order by label,id) from (
        select i.id,coalesce(i.item_description,i.section_code,'Order line') label from public.order_items i
        where (i.company_id,i.order_id,i.profile_id)=(c,j.order_id,j.profile_id)
          and (i.die_id,i.finishing_type,i.length_per_piece_m,i.alloy_id,i.temper_id,i.drawing_revision)
          is not distinct from (primary_line.die_id,primary_line.finishing_type,primary_line.length_per_piece_m,primary_line.alloy_id,primary_line.temper_id,primary_line.drawing_revision)
        order by label,id limit 50
      ) q),'[]'));
  end if;
  if p_command not in ('plan','measure') or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 50 then
    raise exception 'Choose one to fifty keyed order lines' using errcode='22023';
  end if;
  select * into j from public.production_jobs where (company_id,id)=(c,p_job) for update;
  if j.id is null or j.updated_at is distinct from p_expected then raise exception 'Job changed. Reload the latest line plan' using errcode='23514'; end if;
  perform 1 from public.orders where (company_id,id)=(c,j.order_id) for update nowait;
  select count(*),sum(l.kg) into count_items,total from jsonb_to_recordset(p_lines) l(id uuid,kg numeric);
  if (select count(distinct id) from jsonb_to_recordset(p_lines) l(id uuid))<>count_items then
    raise exception 'Readings must identify distinct order lines' using errcode='23514';
  end if;
  if p_command='plan' then
    if private.get_current_user_role() not in ('owner','admin','factory_manager','production_manager') then raise exception 'Planning role required' using errcode='42501'; end if;
    if j.status not in ('planned','ready') or coalesce(total,0)<=0 or total>999999999
      or not exists(select 1 from jsonb_to_recordset(p_lines) l(id uuid) where l.id=j.source_line_id) then
      raise exception 'Keep the primary order line and allocate planned kilograms before production starts' using errcode='23514';
    end if;
    select * into primary_line from public.order_items where (company_id,id)=(c,j.source_line_id);
    for candidate in select l.id,l.kg,i.profile_id,i.die_id,i.finishing_type,i.length_per_piece_m,i.alloy_id,i.temper_id,i.drawing_revision
      from jsonb_to_recordset(p_lines) l(id uuid,kg numeric) left join public.order_items i on (i.company_id,i.order_id,i.id)=(c,j.order_id,l.id)
      order by l.id
    loop
      if candidate.kg is null or candidate.kg<=0 or candidate.kg<>round(candidate.kg,3) or candidate.profile_id is distinct from j.profile_id
        or (candidate.die_id,candidate.finishing_type,candidate.length_per_piece_m,candidate.alloy_id,candidate.temper_id,candidate.drawing_revision)
          is distinct from (primary_line.die_id,primary_line.finishing_type,primary_line.length_per_piece_m,primary_line.alloy_id,primary_line.temper_id,primary_line.drawing_revision) then
        raise exception 'Shared lines must use the same profile, tooling, finishing and cut specification' using errcode='23514';
      end if;
      perform private.fs_assert_line_room(c,j.order_id,j.id,candidate.id,candidate.kg);
    end loop;
    delete from public.production_job_lines l where (l.company_id,l.production_job_id)=(c,p_job);
    insert into public.production_job_lines(company_id,order_id,production_job_id,order_item_id,planned_kg)
    select c,j.order_id,p_job,l.id,l.kg from jsonb_to_recordset(p_lines) l(id uuid,kg numeric);
    update public.production_jobs set planned_quantity_kg=total,updated_at=clock_timestamp() where id=p_job;
  else
    if j.status<>'in_progress' or count_items<2 or count_items<>(select count(*) from public.production_job_lines
      where (company_id,production_job_id)=(c,p_job)) then
      raise exception 'Record measured output for every line on the active shared job' using errcode='23514';
    end if;
    for candidate in select * from jsonb_to_recordset(p_lines) l(id uuid,kg numeric,pieces integer,metres numeric) order by l.id loop
      if num_nonnulls(candidate.kg,candidate.pieces,candidate.metres)<>3 or least(candidate.kg,candidate.pieces,candidate.metres)<0
        or candidate.metres::text in ('NaN','Infinity','-Infinity')
        or candidate.kg<>round(candidate.kg,3) or candidate.metres<>round(candidate.metres,3)
        or (candidate.kg=0) is distinct from (candidate.pieces=0) or (candidate.kg=0) is distinct from (candidate.metres=0) then
        raise exception 'Every shared line needs consistent weighed kilograms, pieces and metres' using errcode='23514';
      end if;
      perform private.fs_assert_line_room(c,j.order_id,j.id,candidate.id,candidate.kg);
      update public.production_job_lines set actual_kg=candidate.kg,actual_pieces=candidate.pieces,actual_metres=candidate.metres
        where (company_id,production_job_id,order_item_id)=(c,p_job,candidate.id);
      get diagnostics changed=row_count;
      if changed<>1 then raise exception 'The measured line is outside the shared job plan' using errcode='23514'; end if;
    end loop;
  end if;
  if p_command='measure' then update public.production_jobs set updated_at=clock_timestamp() where id=p_job; end if;
  return jsonb_build_object('id',p_job);
end;
$$;

alter table public.packing_list_items add column production_order_item_id uuid,
  add constraint fs_packed_job_line_fk foreign key (company_id,source_line_id,production_order_item_id)
    references public.production_job_lines(company_id,production_job_id,order_item_id);
create index fs_packed_job_line_idx on public.packing_list_items(company_id,source_line_id,production_order_item_id)
where production_order_item_id is not null;

create function private.fs_pack_shared_production_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare line public.production_job_lines;
declare priced public.order_items;
declare used record;
declare job public.production_jobs;
declare ready numeric;
declare quality_required boolean;
begin
  if new.source_kind is distinct from 'production' then
    if new.production_order_item_id is not null then raise exception 'Only production can use a job line' using errcode='23514'; end if;
    return new;
  end if;
  if (select count(*) from public.production_job_lines where (company_id,production_job_id)=(new.company_id,new.source_line_id))<=1 then
    if new.production_order_item_id is not null then raise exception 'Choose the original source for a single-line job' using errcode='23514'; end if;
    return new;
  end if;
  select * into job from public.production_jobs j where (j.company_id,j.id,j.status)=(new.company_id,new.source_line_id,'completed') for update;
  if job.id is null then raise exception 'Shared job must be complete before packing' using errcode='23514'; end if;
  select * into line from public.production_job_lines where (company_id,production_job_id,order_item_id)=(new.company_id,new.source_line_id,new.production_order_item_id);
  select * into priced from public.order_items where (company_id,order_id,id)=(new.company_id,new.source_record_id,line.order_item_id);
  if line.actual_kg is null or priced.id is null or priced.profile_id is distinct from new.profile_id or coalesce(priced.net_rate,0)<=0 then
    raise exception 'Choose one measured and priced order line of this shared job' using errcode='23514';
  end if;
  quality_required:=coalesce((select is_enabled from public.feature_flags where company_id=new.company_id and module_name='quality_compliance'),true);
  if coalesce(job.finishing_type,'mill_finish')<>'mill_finish' then
    ready:=private.finishing_dispatch_ready_kg(job.company_id,job.order_id,job.id,quality_required);
  else
    select coalesce(sum(p.profile_weight_kg),0) into ready from public.packaging_jobs p
    where (p.company_id,p.production_job_id,p.status)=(job.company_id,job.id,'completed') and exists (
      select 1 from public.packaging_job_materials m where (m.company_id,m.job_id)=(p.company_id,p.id) and m.quantity_required>0
    );
    if quality_required then
      ready:=least(ready,(select coalesce(sum(q.quantity_checked_kg),0) from public.quality_inspections q
        where (q.company_id,q.production_job_id,q.status)=(job.company_id,job.id,'approved') and q.finishing_job_id is null));
    end if;
  end if;
  if ready+0.001<job.actual_quantity_kg then
    raise exception 'Shared production needs full QC and packaging release before packing' using errcode='23514';
  end if;
  select coalesce(sum(private.packing_net_kg(p)),0) kg,coalesce(sum(p.number_of_pieces),0) pieces,coalesce(sum(p.net_length_m),0) metres into used
  from public.packing_list_items p
  where (p.company_id,p.source_line_id,p.production_order_item_id)=(new.company_id,new.source_line_id,new.production_order_item_id)
    and p.id is distinct from new.id;
  if used.kg+new.gross_weight_kg-new.tare_weight_kg>line.actual_kg+0.001 or used.pieces+new.number_of_pieces>line.actual_pieces
    or used.metres+new.net_length_m>line.actual_metres+0.001 then
    raise exception 'Bundle exceeds the measured output remaining on its order line' using errcode='23514';
  end if;
  new.order_item_id:=priced.id;
  new.quote_item_id:=priced.quote_item_id;
  new.net_rate:=priced.net_rate;
  new.finishing_type:=priced.finishing_type;
  return new;
end;
$$;
create trigger z_fs_pack_shared_production_line before insert or update on public.packing_list_items
for each row execute function private.fs_pack_shared_production_line();

create function public.get_shared_dispatch_lines(p_order uuid,p_edit uuid default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch']);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id',l.allocation_id,'job',l.production_job_id,'order_line',l.order_item_id,
    'label',coalesce(i.item_description,i.section_code,'Order line'),'weight',greatest(coalesce(l.actual_kg,0)-used.kg,0),
    'pieces',greatest(coalesce(l.actual_pieces,0)-used.pieces,0),'metres',greatest(coalesce(l.actual_metres,0)-used.metres,0)) order by l.production_job_id,l.order_item_id)
  from public.production_job_lines l join public.order_items i on (i.company_id,i.id)=(l.company_id,l.order_item_id)
  join public.production_jobs j on (j.company_id,j.id,j.status)=(l.company_id,l.production_job_id,'completed')
  cross join lateral (select coalesce(sum(private.packing_net_kg(p)),0) kg,coalesce(sum(p.number_of_pieces),0) pieces,coalesce(sum(p.net_length_m),0) metres
    from public.packing_list_items p
    where (p.company_id,p.source_line_id,p.production_order_item_id)=(l.company_id,l.production_job_id,l.order_item_id)
      and p.dispatch_id is distinct from p_edit) used
  where (l.company_id,l.order_id)=(c,p_order) and exists (select 1 from public.production_job_lines x
    where (x.company_id,x.production_job_id)=(l.company_id,l.production_job_id) and x.order_item_id<>l.order_item_id)), '[]');
end;
$$;

revoke all on function private.fs_line_committed(uuid,uuid,uuid,uuid),private.fs_assert_line_room(uuid,uuid,uuid,uuid,numeric),
  private.stock_line_quantities(uuid,uuid),private.fs_keep_shared_job_specification(),private.fs_pack_shared_production_line(),
  public.production_job_line_command(text,uuid,timestamptz,jsonb),public.get_shared_dispatch_lines(uuid,uuid)
from public,anon,authenticated,service_role;
grant execute on function public.production_job_line_command(text,uuid,timestamptz,jsonb),public.get_shared_dispatch_lines(uuid,uuid) to authenticated;
commit;
