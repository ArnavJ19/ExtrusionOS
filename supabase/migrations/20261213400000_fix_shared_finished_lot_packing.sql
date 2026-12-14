-- Fix: dispatch of finished (non-mill) shared production lots.
--
-- 20261125140000 releases a shared job's finished output lot by lot (each order line gets its own finishing lot, and a
-- bundle is capped at its lot's accepted, QC-released weight). 20261202100800 then required, before any bundle of a
-- shared job could be packed, that accepted finished kg across all lots reach the job's press output kg. Finishing
-- rejections and metal never sent for finishing make that sum smaller than the press output, so such a job could
-- never be dispatched. Found by the native PostgreSQL batch 10 verifier once the CRLF checkout defect was fixed.
--
-- This keeps every other check of 20261202100800 (completed job, whole-job release and QC/packaging coverage for mill
-- finish, matching measured and priced order line, per-line kg/pieces/metres caps) and restores the per-lot rule for
-- finished output, which zzzz_fs_bind_packed_finishing still enforces after this trigger.
begin;
set local lock_timeout = '5s';

create or replace function private.fs_pack_shared_production_line() returns trigger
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
  if coalesce(job.finishing_type,'mill_finish')='mill_finish' and not private.fs_shared_job_released(job) then
    raise exception 'Release the whole job before dispatch' using errcode='23514';
  end if;
  if new.production_order_item_id is not null and new.order_item_id is not null and new.production_order_item_id<>new.order_item_id then
    raise exception 'The production and commercial order lines must match' using errcode='23514';
  end if;
  new.production_order_item_id:=coalesce(new.production_order_item_id,new.order_item_id);
  select * into line from public.production_job_lines where (company_id,production_job_id,order_item_id)=(new.company_id,new.source_line_id,new.production_order_item_id);
  select * into priced from public.order_items where (company_id,order_id,id)=(new.company_id,new.source_record_id,line.order_item_id);
  if line.actual_quantity_kg is null or priced.id is null or priced.profile_id is distinct from new.profile_id or coalesce(priced.net_rate,0)<=0 then
    raise exception 'Choose one measured and priced order line of this shared job' using errcode='23514';
  end if;
  quality_required:=coalesce((select is_enabled from public.feature_flags where company_id=new.company_id and module_name='quality_compliance'),true);
  -- Finished output is released lot by lot: zzzz_fs_bind_packed_finishing binds each bundle to its finishing lot and
  -- caps it at that lot's accepted, QC-released weight. Comparing accepted finished kg with the press output kg here
  -- refused every dispatch once finishing rejected any metal or part of the output was not sent for finishing.
  if coalesce(job.finishing_type,'mill_finish')='mill_finish' then
    select coalesce(sum(p.profile_weight_kg),0) into ready from public.packaging_jobs p
    where (p.company_id,p.production_job_id,p.status)=(job.company_id,job.id,'completed') and exists (
      select 1 from public.packaging_job_materials m where (m.company_id,m.job_id)=(p.company_id,p.id) and m.quantity_required>0
    );
    if quality_required then
      ready:=least(ready,(select coalesce(sum(q.quantity_checked_kg),0) from public.quality_inspections q
        where (q.company_id,q.production_job_id,q.status)=(job.company_id,job.id,'approved') and q.finishing_job_id is null));
    end if;
    if ready+0.001<job.actual_quantity_kg then
      raise exception 'Shared production needs full QC and packaging release before packing' using errcode='23514';
    end if;
  end if;
  select coalesce(sum(private.packing_net_kg(p)),0) kg,coalesce(sum(p.number_of_pieces),0) pieces,coalesce(sum(p.net_length_m),0) metres into used
  from public.packing_list_items p
  where (p.company_id,p.source_line_id,coalesce(p.production_order_item_id,p.order_item_id))=(new.company_id,new.source_line_id,new.production_order_item_id)
    and p.id is distinct from new.id;
  if used.kg+new.gross_weight_kg-new.tare_weight_kg>line.actual_quantity_kg or used.pieces+new.number_of_pieces>line.actual_pieces
    or used.metres+new.net_length_m>line.actual_meters then
    raise exception 'Bundle exceeds the measured output remaining on its order line' using errcode='23514';
  end if;
  new.order_item_id:=priced.id;
  new.quote_item_id:=priced.quote_item_id;
  new.net_rate:=priced.net_rate;
  new.finishing_type:=priced.finishing_type;
  return new;
end;
$$;
revoke all on function private.fs_pack_shared_production_line() from public, anon, authenticated;
commit;
