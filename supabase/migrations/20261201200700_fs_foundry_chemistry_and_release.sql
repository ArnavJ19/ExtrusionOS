begin;
set local lock_timeout = '5s';

create table public.metal_balance_tolerances (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  stage text not null check(stage in ('melting','extrusion','finishing','dispatch','plant')),
  fixed_kg numeric(14,3) not null check(fixed_kg between 0 and 100000),
  percent numeric(8,4) not null check(percent between 0 and 100),
  approval_reference text not null check(length(btrim(approval_reference)) between 3 and 160),
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default clock_timestamp()
);
create index metal_balance_tolerances_stage on public.metal_balance_tolerances(company_id,stage,approved_at desc,id);
alter table public.metal_balance_tolerances enable row level security;
revoke all on public.metal_balance_tolerances from public,anon,authenticated;
grant select on public.metal_balance_tolerances to authenticated;
create policy metal_balance_tolerances_read on public.metal_balance_tolerances for select to authenticated using(private.foundry_readable(company_id));
create trigger metal_balance_tolerances_history before update or delete on public.metal_balance_tolerances
  for each row execute function private.foundry_keep_history();

create function public.approve_metal_balance_tolerance(p_stage text,p_kg numeric,p_percent numeric,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager']);
  tolerance_id uuid;
begin
  insert into public.metal_balance_tolerances(company_id,stage,fixed_kg,percent,approval_reference,approved_by)
  values(company,p_stage,p_kg,p_percent,btrim(p_reference),auth.uid()) returning id into tolerance_id;
  return tolerance_id;
end;
$$;
revoke all on function public.approve_metal_balance_tolerance(text,numeric,numeric,text) from public,anon;
grant execute on function public.approve_metal_balance_tolerance(text,numeric,numeric,text) to authenticated;

create function private.metal_balance_limit(p_company uuid,p_stage text,p_basis numeric) returns numeric
language sql stable set search_path = pg_catalog as $$
  select greatest(fixed_kg,round(p_basis * percent / 100,3))
  from public.metal_balance_tolerances where (company_id,stage)=(p_company,p_stage)
  order by approved_at desc,id desc limit 1
$$;
revoke all on function private.metal_balance_limit(uuid,text,numeric) from public,anon,authenticated;

-- The earlier FS-112 migration already owns this table and is present on hosted.
-- Expose the newer display name without changing or copying approved evidence.
alter table public.alloy_specifications
  add column standard_reference text generated always as (source_reference) stored;

create or replace function private.fs_guard_alloy_specification() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  if tg_op='DELETE' then raise exception 'Specification history cannot be deleted' using errcode='23514'; end if;
  if old.status<>'draft' and (to_jsonb(new)-array['status','standard_reference']) is distinct from
    (to_jsonb(old)-array['status','standard_reference']) then
    raise exception 'Approved specification evidence is immutable; draft a new revision' using errcode='23514'; end if;
  if old.status<>'draft' and not (old.status='approved' and new.status='superseded') then
    raise exception 'Approved specification status is immutable' using errcode='23514'; end if;
  return new;
end $$;

create or replace function private.fs_valid_alloy_limits(p jsonb) returns boolean
language plpgsql immutable set search_path=pg_catalog as $$
declare e record; lo numeric; hi numeric; band numeric; minimum_total numeric:=0;
begin
  if p is null or jsonb_typeof(p)<>'object' or p='{}' then return false; end if;
  if (select count(*) from jsonb_object_keys(p)) > 64 then return false; end if;
  for e in select * from jsonb_each(p) loop
    if e.key !~ '^([A-Z][a-z]?|OthersTotal)$' or jsonb_typeof(e.value)<>'object'
      or jsonb_typeof(e.value->'min') is distinct from 'number' or jsonb_typeof(e.value->'max') is distinct from 'number'
      or (e.value ? 'review_band' and jsonb_typeof(e.value->'review_band') is distinct from 'number')
      or (e.value - array['min','max','review_band']) <> '{}'::jsonb then return false; end if;
    lo:=(e.value->>'min')::numeric; hi:=(e.value->>'max')::numeric;
    band:=coalesce((e.value->>'review_band')::numeric,0);
    if lo<0 or hi>100 or lo>hi or band<0 or band>(hi-lo)/2 then return false; end if;
    minimum_total:=minimum_total+lo;
  end loop;
  return minimum_total<=100;
end $$;

create function public.draft_foundry_alloy_spec(p_alloy text,p_standard text,p_limits jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','quality']);
  alloy_name text := private.normalize_alloy(p_alloy);
  component record;
  lower_limit numeric;
  upper_limit numeric;
  review_band numeric;
  minimum_total numeric := 0;
  n integer := 0;
  spec_id uuid;
begin
  if alloy_name is null or jsonb_typeof(p_limits) is distinct from 'object' then
    raise exception 'Enter an alloy and measured-element limits from the applicable standard' using errcode = '23514';
  end if;
  for component in select * from jsonb_each(p_limits) loop
    if component.key !~ '^[A-Z][a-z]?$' or jsonb_typeof(component.value) is distinct from 'object'
      or jsonb_typeof(component.value->'min') is distinct from 'number'
      or jsonb_typeof(component.value->'max') is distinct from 'number'
      or (component.value ? 'review_band' and jsonb_typeof(component.value->'review_band') is distinct from 'number')
      or component.value-array['min','max','review_band'] <> '{}'::jsonb then
      raise exception 'Use numeric min, max and optional review band for each element' using errcode = '23514';
    end if;
    lower_limit := (component.value->>'min')::numeric;
    upper_limit := (component.value->>'max')::numeric;
    review_band := coalesce((component.value->>'review_band')::numeric,0);
    if lower_limit<0 or upper_limit>100 or upper_limit<lower_limit or review_band not between 0 and (upper_limit-lower_limit)/2 then
      raise exception 'Invalid bounds or review band for %',component.key using errcode = '23514';
    end if;
    minimum_total := minimum_total+lower_limit;
    n := n+1;
  end loop;
  if n not between 1 and 64 or minimum_total>100 then
    raise exception 'The approved limits must permit a physically possible assay' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text||':alloy:'||alloy_name,0));
  insert into public.alloy_specifications(company_id,alloy,revision,source_reference,limits,created_by)
  values(company,alloy_name,coalesce((select max(revision) from public.alloy_specifications where (company_id,alloy)=(company,alloy_name)),0)+1,
    btrim(p_standard),p_limits,auth.uid()) returning id into spec_id;
  return spec_id;
end;
$$;
revoke all on function public.draft_foundry_alloy_spec(text,text,jsonb) from public,anon;
grant execute on function public.draft_foundry_alloy_spec(text,text,jsonb) to authenticated;

create function public.approve_foundry_alloy_spec(p_spec uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','quality']);
  spec public.alloy_specifications;
begin
  select * into spec from public.alloy_specifications where (company_id,id)=(company,p_spec);
  if not found then raise exception 'Specification is unavailable for this company' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text||':alloy:'||spec.alloy,0));
  select * into spec from public.alloy_specifications where (company_id,id)=(company,p_spec) for update;
  if spec.created_by=auth.uid() then raise exception 'Another quality approver must sign this revision' using errcode = '42501'; end if;
  if spec.status='approved' then return spec.id; end if;
  if spec.status<>'draft' or exists(select 1 from public.alloy_specifications
    where (company_id,alloy)=(company,spec.alloy) and revision>spec.revision and status<>'draft') then
    raise exception 'A newer approved revision already exists' using errcode = '23514';
  end if;
  update public.alloy_specifications set status='superseded' where (company_id,alloy,status)=(company,spec.alloy,'approved');
  update public.alloy_specifications set status='approved',approved_by=auth.uid(),approved_at=clock_timestamp()
  where (company_id,id)=(company,p_spec);
  return spec.id;
end;
$$;
revoke all on function public.approve_foundry_alloy_spec(uuid) from public,anon;
grant execute on function public.approve_foundry_alloy_spec(uuid) to authenticated;

alter table public.foundry_chemistry_tests
  drop constraint foundry_chemistry_tests_result_check,
  add constraint foundry_chemistry_tests_result_check check(result in ('pass','borderline','fail')),
  add column element_results jsonb,
  add column capture_source text not null default 'legacy' check(capture_source in ('legacy','manual','spectrometer_file','device')),
  add column concession_reason text,
  add constraint foundry_chemistry_specification_fk foreign key(company_id,specification_id)
    references public.alloy_specifications(company_id,id);
create index foundry_chemistry_specification on public.foundry_chemistry_tests(company_id,specification_id);
drop policy "foundry chemistry tests tenant read" on public.foundry_chemistry_tests;
create policy foundry_chemistry_evidence_read on public.foundry_chemistry_tests for select to authenticated using(private.foundry_readable(company_id));

create function private.foundry_chemistry_evaluation(p_limits jsonb,p_composition jsonb) returns jsonb
language plpgsql immutable set search_path = pg_catalog as $$
declare
  entries jsonb;
  overall text;
begin
  if not private.valid_foundry_assay(p_composition) then
    raise exception 'Measured percentages must sum to more than zero and at most 100' using errcode = '23514';
  end if;
  if exists(select 1 from jsonb_object_keys(p_limits) k where not (p_composition ? k)) then
    raise exception 'Provide every element required by the approved alloy revision' using errcode = '23514';
  end if;
  if exists(select 1 from jsonb_object_keys(p_composition) k where not (p_limits ? k)) then
    raise exception 'One or more reported elements lack an approved limit' using errcode = '23514';
  end if;
  with measured as (
    select key,(p_composition->>key)::numeric reading,(value->>'min')::numeric lo,
      (value->>'max')::numeric hi,coalesce((value->>'review_band')::numeric,0) band from jsonb_each(p_limits)
  ), checked as (
    select *,case when reading<lo or reading>hi then 'fail'
      when band>0 and least(reading-lo,hi-reading)<=band then 'borderline' else 'pass' end result
    from measured
  )
  select jsonb_object_agg(key,jsonb_build_object('percent',reading,'min',lo,'max',hi,'result',result)),
    case when bool_or(result='fail') then 'fail' when bool_or(result='borderline') then 'borderline' else 'pass' end
  into entries,overall from checked;
  return jsonb_build_object('elements',entries,'result',overall);
end;
$$;
revoke all on function private.foundry_chemistry_evaluation(jsonb,jsonb) from public,anon,authenticated;

-- Both the older chemistry command and the newer release path must honour review bands.
create or replace function private.fs_chemistry_result(p_limits jsonb,p_composition jsonb) returns text
language sql immutable set search_path=pg_catalog as $$
  select private.foundry_chemistry_evaluation(p_limits,p_composition)->>'result'
$$;

create function private.write_foundry_chemistry(p_batch uuid,p_spec uuid,p_stage text,p_composition jsonb,
  p_reference text,p_notes text,p_source text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','quality','factory_manager','production_manager']);
  heat public.foundry_batches;
  spec public.alloy_specifications;
  evaluated jsonb;
  assay_id uuid;
begin
  if p_stage is null or p_stage not in ('melt','cast','retest') or length(coalesce(p_notes,''))>1000
      or length(coalesce(p_reference,''))>160 or (p_source<>'manual' and coalesce(length(btrim(p_reference)),0)<2) then
    raise exception 'Check the sample stage and capture reference' using errcode = '23514';
  end if;
  select * into heat from public.foundry_batches where (company_id,id)=(company,p_batch) for update;
  if not found then raise exception 'Heat is unavailable for this company' using errcode = '42501'; end if;
  if heat.status in ('planned','cancelled','issued')
     or (heat.status='melting' and p_stage<>'melt') then
    raise exception 'Record the sample at its actual heat stage' using errcode = '23514';
  end if;
  select * into spec from public.alloy_specifications
    where (company_id,alloy,status)=(company,private.normalize_alloy(heat.alloy),'approved') for share;
  if not found then raise exception 'Quality must approve an applicable alloy specification first' using errcode = '23514'; end if;
  if p_spec is not null and p_spec<>spec.id then raise exception 'The approved alloy revision changed. Reload the sample form.' using errcode = '23514'; end if;
  evaluated := private.foundry_chemistry_evaluation(spec.limits,p_composition);
  insert into public.foundry_chemistry_tests(company_id,foundry_batch_id,sample_stage,composition,result,spectrometer_reference,
    notes,tested_by,tested_at,specification_id,element_results,capture_source)
  values(company,heat.id,p_stage,p_composition,evaluated->>'result',nullif(btrim(p_reference),''),nullif(btrim(p_notes),''),
    auth.uid(),clock_timestamp(),spec.id,evaluated->'elements',p_source) returning id into assay_id;
  return assay_id;
end;
$$;
revoke all on function private.write_foundry_chemistry(uuid,uuid,text,jsonb,text,text,text) from public,anon,authenticated;

create or replace function private.record_foundry_chemistry_test(p_batch_id uuid,p_sample_stage text,p_composition jsonb,
  p_result text,p_spectrometer_reference text,p_notes text) returns uuid
language sql security definer set search_path = pg_catalog as $$
  select private.write_foundry_chemistry(p_batch_id,null,coalesce(p_sample_stage,'cast'),p_composition,p_spectrometer_reference,p_notes,'manual')
$$;

create function public.record_foundry_sample(p_heat uuid,p_spec uuid,p_stage text,p_composition jsonb,p_reference text,p_notes text,p_file boolean default false)
returns uuid language sql security definer set search_path = pg_catalog as $$
  select private.write_foundry_chemistry(p_heat,p_spec,p_stage,p_composition,p_reference,p_notes,
    case when p_file then 'spectrometer_file' else 'manual' end)
$$;
revoke all on function public.record_foundry_sample(uuid,uuid,text,jsonb,text,text,boolean) from public,anon;
grant execute on function public.record_foundry_sample(uuid,uuid,text,jsonb,text,text,boolean) to authenticated;

create function private.review_foundry_sample(p_test uuid,p_concession text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','quality']);
  heat public.foundry_batches;
  sample public.foundry_chemistry_tests;
  spec public.alloy_specifications;
begin
  select b.* into heat from public.foundry_batches b join public.foundry_chemistry_tests t on (t.company_id,t.foundry_batch_id)=(b.company_id,b.id)
    where (t.company_id,t.id)=(company,p_test) for update of b;
  if not found then raise exception 'Chemistry sample is unavailable for this company' using errcode = '42501'; end if;
  select * into sample from public.foundry_chemistry_tests
    where (company_id,foundry_batch_id)=(company,heat.id) order by tested_at desc,id desc limit 1 for update;
  if sample.id<>p_test or sample.sample_stage='melt' then
    raise exception 'Quality can release only the latest cast or retest sample' using errcode = '23514';
  end if;
  if sample.tested_by=auth.uid() then raise exception 'A different quality user must review this sample' using errcode = '42501'; end if;
  select * into spec from public.alloy_specifications
    where (company_id,alloy,status)=(company,private.normalize_alloy(heat.alloy),'approved') for share;
  if not found or sample.specification_id is distinct from spec.id then
    raise exception 'Retest against the current approved alloy revision' using errcode = '23514';
  end if;
  if sample.approved_at is not null then return sample.id; end if;
  if sample.result='fail' then raise exception 'Failed chemistry holds the heat. Record a passing retest.' using errcode = '23514'; end if;
  if sample.result='borderline' and coalesce(length(btrim(p_concession)),0) not between 12 and 1000 then
    raise exception 'A borderline sample requires the approver''s concession reason' using errcode = '23514';
  end if;
  update public.foundry_chemistry_tests set approved_by=auth.uid(),approved_at=clock_timestamp(),
    concession_reason=case when sample.result='borderline' then btrim(p_concession) end
  where (company_id,id)=(company,p_test);
  return sample.id;
end;
$$;
revoke all on function private.review_foundry_sample(uuid,text) from public,anon,authenticated;

create or replace function private.approve_foundry_chemistry_test(p_test_id uuid) returns uuid
language sql security definer set search_path = pg_catalog as $$ select private.review_foundry_sample(p_test_id,null) $$;

create function public.review_foundry_sample(p_test uuid,p_concession text default null) returns uuid
language sql security definer set search_path = pg_catalog as $$ select private.review_foundry_sample(p_test,p_concession) $$;
revoke all on function public.review_foundry_sample(uuid,text) from public,anon;
grant execute on function public.review_foundry_sample(uuid,text) to authenticated;

create function private.foundry_chemistry_releasable(p_company uuid,p_heat uuid) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce((select t.sample_stage in ('cast','retest') and t.approved_at is not null
      and t.approved_by<>t.tested_by and s.status='approved' and s.alloy=private.normalize_alloy(b.alloy)
      and (t.result='pass' or (t.result='borderline' and length(t.concession_reason)>=12))
    from public.foundry_chemistry_tests t join public.foundry_batches b on (t.company_id,t.foundry_batch_id)=(b.company_id,b.id)
    left join public.alloy_specifications s on (t.company_id,t.specification_id)=(s.company_id,s.id)
    where (t.company_id,t.foundry_batch_id)=(p_company,p_heat) order by t.tested_at desc,t.id desc limit 1),false)
$$;
revoke all on function private.foundry_chemistry_releasable(uuid,uuid) from public,anon,authenticated;

alter table public.foundry_cast_results
  add column measured_reject_kg numeric(14,3) check(measured_reject_kg>=0),
  add column dross_lot_id uuid,
  add column unexplained_kg numeric(14,3),
  add column tolerance_kg numeric(14,3),
  add column weighing_reference text,
  add constraint foundry_cast_dross_lot_fk foreign key(company_id,dross_lot_id) references public.foundry_aluminium_scrap(company_id,id);
create index foundry_cast_results_company_time on public.foundry_cast_results(company_id,recorded_at,id);
create index foundry_cast_dross_lot_idx on public.foundry_cast_results(company_id,dross_lot_id) where dross_lot_id is not null;
drop policy "foundry cast results tenant read" on public.foundry_cast_results;
create policy foundry_cast_evidence_read on public.foundry_cast_results for select to authenticated using(private.foundry_readable(company_id));

create function private.write_measured_foundry_cast(p_heat uuid,p_good integer,p_good_kg numeric,p_reject_kg numeric,
  p_dross numeric,p_loss numeric,p_reason text,p_reference text,p_legacy boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production']);
  heat public.foundry_batches;
  n_reject integer;
  theory numeric;
  charged numeric;
  remaining numeric;
  allowed numeric;
  reject_lot uuid;
  dross_lot uuid;
  cast_id uuid;
begin
  select * into heat from public.foundry_batches where (company_id,id)=(company,p_heat) for update;
  if not found then raise exception 'Heat is unavailable for this company' using errcode = '42501'; end if;
  if heat.status not in ('cast','homogenizing') then raise exception 'Record the result after casting and before release' using errcode = '23514'; end if;
  if exists(select 1 from public.foundry_cast_results where (company_id,foundry_batch_id)=(company,p_heat)) then
    raise exception 'This heat already has a cast result' using errcode = '23514';
  end if;
  if p_good is null or p_good not between 0 and heat.billet_count or p_good_kg is null
      or p_good_kg not between 0 and 100000000 or p_dross is null or p_dross not between 0 and 100000000
      or (p_good=0)<>(p_good_kg=0) or p_good_kg<>round(p_good_kg,3) or p_dross<>round(p_dross,3) then
    raise exception 'Check the cast counts and measured weights' using errcode = '23514';
  end if;
  n_reject := heat.billet_count-p_good;
  theory := round(coalesce(heat.billet_weight_density_kg,0)*p_good,3);
  if p_good>0 and abs(p_good_kg-theory)>greatest(theory*0.15,1) then
    raise exception 'Measured good billets differ by more than 15%% from the planned geometry. Reweigh before posting.' using errcode = '23514';
  end if;
  if exists(select 1 from public.foundry_billets b where
    (b.company_id,b.foundry_batch_id,b.source_type)=(company,p_heat,'in_house') and b.billet_number>p_good and
    (b.status not in ('planned','cast') or b.order_id is not null or b.production_job_id is not null)) then
    raise exception 'Billets above the good count are committed. Resolve them before posting rejects.' using errcode = '23514';
  end if;
  if heat.charge_basis='weighed' then
    if p_legacy then raise exception 'Use the weighed cast result with a reject weight and documented melt loss' using errcode = '23514'; end if;
    select charged_kg into charged from public.foundry_charge_sheets where (company_id,heat_id)=(company,p_heat);
  else
    charged := coalesce(heat.scrap_aluminium_kg,0)+coalesce(heat.external_aluminium_kg,0);
  end if;
  if charged is null or charged<=0 then raise exception 'A recorded furnace charge is required' using errcode = '23514'; end if;
  if p_legacy then
    p_reject_kg := round(coalesce(heat.billet_weight_density_kg,0)*n_reject,3);
    p_loss := greatest(0,charged-p_good_kg-p_reject_kg-p_dross);
  end if;
  if p_reject_kg is null or p_reject_kg not between 0 and 100000000 or (n_reject=0)<>(p_reject_kg=0)
     or p_loss is null or p_loss not between 0 and 100000000 or p_reject_kg<>round(p_reject_kg,3) or p_loss<>round(p_loss,3)
     or (n_reject>0 and coalesce(length(btrim(p_reason)),0)<5)
     or (not p_legacy and coalesce(length(btrim(p_reference)),0) not between 3 and 160) then
    raise exception 'Enter measured rejects, dross, melt loss and weighing evidence' using errcode = '23514';
  end if;
  allowed := private.metal_balance_limit(company,'melting',charged);
  if heat.charge_basis='weighed' and allowed is null then raise exception 'Approve a melting tolerance before recording the cast' using errcode = '23514'; end if;
  remaining := round(charged-p_good_kg-p_reject_kg-p_dross-p_loss,3);
  if remaining < -coalesce(allowed,0) then
    raise exception 'Cast output, dross and documented loss exceed the charge by % kg',-remaining using errcode = '23514';
  end if;
  update public.foundry_billets set status='scrap',rejected_reason=btrim(p_reason),updated_at=now()
    where (company_id,foundry_batch_id,source_type)=(company,p_heat,'in_house') and billet_number>p_good and status in ('planned','cast');
  if p_good>0 then
    -- Split integer grams so the billet register adds back to the actual weighed lot.
    update public.foundry_billets set measured_weight_kg=(trunc(p_good_kg*1000/p_good)
      + case when billet_number<=mod(p_good_kg*1000,p_good) then 1 else 0 end)/1000,updated_at=now()
    where (company_id,foundry_batch_id,source_type)=(company,p_heat,'in_house') and billet_number<=p_good and status<>'cancelled';
  end if;
  if p_reject_kg>0 then
    insert into public.foundry_aluminium_scrap(company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,
      scrap_quality,status,received_date,origin_reference,created_by,alloy,scrap_category)
    values(company,private.next_business_number_locked('public.foundry_aluminium_scrap'::regclass,'scrap_number',company,'SCR',private.ist_today()),
      'in_house',p_reject_kg,p_reject_kg,'clean','available',private.ist_today(),concat('Casting rejects from ',heat.batch_number),
      auth.uid(),heat.alloy,'casting_reject') returning id into reject_lot;
  end if;
  if p_dross>0 then
    insert into public.foundry_aluminium_scrap(company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,
      scrap_quality,status,received_date,origin_reference,created_by,alloy,scrap_category)
    values(company,private.next_business_number_locked('public.foundry_aluminium_scrap'::regclass,'scrap_number',company,'SCR',private.ist_today()),
      'in_house',p_dross,p_dross,'segregation_required','available',private.ist_today(),concat('Dross from ',heat.batch_number),
      auth.uid(),heat.alloy,'dross') returning id into dross_lot;
  end if;
  insert into public.foundry_cast_results(company_id,foundry_batch_id,planned_billet_count,good_billet_count,rejected_billet_count,
    measured_good_weight_kg,theoretical_good_weight_kg,measured_reject_kg,dross_kg,charged_kg,melt_loss_kg,reject_reason,
    reject_scrap_lot_id,dross_lot_id,recorded_by,recorded_at,unexplained_kg,tolerance_kg,weighing_reference)
  values(company,p_heat,heat.billet_count,p_good,n_reject,p_good_kg,theory,case when not p_legacy then p_reject_kg end,
    p_dross,charged,p_loss,nullif(btrim(p_reason),''),reject_lot,dross_lot,auth.uid(),clock_timestamp(),remaining,allowed,nullif(btrim(p_reference),''))
  returning id into cast_id;
  return cast_id;
end;
$$;
revoke all on function private.write_measured_foundry_cast(uuid,integer,numeric,numeric,numeric,numeric,text,text,boolean) from public,anon,authenticated;

create or replace function private.record_foundry_cast_result(p_batch_id uuid,p_good_count integer,p_measured_good_kg numeric,
  p_dross_kg numeric,p_reject_reason text) returns uuid language sql security definer set search_path = pg_catalog as $$
  select private.write_measured_foundry_cast(p_batch_id,p_good_count,p_measured_good_kg,null,coalesce(p_dross_kg,0),null,p_reject_reason,null,true)
$$;

create function public.record_measured_foundry_cast(p_heat uuid,p_good integer,p_good_kg numeric,p_reject_kg numeric,
  p_dross numeric,p_loss numeric,p_reason text,p_reference text) returns uuid
language sql security definer set search_path = pg_catalog as $$
  select private.write_measured_foundry_cast(p_heat,p_good,p_good_kg,p_reject_kg,p_dross,p_loss,p_reason,p_reference,false)
$$;
revoke all on function public.record_measured_foundry_cast(uuid,integer,numeric,numeric,numeric,numeric,text,text) from public,anon;
grant execute on function public.record_measured_foundry_cast(uuid,integer,numeric,numeric,numeric,numeric,text,text) to authenticated;

create table public.foundry_treatment_log (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  heat_id uuid not null,
  treatment text not null check(treatment in ('degassing','fluxing','grain_refiner','holding','casting')),
  value numeric(14,3) not null check(value between 0.001 and 1000000),
  unit text generated always as (case treatment when 'degassing' then 'minutes' when 'holding' then 'C'
    when 'casting' then 'mm/min' else 'kg' end) stored,
  reference text not null check(length(btrim(reference)) between 3 and 160),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,heat_id) references public.foundry_batches(company_id,id)
);
create index foundry_treatment_log_heat on public.foundry_treatment_log(company_id,heat_id,recorded_at desc);
alter table public.foundry_treatment_log enable row level security;
revoke all on public.foundry_treatment_log from public,anon,authenticated;
grant select on public.foundry_treatment_log to authenticated;
create policy foundry_treatment_log_read on public.foundry_treatment_log for select to authenticated using(private.foundry_readable(company_id));
create trigger foundry_treatment_log_history before update or delete on public.foundry_treatment_log
  for each row execute function private.foundry_keep_history();

create function public.log_foundry_treatment(p_heat uuid,p_step text,p_value numeric,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production']);
  entry uuid;
begin
  perform 1 from public.foundry_batches where (company_id,id)=(company,p_heat) and status in ('melting','cast','homogenizing') for update;
  if not found then raise exception 'Treatment requires an active same-company heat' using errcode = '23514'; end if;
  insert into public.foundry_treatment_log(company_id,heat_id,treatment,value,reference,recorded_by)
    values(company,p_heat,p_step,p_value,btrim(p_reference),auth.uid()) returning id into entry;
  return entry;
end;
$$;
revoke all on function public.log_foundry_treatment(uuid,text,numeric,text) from public,anon;
grant execute on function public.log_foundry_treatment(uuid,text,numeric,text) to authenticated;

create table public.foundry_homogenising_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  heat_id uuid not null,
  recipe_id uuid not null,
  machine_id uuid not null,
  loaded_kg numeric(14,3) not null check(loaded_kg>0),
  loaded_by uuid not null references auth.users(id),
  started_at timestamptz not null,
  ended_at timestamptz,
  evidence_reference text not null check(length(btrim(evidence_reference)) between 3 and 160),
  status text not null default 'running' check(status in ('running','ended','released','rejected')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  review_note text,
  unique(company_id,id),
  foreign key(company_id,heat_id) references public.foundry_batches(company_id,id),
  foreign key(company_id,recipe_id) references public.treatment_recipes(company_id,id),
  foreign key(company_id,machine_id) references public.machines(company_id,id)
);
grant select on public.treatment_recipes to authenticated;
create policy foundry_homogenising_recipe_read on public.treatment_recipes for select to authenticated
  using(process='homogenising' and private.foundry_readable(company_id));
create unique index foundry_homogenising_one_working_heat on public.foundry_homogenising_runs(company_id,heat_id) where status<>'rejected';
create unique index foundry_homogenising_one_oven_load on public.foundry_homogenising_runs(company_id,machine_id) where status='running';
create index foundry_homogenising_heat on public.foundry_homogenising_runs(company_id,heat_id,started_at desc);
create index foundry_homogenising_recipe on public.foundry_homogenising_runs(company_id,recipe_id);
alter table public.foundry_homogenising_runs enable row level security;
revoke all on public.foundry_homogenising_runs from public,anon,authenticated;
grant select on public.foundry_homogenising_runs to authenticated;
create policy foundry_homogenising_runs_read on public.foundry_homogenising_runs for select to authenticated using(private.foundry_readable(company_id));

create table public.foundry_homogenising_observations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  run_id uuid not null,
  observed_at timestamptz not null,
  temperature_c numeric(6,2) not null check(temperature_c between 0 and 1000),
  reference text not null check(length(btrim(reference)) between 2 and 160),
  recorded_by uuid not null references auth.users(id),
  source text not null default 'manual' check(source in ('manual','device')),
  unique(company_id,run_id,observed_at),
  foreign key(company_id,run_id) references public.foundry_homogenising_runs(company_id,id)
);
alter table public.foundry_homogenising_observations enable row level security;
revoke all on public.foundry_homogenising_observations from public,anon,authenticated;
grant select on public.foundry_homogenising_observations to authenticated;
create policy foundry_homogenising_observations_read on public.foundry_homogenising_observations for select to authenticated
  using(private.foundry_readable(company_id));
create trigger foundry_homogenising_observations_history before update or delete on public.foundry_homogenising_observations
  for each row execute function private.foundry_keep_history();

create function public.load_foundry_homogenising(p_heat uuid,p_recipe uuid,p_machine uuid,p_time timestamptz,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production']);
  heat public.foundry_batches;
  cast_weight numeric;
  run_id uuid;
begin
  select * into heat from public.foundry_batches where (company_id,id)=(company,p_heat) for update;
  select measured_good_weight_kg into cast_weight from public.foundry_cast_results where (company_id,foundry_batch_id)=(company,p_heat);
  if heat.id is null or heat.status not in ('cast','homogenizing') or coalesce(cast_weight,0)<=0
     or p_time is null or not isfinite(p_time) or p_time>clock_timestamp()
     or not exists(select 1 from public.treatment_recipes r where (company_id,id,status,process)=(company,p_recipe,'approved','homogenising')
       and exists(select 1 from unnest(r.alloys) a where private.normalize_alloy(a)=private.normalize_alloy(heat.alloy)))
     or not exists(select 1 from public.machines where (company_id,id)=(company,p_machine) and is_active and machine_type='aging_oven') then
    raise exception 'Load measured cast billets using an active oven, approved alloy recipe and actual start time' using errcode = '23514';
  end if;
  insert into public.foundry_homogenising_runs(company_id,heat_id,recipe_id,machine_id,loaded_kg,loaded_by,started_at,evidence_reference)
    values(company,p_heat,p_recipe,p_machine,cast_weight,auth.uid(),p_time,btrim(p_reference)) returning id into run_id;
  update public.foundry_batches set status='homogenizing' where (company_id,id)=(company,p_heat);
  return run_id;
end;
$$;
revoke all on function public.load_foundry_homogenising(uuid,uuid,uuid,timestamptz,text) from public,anon;
grant execute on function public.load_foundry_homogenising(uuid,uuid,uuid,timestamptz,text) to authenticated;

create function public.observe_foundry_homogenising(p_run uuid,p_time timestamptz,p_temp numeric,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production']);
  observation uuid;
begin
  perform 1 from public.foundry_homogenising_runs where (company_id,id,status)=(company,p_run,'running')
    and p_time between started_at and clock_timestamp() for update;
  if not found then raise exception 'Observation time must be inside the active oven run' using errcode = '23514'; end if;
  insert into public.foundry_homogenising_observations(company_id,run_id,observed_at,temperature_c,reference,recorded_by)
    values(company,p_run,p_time,p_temp,btrim(p_reference),auth.uid()) returning id into observation;
  return observation;
end;
$$;
revoke all on function public.observe_foundry_homogenising(uuid,timestamptz,numeric,text) from public,anon;
grant execute on function public.observe_foundry_homogenising(uuid,timestamptz,numeric,text) to authenticated;

create function public.close_foundry_homogenising(p_run uuid,p_action text,p_time timestamptz,p_note text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid;
  run public.foundry_homogenising_runs;
  recipe public.treatment_recipes;
  minutes numeric;
  qualified boolean;
begin
  company := private.foundry_actor(case when p_action='end' then array['owner','admin','factory_manager','production_manager','production']
    else array['owner','admin','quality'] end);
  select * into run from public.foundry_homogenising_runs where (company_id,id)=(company,p_run) for update;
  if not found then raise exception 'Oven run is unavailable for this company' using errcode = '42501'; end if;
  if p_action='end' then
    if run.status<>'running' or p_time is null or p_time<=run.started_at or p_time>clock_timestamp()
       or exists(select 1 from public.foundry_homogenising_observations where (company_id,run_id)=(company,p_run) and observed_at>p_time) then
      raise exception 'Enter the actual unload time after the last reading' using errcode = '23514';
    end if;
    update public.foundry_homogenising_runs set status='ended',ended_at=p_time where (company_id,id)=(company,p_run);
    return p_run;
  end if;
  if coalesce(p_action,'') not in ('release','reject') or run.status<>'ended' or run.loaded_by=auth.uid()
      or coalesce(length(btrim(p_note)),0) not between 5 and 500 then
    raise exception 'A separate quality user must review the ended run and give a reason' using errcode = '23514';
  end if;
  if p_action='release' then
    select * into recipe from public.treatment_recipes where (company_id,id)=(company,run.recipe_id);
    minutes := extract(epoch from (run.ended_at-run.started_at))/60;
    select count(*)>=recipe.min_readings and bool_and(temperature_c between recipe.temp_min_c and recipe.temp_max_c)
      and extract(epoch from max(observed_at)-min(observed_at))/60>=recipe.soak_min_minutes
    into qualified from public.foundry_homogenising_observations where (company_id,run_id)=(company,p_run);
    if minutes not between recipe.soak_min_minutes and recipe.soak_max_minutes or not coalesce(qualified,false) then
      raise exception 'The recorded soak or temperature profile does not satisfy the approved recipe' using errcode = '23514';
    end if;
  end if;
  update public.foundry_homogenising_runs set status=case when p_action='release' then 'released' else 'rejected' end,
    reviewed_by=auth.uid(),reviewed_at=clock_timestamp(),review_note=btrim(p_note) where (company_id,id)=(company,p_run);
  return p_run;
end;
$$;
revoke all on function public.close_foundry_homogenising(uuid,text,timestamptz,text) from public,anon;
grant execute on function public.close_foundry_homogenising(uuid,text,timestamptz,text) to authenticated;

create or replace function private.guard_foundry_batch_release() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  result public.foundry_cast_results;
begin
  if new.status in ('ready','issued') and old.status not in ('ready','issued') then
    select * into result from public.foundry_cast_results where (company_id,foundry_batch_id)=(new.company_id,new.id);
    if not found or result.good_billet_count=0 then raise exception 'Record a cast with good billets before release' using errcode = '23514'; end if;
    if not private.foundry_chemistry_releasable(new.company_id,new.id) then
      raise exception 'The latest cast assay requires independent approval against the current alloy revision' using errcode = '23514';
    end if;
    if new.charge_basis='weighed' and (
      result.tolerance_kg is null or abs(result.unexplained_kg)>result.tolerance_kg or not exists(
        select 1 from public.foundry_homogenising_runs where (company_id,heat_id,status)=(new.company_id,new.id,'released')
      )) then raise exception 'Release requires a balanced cast and a released homogenising run' using errcode = '23514'; end if;
  end if;
  return new;
end;
$$;

create function private.guard_weighed_billet_release() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.source_type='in_house' and new.foundry_batch_id is not null and new.status in ('allocated','issued','consumed')
      and (tg_op='INSERT' or (new.status,new.production_job_id,new.order_id) is distinct from (old.status,old.production_job_id,old.order_id))
      and exists(select 1 from public.foundry_batches b where (b.company_id,b.id)=(new.company_id,new.foundry_batch_id)
        and b.charge_basis='weighed' and (b.status not in ('ready','issued') or not private.foundry_chemistry_releasable(b.company_id,b.id))) then
    raise exception 'In-house billet is held by the current heat release and chemistry evidence' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_weighed_billet_release() from public,anon,authenticated;
create trigger guard_weighed_billet_release before insert or update on public.foundry_billets
  for each row execute function private.guard_weighed_billet_release();

commit;
