begin;
set local lock_timeout = '5s';

-- Keep the existing eight integer digits and preserve all historical weights.
-- A three-decimal press output needs a QC disposition at the same precision.
drop trigger validate_quality_production_link on public.quality_inspections;
-- The FS-16 die-health trigger also names this column; recreate it unchanged around the type change.
drop trigger if exists fs_die_health_inspections on public.quality_inspections;
alter table public.quality_inspections alter column quantity_checked_kg type numeric(11,3);
create trigger validate_quality_production_link before insert or update of company_id, production_job_id, finishing_job_id,
  profile_id, status, quantity_checked_kg, inspector_name, surface_finish_ok, resolution_id on public.quality_inspections
  for each row execute function public.validate_quality_production_link();
create trigger fs_die_health_inspections after insert or update of status, quantity_checked_kg, production_job_id or delete on public.quality_inspections
  for each row execute function private.fs_die_health_from_inspection();

create or replace function private.fs_shared_job_released(p_job public.production_jobs) returns boolean
language sql stable set search_path = pg_catalog as $$
  select p_job.status = 'completed' and p_job.actual_quantity_kg > 0
    and (not coalesce((select is_enabled from public.feature_flags where company_id = p_job.company_id
      and module_name = 'quality_compliance'), true)
      or exists(select 1 from public.quality_inspections where company_id = p_job.company_id
        and production_job_id = p_job.id and profile_id = p_job.profile_id and status = 'approved'
        and finishing_job_id is null and quantity_checked_kg = p_job.actual_quantity_kg))
    and not exists(select 1 from public.quality_inspections inspection
      where inspection.company_id = p_job.company_id and inspection.production_job_id = p_job.id
        and inspection.status in ('rejected', 'rework')
        and not exists(select 1 from public.quality_rework_resolutions resolution
          where resolution.company_id = inspection.company_id and resolution.source_inspection_id = inspection.id))
    and not exists(select 1 from public.production_job_holds where company_id = p_job.company_id
      and production_job_id = p_job.id and status = 'active')
    and (select coalesce(sum(pack.profile_weight_kg), 0) from public.packaging_jobs pack
      where pack.company_id = p_job.company_id and pack.order_id = p_job.order_id and pack.production_job_id = p_job.id
        and pack.status = 'completed' and exists(select 1 from public.packaging_job_materials material
          where material.company_id = p_job.company_id and material.job_id = pack.id and material.quantity_required > 0)) >= p_job.actual_quantity_kg;
$$;
revoke all on function private.fs_shared_job_released(public.production_jobs) from public, anon, authenticated;

create function public.get_shared_dispatch_release(p_order_id uuid)
returns table(production_job_id uuid, released boolean)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  company uuid := private.commercial_actor(array['owner', 'admin', 'factory_manager', 'inventory_manager', 'dispatch_manager', 'dispatch']);
begin
  if not exists(select 1 from public.orders where company_id = company and id = p_order_id and deleted_at is null) then
    raise exception 'Order is unavailable' using errcode = 'P0002';
  end if;
  return query select job.id, coalesce(private.fs_shared_job_released(job), false)
  from public.production_jobs job
  where job.company_id = company and job.order_id = p_order_id and job.status = 'completed'
    and private.fs_is_shared_production(company, job.id);
end;
$$;
revoke all on function public.get_shared_dispatch_release(uuid) from public, anon;
grant execute on function public.get_shared_dispatch_release(uuid) to authenticated;

commit;
