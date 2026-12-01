begin;
set local lock_timeout = '5s';

alter table public.inspection_plan_items drop constraint inspection_plan_items_unit_check,
  add constraint inspection_plan_items_unit_check check (unit in ('mm','kg/m','HW','micron','percent','MPa','visual'));
alter table public.inspection_results add constraint fs_measured_value_finite
  check (observed::text not in ('NaN','Infinity','-Infinity')) not valid;
alter table public.qc_sample_results add constraint fs_sample_value_finite
  check (observed::text not in ('NaN','Infinity','-Infinity')) not valid;

create or replace function private.fs_inspection_plan_for_job(p_company uuid,p_profile uuid,p_drawing uuid) returns uuid
language sql stable set search_path = pg_catalog as $$
  select case when p_drawing is null then private.applicable_inspection_plan(p_company,p_profile) else (
    select id from public.inspection_plans
    where company_id = p_company and status in ('approved','superseded') and (
      (profile_id,drawing_revision_id) = (p_profile,p_drawing)
      or drawing_revision_id is null and (profile_id = p_profile or profile_id is null) and status = 'approved'
    ) order by (drawing_revision_id is distinct from p_drawing),(profile_id is null),version desc limit 1
  ) end;
$$;

create function private.fs_guard_calibrated_quality_binding() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.evidence_state <> 'valid' and exists (
    select 1 from public.inspection_results r join public.quality_inspections q on (q.company_id,q.id) = (r.company_id,r.inspection_id)
    where (r.company_id,r.id) = (new.company_id,new.inspection_result_id) and q.subject_captured_at is not null
  ) then raise exception 'Select an in-calibration instrument for this measurement' using errcode = '23514'; end if;
  return new;
end;
$$;
create trigger fs_guard_calibrated_quality_binding before insert on public.instrument_result_bindings
for each row execute function private.fs_guard_calibrated_quality_binding();
revoke all on function private.fs_guard_calibrated_quality_binding() from public,anon,authenticated,service_role;
commit;
