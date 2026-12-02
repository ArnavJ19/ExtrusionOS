begin;
set local lock_timeout='5s';

create unique index if not exists fs_scrap_lot_company_key on public.foundry_aluminium_scrap(company_id,id);
create unique index if not exists fs_cutting_run_company_key on public.cutting_actual_runs(company_id,id);
create unique index if not exists fs_scrap_record_company_key on public.scrap_records(company_id,id);
alter table public.foundry_aluminium_scrap
  add column source_cutting_run_id uuid,
  add column source_finishing_job_id uuid,
  add constraint fs_scrap_cutting_fk foreign key(company_id,source_cutting_run_id) references public.cutting_actual_runs(company_id,id),
  add constraint fs_scrap_finishing_fk foreign key(company_id,source_finishing_job_id) references public.finishing_jobs(company_id,id),
  add constraint fs_scrap_record_company_fk foreign key(company_id,source_scrap_record_id) references public.scrap_records(company_id,id) not valid,
  add constraint fs_scrap_one_origin check(num_nonnulls(source_cutting_run_id,source_finishing_job_id,source_scrap_record_id)<=1);
create unique index fs_scrap_cutting_lot_idx on public.foundry_aluminium_scrap(company_id,source_cutting_run_id) where source_cutting_run_id is not null;
create index fs_scrap_finishing_lot_idx on public.foundry_aluminium_scrap(company_id,source_finishing_job_id) where source_finishing_job_id is not null;

alter table public.stock_ledger_accounts
  add column foundry_scrap_id uuid,
  add constraint fs_stock_scrap_fk foreign key(company_id,foundry_scrap_id) references public.foundry_aluminium_scrap(company_id,id),
  drop constraint fs_stock_account_source,
  add constraint fs_stock_account_source check (
    num_nonnulls(inventory_item_id,foundry_billet_id,maintenance_spare_part_id,profile_stock_batch_id,finishing_job_id,foundry_scrap_id)=1
    and case material_kind
      when 'inventory_item' then inventory_item_id is not null
      when 'foundry_billet' then foundry_billet_id is not null and unit='kg'
      when 'maintenance_spare' then maintenance_spare_part_id is not null
      when 'finished_stock' then profile_stock_batch_id is not null and unit='kg' and opening_custody is not null
      when 'finishing_custody' then finishing_job_id is not null and unit='kg' and opening_custody is not null
      when 'foundry_scrap' then foundry_scrap_id is not null and unit='kg' and opening_custody='scrap_bin'
      else false end);
create unique index fs_stock_scrap_account on public.stock_ledger_accounts(company_id,foundry_scrap_id) where foundry_scrap_id is not null;

create table public.scrap_lot_outflows (
  id uuid primary key,
  company_id uuid not null,
  lot_id uuid not null,
  disposition text not null check(disposition in ('rework','sale')),
  weight_kg numeric(14,3) not null check(weight_kg>0 and weight_kg<'Infinity'::numeric),
  destination_reference text not null check(length(destination_reference) between 5 and 500),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,lot_id) references public.foundry_aluminium_scrap(company_id,id),
  foreign key(company_id,recorded_by) references public.app_users(company_id,id)
);
create index fs_scrap_lot_outflows_lot_idx on public.scrap_lot_outflows(company_id,lot_id,recorded_at);
create index fs_scrap_lot_outflows_staff_idx on public.scrap_lot_outflows(company_id,recorded_by);
alter table public.scrap_lot_outflows enable row level security;
revoke all on public.scrap_lot_outflows from public,anon,authenticated,service_role;
create trigger fs_scrap_lot_outflows_immutable before update or delete on public.scrap_lot_outflows
  for each row execute function private.fs_immutable_ledger();

insert into public.entity_types values
  ('scrap_record','scrap_records','Production scrap posting','/production'),
  ('scrap_lot_outflow','scrap_lot_outflows','Scrap lot withdrawal','/foundry/scrap')
on conflict do nothing;

-- Historical availability remains an observed opening until checked against a count.
insert into public.stock_ledger_accounts(company_id,material_kind,foundry_scrap_id,unit,observed_opening_quantity,opening_custody,opening_snapshot)
select company_id,'foundry_scrap',id,'kg',coalesce(available_weight_kg,weight_kg,0),'scrap_bin',
  jsonb_build_object('basis','observed_projection','received_kg',weight_kg,'status',status)
from public.foundry_aluminium_scrap;

create function private.fs_capture_scrap_lot() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare a public.stock_ledger_accounts; e public.stock_custody_events; prior numeric:=0;
  actual numeric:=coalesce(new.available_weight_kg,new.weight_kg,0); ref uuid:=new.id; kind text; source text:='foundry_scrap';
  context text[]:=string_to_array(nullif(current_setting('extrusionos.scrap_posting',true),''),':');
begin
  if actual<0 or actual>new.weight_kg or not actual<'Infinity'::numeric then
    raise exception 'Scrap lot availability must reconcile to its received weight' using errcode='23514';
  end if;
  if tg_op='INSERT' then
    insert into public.stock_ledger_accounts(company_id,material_kind,foundry_scrap_id,unit,observed_opening_quantity,opening_custody,opening_snapshot)
      values(new.company_id,'foundry_scrap',new.id,'kg',0,'scrap_bin',jsonb_build_object('basis','created_with_ledger')) returning * into a;
    kind:='scrap_receipt';
    if new.source_scrap_record_id is not null then source:='scrap_record'; ref:=new.source_scrap_record_id;
    elsif new.source_cutting_run_id is not null then source:='cutting_run'; ref:=new.source_cutting_run_id;
    elsif new.source_finishing_job_id is not null then source:='finishing_job'; ref:=new.source_finishing_job_id; end if;
  else
    if (new.company_id,new.source_scrap_record_id,new.source_cutting_run_id,new.source_finishing_job_id) is distinct from
      (old.company_id,old.source_scrap_record_id,old.source_cutting_run_id,old.source_finishing_job_id) then
      raise exception 'Scrap lot origin is retained after posting' using errcode='23514';
    end if;
    prior:=coalesce(old.available_weight_kg,old.weight_kg,0);
    if prior=actual then return new; end if;
    select * into a from public.stock_ledger_accounts where (company_id,foundry_scrap_id)=(new.company_id,new.id) for update;
    if not found or (private.fs_stock_custody_balance(a)).kg<>prior then
      raise exception 'Reconcile the scrap ledger before posting a withdrawal' using errcode='23514';
    end if;
    if context is not null then
      kind:=case when context[1]='furnace' then case when actual<prior then 'remelt_issue' else 'remelt_return' end else context[1] end;
      source:=context[2]; ref:=context[3]::uuid;
    else
      kind:=case when new.status='returned' then 'scrap_supplier_return' else 'scrap_weight_correction' end;
    end if;
  end if;
  if prior<>actual then
    e:=private.fs_new_custody_event(a,kind,source,ref,jsonb_build_object('kg',prior),
      jsonb_build_object('kg',actual,'lot_id',new.id,'status',new.status));
    perform private.fs_post_custody_leg(e,'scrap_bin',row(actual-prior,0,0),null,
      case when tg_op='INSERT' then new.received_date else private.business_today() end);
  end if;
  return new;
end;
$$;
create trigger fs_capture_scrap_lot after insert or update on public.foundry_aluminium_scrap
  for each row execute function private.fs_capture_scrap_lot();

create function private.fs_post_cutting_scrap() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare kg numeric:=(new.payload->>'scrap_weight_kg')::numeric;
begin
  if kg is null or kg=0 then return new; end if;
  if not (kg>0 and kg<=new.source_weight_kg) or kg<>round(kg,3) then
    raise exception 'Record the weighed cutting waste to three decimal places' using errcode='23514';
  end if;
  insert into public.foundry_aluminium_scrap(company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,
    scrap_quality,status,received_date,origin_reference,created_by,alloy,scrap_category,source_cutting_run_id)
  values(new.company_id,private.next_business_number_locked('public.foundry_aluminium_scrap'::regclass,'scrap_number',new.company_id,'SCR',private.business_today()),
    'in_house',kg,kg,case when coalesce(new.source_snapshot->>'finish','mill_finish')='mill_finish' then 'clean' else 'painted' end,
    'available',private.business_today(),'Weighed cutting waste from run '||new.id,new.recorded_by,
    new.source_snapshot->>'alloy','saw_cut',new.id);
  return new;
end;
$$;
create trigger fs_post_cutting_scrap after insert on public.cutting_actual_runs
  for each row execute function private.fs_post_cutting_scrap();

do $patch$
declare f text:=pg_get_functiondef('public.sync_foundry_scrap_usage()'::regprocedure);
  d text:=pg_get_functiondef('private.record_material_disposition(text,uuid,uuid,text,numeric,integer,text)'::regprocedure);
begin
  if strpos(f,'  perform private.apply_foundry_source_delta')=0 or strpos(d,'created_by, alloy, scrap_category)')=0
    or strpos(d,'auth.uid(), v_alloy, v_label)')=0 then raise exception 'Scrap origin writer anchors are missing'; end if;
  execute replace(replace(replace(f,'declare',
    $new$declare
  previous_context text:=coalesce(current_setting('extrusionos.scrap_posting',true),'');$new$),
    '  perform private.apply_foundry_source_delta',
    $new$  perform set_config('extrusionos.scrap_posting','furnace:foundry_batch:'||new.id,true);
  perform private.apply_foundry_source_delta$new$),
    '  return new;',
    $new$  perform set_config('extrusionos.scrap_posting',previous_context,true);
  return new;$new$);
  execute replace(replace(d,'created_by, alloy, scrap_category)','created_by, alloy, scrap_category, source_finishing_job_id)'),
    'auth.uid(), v_alloy, v_label)',$new$auth.uid(), v_alloy, v_label, case when p_source_type='finishing_reject' then p_source_id end)$new$);
end;
$patch$;
create function private.fs_post_scrap_outflow() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare lot public.foundry_aluminium_scrap; remaining numeric;
  previous_context text:=coalesce(current_setting('extrusionos.scrap_posting',true),'');
begin
  select * into lot from public.foundry_aluminium_scrap where (company_id,id)=(new.company_id,new.lot_id) for update;
  remaining:=coalesce(lot.available_weight_kg,lot.weight_kg,0)-new.weight_kg;
  if not found or lot.status not in ('available','reserved') or remaining<0 then
    raise exception 'Scrap lot is held or its remaining kilograms are below this withdrawal' using errcode='23514';
  end if;
  perform set_config('extrusionos.scrap_posting','scrap_'||new.disposition||':scrap_lot_outflow:'||new.id,true);
  update public.foundry_aluminium_scrap set available_weight_kg=remaining,status=case when remaining=0 then 'used' else 'reserved' end
    where (company_id,id)=(new.company_id,new.lot_id);
  perform set_config('extrusionos.scrap_posting',previous_context,true);
  return new;
end;
$$;
create trigger fs_post_scrap_outflow after insert on public.scrap_lot_outflows
  for each row execute function private.fs_post_scrap_outflow();

create function public.record_scrap_lot_outflow(p_request uuid,p_lot uuid,p_disposition text,p_kg numeric,p_reference text) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','inventory_manager']);
  ref text:=btrim(p_reference); previous public.scrap_lot_outflows;
begin
  if num_nulls(p_request,p_lot,p_disposition,p_kg,ref)<>0 or p_disposition not in ('sale','rework')
    or not (p_kg>0 and p_kg<100000000) or p_kg<>round(p_kg,3) or length(ref) not between 5 and 500 then
    raise exception 'Record a weighed withdrawal and the destination document' using errcode='22023';
  end if;
  perform 1 from public.foundry_aluminium_scrap where (company_id,id)=(c,p_lot) for update;
  if not found then raise exception 'Scrap lot is unavailable' using errcode='P0002'; end if;
  select * into previous from public.scrap_lot_outflows where (company_id,id)=(c,p_request);
  if found then
    if (previous.lot_id,previous.disposition,previous.weight_kg,previous.destination_reference,previous.recorded_by)
      is not distinct from (p_lot,p_disposition,p_kg,ref,auth.uid()) then return p_request; end if;
    raise exception 'The withdrawal request was already used for different evidence' using errcode='23505';
  end if;
  insert into public.scrap_lot_outflows(id,company_id,lot_id,disposition,weight_kg,destination_reference,recorded_by)
    values(p_request,c,p_lot,p_disposition,p_kg,ref,auth.uid());
  return p_request;
end;
$$;

create function public.get_scrap_lot_ledger(p_lot uuid,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','production_manager','production','quality','accounts','viewer']);
  lot public.foundry_aluminium_scrap; a public.stock_ledger_accounts;
begin
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid scrap ledger page' using errcode='22023'; end if;
  select * into lot from public.foundry_aluminium_scrap where (company_id,id)=(c,p_lot);
  if not found then raise exception 'Scrap lot is unavailable' using errcode='P0002'; end if;
  select * into a from public.stock_ledger_accounts where (company_id,foundry_scrap_id)=(c,p_lot);
  return jsonb_build_object('opening_kg',a.observed_opening_quantity,'opening_basis',a.opening_snapshot->>'basis',
    'projected_kg',coalesce(lot.available_weight_kg,lot.weight_kg,0),'ledger_kg',(private.fs_stock_custody_balance(a)).kg,
    'total',(select count(*) from public.stock_movements m where (m.company_id,m.account_id)=(c,a.id)),
    'rows',(select coalesce(jsonb_agg(to_jsonb(x) order by x.recorded_at desc,x.id desc),'[]') from (
      select m.id,m.quantity,m.source_type,m.source_id,m.movement_type,m.recorded_at,e.actor_name,o.destination_reference
      from public.stock_movements m join public.stock_custody_events e on (e.company_id,e.account_id,e.id)=(m.company_id,m.account_id,m.source_custody_event_id)
      left join public.scrap_lot_outflows o on m.source_type='scrap_lot_outflow' and (o.company_id,o.id)=(m.company_id,m.source_id)
      where (m.company_id,m.account_id)=(c,a.id) order by m.recorded_at desc,m.id desc limit 10 offset (p_page-1)*10
    ) x));
end;
$$;

revoke all on function private.fs_capture_scrap_lot(),private.fs_post_cutting_scrap(),private.fs_post_scrap_outflow(),
  public.record_scrap_lot_outflow(uuid,uuid,text,numeric,text),public.get_scrap_lot_ledger(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.record_scrap_lot_outflow(uuid,uuid,text,numeric,text),public.get_scrap_lot_ledger(uuid,integer) to authenticated;

commit;
