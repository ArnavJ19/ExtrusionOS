-- FS-112. No alloy limits are seeded: Omalco must supply and approve its standard.
begin;
set local lock_timeout = '5s';
create table public.alloy_specifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  alloy text not null check (length(btrim(alloy)) between 2 and 80),
  revision integer not null check (revision > 0),
  source_reference text not null check (length(btrim(source_reference)) between 10 and 1000),
  limits jsonb not null,
  status text not null default 'draft' check (status in ('draft','approved','superseded')),
  created_by uuid not null references public.app_users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  approved_by uuid references public.app_users(id) on delete restrict,
  approved_at timestamptz,
  unique(company_id, alloy, revision), unique(company_id,id),
  check ((status='draft' and approved_by is null and approved_at is null)
    or (status<>'draft' and approved_by is not null and approved_at is not null and approved_by<>created_by))
);
create unique index alloy_specifications_one_approved on public.alloy_specifications(company_id,alloy) where status='approved';
alter table public.alloy_specifications enable row level security;
revoke all on public.alloy_specifications from public, anon, authenticated;
grant select on public.alloy_specifications to authenticated;
create policy fs_alloy_spec_read on public.alloy_specifications for select to authenticated using (
  company_id=private.get_current_user_company_id() and private.get_current_user_role() in
  ('owner','admin','quality','factory_manager','production_manager','production','inventory_manager')
);

create function private.fs_valid_alloy_limits(p jsonb) returns boolean
language plpgsql immutable set search_path=pg_catalog as $$
declare e record; lo numeric; hi numeric; minimum_total numeric:=0;
begin
  if p is null or jsonb_typeof(p)<>'object' or p='{}' then return false; end if;
  if (select count(*) from jsonb_object_keys(p)) > 64 then return false; end if;
  for e in select * from jsonb_each(p) loop
    if e.key !~ '^([A-Z][a-z]?|OthersTotal)$' or jsonb_typeof(e.value)<>'object'
      or jsonb_typeof(e.value->'min') is distinct from 'number' or jsonb_typeof(e.value->'max') is distinct from 'number'
      or (e.value - array['min','max']) <> '{}'::jsonb then return false; end if;
    lo:=(e.value->>'min')::numeric; hi:=(e.value->>'max')::numeric;
    if lo<0 or hi>100 or lo>hi then return false; end if;
    minimum_total:=minimum_total+lo;
  end loop;
  return minimum_total<=100;
end $$;
revoke all on function private.fs_valid_alloy_limits(jsonb) from public, anon, authenticated;
alter table public.alloy_specifications add constraint fs_alloy_limits_valid check (private.fs_valid_alloy_limits(limits));

create function public.create_alloy_specification(p_alloy text,p_source_reference text,p_limits jsonb) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); a text:=upper(btrim(p_alloy)); rid uuid;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin','quality') then
    raise exception 'Only quality, owner or admin can draft alloy specifications' using errcode='42501'; end if;
  if not private.fs_valid_alloy_limits(p_limits) then raise exception 'Enter valid approved-standard element ranges' using errcode='23514'; end if;
  perform 1 from public.companies where id=c for update;
  insert into public.alloy_specifications(company_id,alloy,revision,source_reference,limits,created_by)
    select c,a,coalesce(max(revision),0)+1,btrim(p_source_reference),p_limits,auth.uid()
      from public.alloy_specifications where company_id=c and alloy=a returning id into rid;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'alloy_specification_drafted','alloy_specification',rid,jsonb_build_object('alloy',a));
  return rid;
end $$;
revoke all on function public.create_alloy_specification(text,text,jsonb) from public,anon;
grant execute on function public.create_alloy_specification(text,text,jsonb) to authenticated;

create function public.approve_alloy_specification(p_id uuid) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); s public.alloy_specifications%rowtype;
begin
  if c is null or private.get_current_user_role() not in ('owner','quality') then
    raise exception 'Only quality or an owner can approve an alloy specification' using errcode='42501'; end if;
  perform 1 from public.companies where id=c for update;
  select * into s from public.alloy_specifications where id=p_id and company_id=c for update;
  if not found then raise exception 'Specification not found for this company' using errcode='42501'; end if;
  if s.status<>'draft' then raise exception 'Only a draft specification can be approved' using errcode='23514'; end if;
  if s.created_by=auth.uid() then raise exception 'A different quality approver must sign this specification' using errcode='42501'; end if;
  if exists(select 1 from public.alloy_specifications where company_id=c and alloy=s.alloy and revision>s.revision and status<>'draft') then
    raise exception 'A newer revision has already been approved' using errcode='23514'; end if;
  update public.alloy_specifications set status='superseded' where company_id=c and alloy=s.alloy and status='approved';
  update public.alloy_specifications set status='approved',approved_by=auth.uid(),approved_at=clock_timestamp() where id=s.id;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'alloy_specification_approved','alloy_specification',s.id,jsonb_build_object('alloy',s.alloy,'revision',s.revision));
  return s.id;
end $$;
revoke all on function public.approve_alloy_specification(uuid) from public,anon;
grant execute on function public.approve_alloy_specification(uuid) to authenticated;

create function private.fs_guard_alloy_specification() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  if tg_op='DELETE' then raise exception 'Specification history cannot be deleted' using errcode='23514'; end if;
  if old.status<>'draft' and (to_jsonb(new)-'status') is distinct from (to_jsonb(old)-'status') then
    raise exception 'Approved specification evidence is immutable; draft a new revision' using errcode='23514'; end if;
  if old.status<>'draft' and not (old.status='approved' and new.status='superseded') then
    raise exception 'Approved specification status is immutable' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_guard_alloy_specification() from public,anon,authenticated;
create trigger fs_alloy_specification_history before update or delete on public.alloy_specifications
  for each row execute function private.fs_guard_alloy_specification();

alter table public.foundry_chemistry_tests add column specification_id uuid;
alter table public.foundry_chemistry_tests add column recording_request_id uuid;
create unique index fs_chemistry_recording_request on public.foundry_chemistry_tests(company_id,recording_request_id) where recording_request_id is not null;
alter table public.foundry_chemistry_tests add constraint fs_chemistry_specification_fk
  foreign key(company_id,specification_id) references public.alloy_specifications(company_id,id) on delete restrict not valid;
create index fs_chemistry_specification_idx on public.foundry_chemistry_tests(company_id,specification_id);

create function private.fs_chemistry_result(p_limits jsonb,p_composition jsonb) returns text
language plpgsql immutable set search_path=public,private as $$
declare e record; value numeric; passed boolean:=true;
begin
  if not private.valid_chemistry_composition(p_composition) then
    raise exception 'chemistry_composition_possible: readings must be numeric percentages, with a total above 0 and at most 100' using errcode='23514'; end if;
  for e in select * from jsonb_each(p_limits) loop
    if not (p_composition ? e.key) then raise exception 'Missing measured percentage for %',e.key using errcode='23514'; end if;
    value:=(p_composition->>e.key)::numeric;
    if value<(e.value->>'min')::numeric or value>(e.value->>'max')::numeric then passed:=false; end if;
  end loop;
  for e in select * from jsonb_each(p_composition) loop
    if not (p_limits ? e.key) then raise exception 'No approved limit for reported element %',e.key using errcode='23514'; end if;
  end loop;
  return case when passed then 'pass' else 'fail' end;
end $$;
revoke all on function private.fs_chemistry_result(jsonb,jsonb) from public,anon,authenticated;

create or replace function private.record_foundry_chemistry_test(p_batch_id uuid,p_sample_stage text,p_composition jsonb,p_result text,p_spectrometer_reference text,p_notes text)
returns uuid language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); b public.foundry_batches%rowtype; s public.alloy_specifications%rowtype; rid uuid; computed text;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin','quality','factory_manager','production_manager') then
    raise exception 'Permission denied to record chemistry' using errcode='42501'; end if;
  if not private.valid_chemistry_composition(p_composition) then
    raise exception 'chemistry_composition_possible: impossible measured percentages' using errcode='23514'; end if;
  select * into b from public.foundry_batches where id=p_batch_id and company_id=c for update;
  if not found or b.status in ('planned','cancelled') then raise exception 'Chemistry requires a melted batch for this company' using errcode='23514'; end if;
  select * into s from public.alloy_specifications where company_id=c and alloy=upper(btrim(b.alloy)) and status='approved' for share;
  if not found then raise exception 'Approved alloy specification missing; ask quality to approve the applicable standard' using errcode='23514'; end if;
  computed:=private.fs_chemistry_result(s.limits,p_composition);
  -- p_result remains in the old RPC contract for compatibility; it is never trusted.
  insert into public.foundry_chemistry_tests(company_id,foundry_batch_id,specification_id,sample_stage,composition,result,spectrometer_reference,notes,tested_by,tested_at)
    values(c,b.id,s.id,p_sample_stage,p_composition,computed,nullif(btrim(p_spectrometer_reference),''),nullif(btrim(p_notes),''),auth.uid(),clock_timestamp()) returning id into rid;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'foundry_chemistry_recorded','foundry_chemistry_test',rid,jsonb_build_object('batch_id',b.id,'specification_id',s.id,'result',computed));
  return rid;
end $$;

create function public.record_approved_foundry_chemistry(p_batch_id uuid,p_specification_id uuid,p_request_id uuid,
  p_sample_stage text,p_composition jsonb,p_reference text default null,p_notes text default null)
returns uuid language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); b public.foundry_batches%rowtype; prior public.foundry_chemistry_tests%rowtype; rid uuid;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin','quality','factory_manager','production_manager') then
    raise exception 'Permission denied to record chemistry' using errcode='42501'; end if;
  if p_request_id is null or p_specification_id is null then raise exception 'Submission key and reviewed specification are required' using errcode='23514'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':chemistry:'||p_request_id::text,0));
  select * into prior from public.foundry_chemistry_tests where company_id=c and recording_request_id=p_request_id for update;
  if found then
    if prior.tested_by<>auth.uid() then raise exception 'Submission belongs to another operator' using errcode='42501'; end if;
    if prior.foundry_batch_id is distinct from p_batch_id or prior.specification_id is distinct from p_specification_id
      or prior.sample_stage is distinct from p_sample_stage or prior.composition is distinct from p_composition
      or prior.spectrometer_reference is distinct from nullif(btrim(p_reference),'') or prior.notes is distinct from nullif(btrim(p_notes),'') then
      raise exception 'Submission key was already used with different readings. Reload and review the test history' using errcode='23514'; end if;
    return prior.id;
  end if;
  select * into b from public.foundry_batches where id=p_batch_id and company_id=c for update;
  if not found then raise exception 'Heat not found for this company' using errcode='42501'; end if;
  perform 1 from public.alloy_specifications where id=p_specification_id and company_id=c and alloy=upper(btrim(b.alloy)) and status='approved' for share;
  if not found then raise exception 'The approved specification changed. Reload and review its current limits before recording' using errcode='40001'; end if;
  rid:=private.record_foundry_chemistry_test(p_batch_id,p_sample_stage,p_composition,'fail',p_reference,p_notes);
  update public.foundry_chemistry_tests set recording_request_id=p_request_id where id=rid;
  return rid;
end $$;
revoke all on function public.record_approved_foundry_chemistry(uuid,uuid,uuid,text,jsonb,text,text) from public,anon;
grant execute on function public.record_approved_foundry_chemistry(uuid,uuid,uuid,text,jsonb,text,text) to authenticated;

create or replace function private.approve_foundry_chemistry_test(p_test_id uuid) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); t public.foundry_chemistry_tests%rowtype; s public.alloy_specifications%rowtype; b public.foundry_batches%rowtype;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin','quality','factory_manager') then
    raise exception 'Permission denied to approve chemistry' using errcode='42501'; end if;
  -- Same lock order as recording/release: batch, then specification, then test.
  select b0.* into b from public.foundry_batches b0 join public.foundry_chemistry_tests t0 on t0.foundry_batch_id=b0.id
    where t0.id=p_test_id and t0.company_id=c and b0.company_id=c for update of b0;
  if not found then raise exception 'Chemistry test not found for this company' using errcode='42501'; end if;
  select * into s from public.alloy_specifications where company_id=c and alloy=upper(btrim(b.alloy)) and status='approved' for share;
  select * into t from public.foundry_chemistry_tests where id=p_test_id and company_id=c for update;
  if not private.valid_chemistry_composition(t.composition) then raise exception 'chemistry_composition_possible: impossible measured percentages' using errcode='23514'; end if;
  if s.id is null or t.specification_id is distinct from s.id then raise exception 'Retest against the current approved alloy specification' using errcode='23514'; end if;
  if t.approved_at is not null then raise exception 'This chemistry test is already approved' using errcode='23514'; end if;
  if t.tested_by=auth.uid() then raise exception 'A different person must approve chemistry' using errcode='42501'; end if;
  if private.fs_chemistry_result(s.limits,t.composition)<>'pass' or t.result<>'pass' then
    raise exception 'Failed chemistry cannot be approved for release' using errcode='23514'; end if;
  update public.foundry_chemistry_tests set approved_by=auth.uid(),approved_at=clock_timestamp() where id=t.id;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'foundry_chemistry_approved','foundry_chemistry_test',t.id,jsonb_build_object('specification_id',s.id,'result',t.result));
  return t.id;
end $$;

create function private.fs_guard_chemistry_history() returns trigger language plpgsql set search_path=pg_catalog as $$ begin
  if tg_op='DELETE' then raise exception 'Chemistry evidence cannot be deleted' using errcode='23514'; end if;
  if old.approved_at is not null then raise exception 'Approved chemistry is immutable; record a retest' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_guard_chemistry_history() from public,anon,authenticated;
create trigger fs_chemistry_history before update or delete on public.foundry_chemistry_tests for each row execute function private.fs_guard_chemistry_history();

create function private.fs_batch_chemistry_releasable(p_batch uuid,p_company uuid) returns boolean
language sql stable security definer set search_path=public,private as $$
  select coalesce((select t.result='pass' and t.approved_at is not null and t.approved_by<>t.tested_by
    and s.status='approved' and s.alloy=upper(btrim(b.alloy)) and private.valid_chemistry_composition(t.composition)
    and private.fs_chemistry_result(s.limits,t.composition)='pass'
    from public.foundry_chemistry_tests t join public.foundry_batches b on b.id=t.foundry_batch_id and b.company_id=t.company_id
    left join public.alloy_specifications s on s.id=t.specification_id and s.company_id=t.company_id
    where t.company_id=p_company and t.foundry_batch_id=p_batch order by t.tested_at desc,t.id desc limit 1),false)
$$;
revoke all on function private.fs_batch_chemistry_releasable(uuid,uuid) from public,anon,authenticated;
create or replace function private.guard_foundry_batch_release() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if new.status in ('ready','issued') and old.status not in ('ready','issued') then
    if not exists(select 1 from public.foundry_cast_results where foundry_batch_id=new.id and company_id=new.company_id) then
      raise exception 'Record the cast result before releasing the batch' using errcode='23514'; end if;
    if not private.fs_batch_chemistry_releasable(new.id,new.company_id) then
      raise exception 'The latest chemistry must be an independently approved pass against the approved specification before release' using errcode='23514'; end if;
  end if;
  return new;
end $$;

create function private.fs_guard_billet_chemistry() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if new.source_type='in_house' and new.foundry_batch_id is not null and new.status in ('allocated','issued','consumed')
    and (tg_op='INSERT' or new.status is distinct from old.status or new.production_job_id is distinct from old.production_job_id or new.order_id is distinct from old.order_id)
    and not exists(select 1 from public.foundry_batches b where b.id=new.foundry_batch_id and b.company_id=new.company_id
      and b.status in ('ready','issued') and private.fs_batch_chemistry_releasable(b.id,b.company_id)) then
    raise exception 'Billet is held: a released heat, approved specification and independently approved passing chemistry are required' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_guard_billet_chemistry() from public,anon,authenticated;
create trigger fs_billet_chemistry_gate before insert or update on public.foundry_billets
  for each row execute function private.fs_guard_billet_chemistry();
commit;
