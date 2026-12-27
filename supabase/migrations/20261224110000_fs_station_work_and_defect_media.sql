-- FS-34: every floor station gets its own work list for the current shift, saved on the device like the press list.
-- FS-87: photos and voice notes on the remaining defect and discrepancy records.
begin;
set local lock_timeout = '10s';

-- One row per thing the station should work on now. The records and their rules stay where they are; this only reads.
create function private.floor_station_work(p_company uuid, p_actor uuid, p_station text, p_at timestamptz) returns jsonb
language sql stable set search_path = pg_catalog as $$
  with shift_window as materialized (select * from private.business_shift(p_company, p_at)),
  press as materialized (
    select (j ->> 'id')::uuid id, min(ordinality) position, string_agg(distinct j ->> 'machine_name', ', ') place, min(j ->> 'status') status, min(j ->> 'job_number') number
    from jsonb_array_elements(private.floor_shift_jobs(p_company, p_actor, p_at) -> 'jobs') with ordinality x(j, ordinality)
    where p_station in ('saw', 'stores') group by 1
  ), work as (
    -- Saw: what the presses are running this shift.
    select 'job'::text kind, p.id, p.number, coalesce(f.profile_code, '') detail, p.status, coalesce(p.place, '') place, p.position sort
      from press p join public.production_jobs j on j.company_id = p_company and j.id = p.id
      left join public.aluminium_profiles f on f.company_id = p_company and f.id = j.profile_id
      where p_station = 'saw' and p.status = 'in_progress'
    union all
    -- Stores: billets to bring to the presses for jobs that have not started, and supplier vehicles inside the gate.
    select 'material', p.id, p.number, coalesce(f.profile_code, ''), p.status, coalesce(p.place, ''), p.position
      from press p join public.production_jobs j on j.company_id = p_company and j.id = p.id
      left join public.aluminium_profiles f on f.company_id = p_company and f.id = j.profile_id
      where p_station = 'stores' and p.status in ('planned', 'ready', 'released')
    union all
    select 'delivery', v.id, coalesce(o.po_number, v.vehicle), coalesce(v.name, ''), 'inside', coalesce(v.vehicle, ''), 0
      from public.gate_visits v left join public.purchase_orders o on o.company_id = p_company and o.id = v.purchase_order_id
      where p_station = 'stores' and v.company_id = p_company and v.exited_at is null and v.purchase_order_id is not null
    union all
    select 'treatment', b.id, b.batch_number, coalesce(r.name, ''), b.status, coalesce(m.machine_name, ''), extract(epoch from b.created_at)::bigint
      from public.treatment_batches b left join public.treatment_recipes r on r.company_id = p_company and r.id = b.recipe_id
      left join public.machines m on m.company_id = p_company and m.id = b.machine_id
      where p_station = 'ageing' and b.company_id = p_company and b.status in ('loaded', 'running', 'ended', 'interrupted')
    union all
    select 'inspection', q.id, coalesce(j.job_number, q.batch_number, ''), coalesce(f.profile_code, ''), q.status, coalesce(q.batch_number, ''), extract(epoch from q.inspection_date)::bigint
      from public.quality_inspections q left join public.production_jobs j on j.company_id = p_company and j.id = q.production_job_id
      left join public.aluminium_profiles f on f.company_id = p_company and f.id = q.profile_id
      where p_station = 'qc_bench' and q.company_id = p_company and q.status in ('pending', 'rework')
    union all
    select 'packing', k.id, k.packaging_number, coalesce(o.order_number, ''), k.status, '', extract(epoch from k.scheduled_date::timestamp)::bigint
      from public.packaging_jobs k cross join shift_window w left join public.orders o on o.company_id = p_company and o.id = k.order_id
      where p_station = 'packing' and k.company_id = p_company and k.status in ('scheduled', 'in_progress') and k.scheduled_date <= w.shift_date
    union all
    select 'dispatch', d.id, d.dispatch_number, coalesce(o.order_number, ''), d.delivery_status, coalesce(d.vehicle_number, ''), extract(epoch from d.dispatch_date::timestamp)::bigint
      from public.dispatches d cross join shift_window w left join public.orders o on o.company_id = p_company and o.id = d.order_id
      where p_station = 'gate' and d.company_id = p_company and d.delivery_status = 'pending' and d.dispatch_date <= w.shift_date
    union all
    select 'visit', v.id, coalesce(v.vehicle, v.name), v.purpose, 'inside', '', extract(epoch from v.entered_at)::bigint
      from public.gate_visits v where p_station = 'gate' and v.company_id = p_company and v.exited_at is null
    union all
    select 'heat', h.id, coalesce(h.heat_number, h.batch_number), coalesce(h.alloy, ''), h.status, coalesce(h.furnace_name, h.furnace_number, ''), extract(epoch from h.production_date::timestamp)::bigint
      from public.foundry_batches h cross join shift_window w
      where p_station = 'furnace' and h.company_id = p_company and h.status in ('planned', 'melting') and h.production_date <= w.shift_date
  ), numbered as (select w.*, row_number() over (order by sort, number, id) position from work w)
  select jsonb_build_object('company_id', p_company, 'user_id', p_actor, 'station', p_station, 'fetched_at', p_at,
    'shift', (select to_jsonb(w) from shift_window w), 'total', count(*),
    'items', coalesce(jsonb_agg(to_jsonb(n) - 'position' - 'sort' order by n.position) filter (where n.position <= 50), '[]'::jsonb))
  from numbered n;
$$;
revoke all on function private.floor_station_work(uuid, uuid, text, timestamptz) from public, anon, authenticated;

create function public.get_floor_station_work(p_station text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare v_company uuid;
begin
  -- The same roles as STATION_WORK in lib/floor/shop-floor.ts: whoever may do the station's work may see its list.
  v_company := private.commercial_actor(case p_station
    when 'saw' then array['owner', 'admin', 'production_manager', 'production', 'factory_manager']
    when 'ageing' then array['owner', 'admin', 'production_manager', 'production', 'factory_manager']
    when 'qc_bench' then array['owner', 'admin', 'quality', 'production_manager', 'factory_manager']
    when 'packing' then array['owner', 'admin', 'production_manager', 'production', 'factory_manager', 'dispatch_manager', 'dispatch']
    when 'gate' then array['owner', 'admin', 'dispatch_manager', 'dispatch', 'factory_manager']
    when 'furnace' then array['owner', 'admin', 'production_manager', 'production', 'factory_manager']
    when 'stores' then array['owner', 'admin', 'inventory_manager', 'factory_manager']
    else array[]::text[] end);
  return private.floor_station_work(v_company, auth.uid(), p_station, now());
end;
$$;
revoke all on function public.get_floor_station_work(text) from public, anon, authenticated;
grant execute on function public.get_floor_station_work(text) to authenticated;

-- ------------------------------------------------------------------------------------------------- FS-87 media parents
-- One list of the records that can carry a photo or voice note, instead of the same list in four places.
create table private.fs_media_parents (parent_kind text primary key check (parent_kind ~ '^[a-z_]+$'), table_name text not null, purpose text not null);
revoke all on private.fs_media_parents from public, anon, authenticated;
comment on table private.fs_media_parents is 'FS-87: records that can carry floor photos and voice notes. Same list as MEDIA_PARENTS in lib/floor/shop-floor.ts.';
insert into private.fs_media_parents values
  ('help_call', 'floor_help_calls', 'Help call'), ('safety_incident', 'safety_incidents', 'Safety incident'), ('safety_permit', 'safety_permits', 'Work permit'),
  ('checklist_run', 'safety_checklist_runs', 'Daily checklist'), ('breakdown', 'breakdown_logs', 'Machine breakdown'), ('ncr', 'quality_ncrs', 'Non-conformance'),
  ('quality_inspection', 'quality_inspections', 'Defect seen at inspection'), ('containment', 'quality_containments', 'Material held for a defect'),
  ('complaint', 'customer_complaints', 'Customer complaint'), ('finishing_job', 'finishing_jobs', 'Coating or anodizing rejection'),
  ('dispatch', 'dispatches', 'Transit damage or short delivery'), ('die', 'dies', 'Die wear, crack or correction');

create or replace function private.fsf_parent_ok(p_company uuid, p_kind text, p_id uuid) returns boolean
language plpgsql stable security definer set search_path = 'public', 'private' as $$
declare v_table text; v_ok boolean;
begin
  select table_name into v_table from private.fs_media_parents where parent_kind = p_kind;
  if v_table is null then return false; end if;
  execute format('select exists (select 1 from public.%I x where x.id = $1 and x.company_id = $2)', v_table) into v_ok using p_id, p_company;
  return v_ok;
end;
$$;

do $media$
declare v_def text; v_new text; v_old text := $x$v_kind not in ('help_call', 'safety_incident', 'safety_permit', 'checklist_run', 'breakdown', 'ncr')$x$; v_check text;
begin
  v_def := replace(pg_get_functiondef('private.ap_floor__add_media(text,jsonb)'::regprocedure), E'\r', '');
  v_new := replace(v_def, v_old, 'not exists (select 1 from private.fs_media_parents m where m.parent_kind = v_kind)');
  if v_new = v_def then raise exception 'Review the installed photo command before extending it'; end if;
  execute v_new;
  select conname into strict v_check from pg_constraint where conrelid = 'public.floor_media'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%help_call%';
  execute format('alter table public.floor_media drop constraint %I', v_check);
end $media$;
alter table public.floor_media add constraint fs87_floor_media_parent check (parent_kind in ('help_call', 'safety_incident', 'safety_permit', 'checklist_run',
  'breakdown', 'ncr', 'quality_inspection', 'containment', 'complaint', 'finishing_job', 'dispatch', 'die'));

-- Storage: the upload folder must be one of the same records.
create function private.fs_media_folder(p_kind text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.fs_media_parents where parent_kind = p_kind);
$$;
revoke all on function private.fs_media_folder(text) from public, anon;
grant execute on function private.fs_media_folder(text) to authenticated;
do $policy$
declare v_check text; v_new text;
begin
  select with_check into strict v_check from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'floor media insert';
  v_new := regexp_replace(v_check, '\(\(storage\.foldername\(name\)\)\[2\] = ANY \(ARRAY\[[^]]*\]\)\)',
    case when v_check like '%sop_step%' then '(private.fs_media_folder((storage.foldername(name))[2]) or (storage.foldername(name))[2] = ''sop_step'')' else 'private.fs_media_folder((storage.foldername(name))[2])' end);
  if v_new = v_check then raise exception 'Review the installed floor media upload rule before extending it'; end if;
  execute format('alter policy "floor media insert" on storage.objects with check (%s)', v_new);
end $policy$;
commit;
