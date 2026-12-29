-- A QC hold stopped ageing, packing and dispatch, but not coating: a held lot could be sent to the coater. While a hold is
-- open the job's coating cannot start; after a partial release, only weight that is no longer held can go. Material that
-- was already away when the hold was placed can still be received back.
begin;
set local lock_timeout = '5s';

create function private.olo_guard_hold_before_coating() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_number text; v_held numeric;
begin
  if new.production_job_id is null or old.status <> 'planned' or new.status not in ('sent_to_vendor', 'in_process') then return new; end if;
  -- The same row the hold command locks, so a hold and a send cannot pass each other.
  perform 1 from public.production_jobs where company_id = new.company_id and id = new.production_job_id for update;
  v_number := private.olo_job_containment(new.company_id, new.production_job_id);
  if v_number is not null then
    raise exception 'This material is under QC containment % and cannot be sent for coating until quality decides it.', v_number using errcode = '23514';
  end if;
  if new.retry_of_finishing_job_id is not null then return new; end if;
  select c.containment_number, c.scope_kg - c.released_accepted_kg - c.released_rejected_kg into v_number, v_held from public.quality_containments c
    where c.company_id = new.company_id and c.production_job_id = new.production_job_id and c.status = 'partially_resolved';
  if v_held > 0.0005 and new.input_weight_kg + coalesce((select sum(f.input_weight_kg) from public.finishing_jobs f where f.company_id = new.company_id
      and f.production_job_id = new.production_job_id and f.id <> new.id and f.retry_of_finishing_job_id is null and f.status not in ('planned', 'not_required')), 0)
    > (select j.actual_quantity_kg from public.production_jobs j where j.company_id = new.company_id and j.id = new.production_job_id)
      - private.olo_rejected_before_coating_kg(new.company_id, new.production_job_id) - v_held + 0.001 then
    raise exception '% kg of this job is still held under QC containment %. Quality decides it before the job is sent for coating.', trim_scale(v_held), v_number using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.olo_guard_hold_before_coating() from public, anon, authenticated, service_role;
create trigger zzz_guard_olo_containment before update of status on public.finishing_jobs
  for each row execute function private.olo_guard_hold_before_coating();

commit;
