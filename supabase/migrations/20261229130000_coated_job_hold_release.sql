-- A lot held before coating could never be released. The release writes an ordinary QC record, but QC of a powder-coated
-- or anodized job must name its coating receipt, so it always ended in "Post-finishing QC must link a final accepted
-- finishing receipt" and the lot stayed held.
--
-- For a coated or anodized job the release now does this:
--   * accepted material: the hold ends and the lot is recorded as released. No QC approval is written: final QC after
--     coating still approves the material, as for every other coated job;
--   * rejected material that is not coated yet: recorded as rejected (it can go to remelt) and taken off the planned
--     coating weight, so rejected metal cannot be sent for coating;
--   * rejected material that is back from coating: recorded against its coating receipt;
--   * material that is still away for coating: its receipt is recorded first. The hold no longer stops that sign-off (it
--     queues a packing job, which was refused); packing itself stays stopped until the hold is released.
-- After a partial release, final QC after coating can approve the coated weight that is no longer held.
-- Mill-finish jobs keep their present release. A hold can only cover output QC has not decided yet; for coated jobs
-- that check now also counts QC after coating.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

create function private.olo_rejected_before_coating_kg(p_company uuid, p_job uuid) returns numeric
language sql stable security definer set search_path = pg_catalog as $$
  select case when private.olo_job_qc_after_finishing(p_company, p_job) then coalesce((select sum(q.quantity_checked_kg) from public.quality_inspections q
    where q.company_id = p_company and q.production_job_id = p_job and q.finishing_job_id is null and q.status = 'rejected'), 0) else 0 end
$$;

-- Output of a job that has not gone for coating. Planned coating, also a lot assigned to an order line, is still here.
create function private.olo_uncoated_kg(p_company uuid, p_job uuid) returns numeric
language sql stable security definer set search_path = pg_catalog as $$
  select greatest(coalesce(j.actual_quantity_kg, 0) - coalesce((select sum(f.input_weight_kg) from public.finishing_jobs f
    where f.company_id = p_company and f.production_job_id = p_job and f.retry_of_finishing_job_id is null and f.status not in ('planned', 'not_required')), 0), 0)
  from public.production_jobs j where j.company_id = p_company and j.id = p_job
$$;

-- Where rejected material of a coated job can be: not coated yet, or back on a coating receipt and not decided by QC.
create function private.olo_rejection_sources(p_company uuid, p_job uuid)
returns table(source text, received_on date, room_kg numeric, seq bigint)
language sql stable security definer set search_path = pg_catalog as $$
  select x.source, x.received_on, x.room_kg, row_number() over (order by x.received_on nulls first, x.source) from (
    select 'before_coating' source, null::date received_on,
      private.olo_uncoated_kg(p_company, p_job) - private.olo_rejected_before_coating_kg(p_company, p_job) room_kg
    union all
    select f.id::text, f.received_date, f.output_weight_kg - coalesce((select sum(q.quantity_checked_kg) from public.quality_inspections q
        where q.company_id = p_company and q.finishing_job_id = f.id and q.status in ('approved', 'rejected', 'rework')
          and not exists (select 1 from public.quality_rework_resolutions r where r.source_inspection_id = q.id)), 0)
    from public.finishing_jobs f where f.company_id = p_company and f.production_job_id = p_job
      and f.status in ('completed', 'rejected') and f.received_date is not null and f.output_weight_kg > 0
  ) x where x.room_kg > 0.0005 and private.olo_job_qc_after_finishing(p_company, p_job)
$$;

-- The child lots of one release. "record" says whether the lot gets a QC record. The person says where rejected material
-- is whenever two places hold a kilogram or more (less is a rounding remainder of the coating weight). A rejection larger
-- than the chosen place takes the rest from the other places.
create function private.olo_release_portions(p_company uuid, p_job uuid, p_accepted numeric, p_rejected numeric, p_from text)
returns table(k text, kg numeric, receipt uuid, record boolean)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare v_coated boolean := private.olo_job_qc_after_finishing(p_company, p_job); v_left numeric := p_rejected; v_away numeric; v_coating_rejected numeric; s record;
begin
  if p_accepted > 0 then return query select 'accepted'::text, p_accepted, null::uuid, not v_coated; end if;
  if p_rejected <= 0 then return; end if;
  if not v_coated then return query select 'rejected'::text, p_rejected, null::uuid, true; return; end if;
  if p_from is null and (select count(*) from private.olo_rejection_sources(p_company, p_job) x where x.room_kg >= 1) > 1 then
    raise exception 'Part of this job is already coated. Choose where the rejected material is now: not coated yet, or on which coating receipt' using errcode = '23514';
  end if;
  if p_from is not null and not exists (select 1 from private.olo_rejection_sources(p_company, p_job) x where x.source = p_from) then
    raise exception 'The chosen place no longer holds undecided material of this job. Reload the page and choose again' using errcode = '23514';
  end if;
  for s in select * from private.olo_rejection_sources(p_company, p_job) x order by (x.source = p_from) desc nulls last, x.room_kg desc, x.seq loop
    exit when v_left <= 0.0005;
    return query select 'rejected'::text, least(v_left, s.room_kg), case when s.source <> 'before_coating' then s.source::uuid end, true;
    v_left := v_left - least(v_left, s.room_kg);
  end loop;
  if v_left <= 0.001 then return; end if;
  select coalesce(sum(f.input_weight_kg) filter (where f.status in ('sent_to_vendor', 'in_process', 'received')), 0),
    coalesce(sum(f.rejection_weight_kg) filter (where f.status in ('completed', 'rejected')), 0)
    into v_away, v_coating_rejected from public.finishing_jobs f where f.company_id = p_company and f.production_job_id = p_job;
  if v_away > 0 then
    raise exception '% kg of this job is with coating. Record its coating receipt first, then release the rejected part', trim_scale(v_away) using errcode = '23514';
  end if;
  -- What the coater already rejected has its own record and needs no second one.
  if v_left > v_coating_rejected + 0.001 then
    raise exception 'Only % kg of this job is left for QC to reject. Reverse the earlier QC approval first', trim_scale(p_rejected - v_left) using errcode = '23514';
  end if;
  return query select 'rejected'::text, v_left, null::uuid, false;
end;
$$;

-- Rejected metal leaves the coating job that was planned for the whole output. Lots assigned to an order line keep their
-- measured weight; the guard below stops them at the weight that is still good.
create function private.olo_reduce_planned_coating(p_company uuid, p_job uuid, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare v_free numeric := private.olo_uncoated_kg(p_company, p_job) - private.olo_rejected_before_coating_kg(p_company, p_job); f record;
begin
  for f in select id, input_weight_kg, remarks from public.finishing_jobs where company_id = p_company and production_job_id = p_job
      and status = 'planned' and production_allocation_id is null and retry_of_finishing_job_id is null order by created_at, id for update loop
    if f.input_weight_kg > v_free + 0.0005 then
      update public.finishing_jobs set input_weight_kg = case when v_free > 0.0005 then v_free else input_weight_kg end,
        status = case when v_free > 0.0005 then status else 'not_required' end,
        remarks = concat_ws(' ', nullif(btrim(f.remarks), ''), p_reason), updated_at = clock_timestamp()
      where company_id = p_company and id = f.id;
    end if;
    v_free := greatest(v_free - f.input_weight_kg, 0);
  end loop;
end;
$$;

-- Material rejected before coating cannot be sent for coating. Other lots that are only planned do not count.
create function private.olo_guard_rejected_before_coating() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_rejected numeric;
begin
  if new.production_job_id is null or new.retry_of_finishing_job_id is not null or new.status not in ('planned', 'sent_to_vendor', 'in_process') then return null; end if;
  v_rejected := private.olo_rejected_before_coating_kg(new.company_id, new.production_job_id);
  if v_rejected > 0 and (select sum(f.input_weight_kg) from public.finishing_jobs f where f.company_id = new.company_id and f.production_job_id = new.production_job_id
      and f.retry_of_finishing_job_id is null and f.status <> 'not_required' and (f.id = new.id or f.status <> 'planned'))
    > (select j.actual_quantity_kg from public.production_jobs j where j.company_id = new.company_id and j.id = new.production_job_id) - v_rejected + 0.001 then
    raise exception '% kg of this job was rejected before coating and cannot be sent for coating', trim_scale(v_rejected) using errcode = '23514';
  end if;
  return null;
end;
$$;
create trigger ac_olo_guard_rejected_before_coating after insert or update of status, input_weight_kg on public.finishing_jobs
  for each row execute function private.olo_guard_rejected_before_coating();

-- Output of a job that is already decided or being decided, each kilogram once: QC before or after coating, and what the
-- coater rejected and nobody sent back for a corrective coating.
create function private.olo_hold_decided_kg(p_job uuid) returns numeric
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce((select sum(q.quantity_checked_kg) from public.quality_inspections q where q.production_job_id = p_job and q.status <> 'reversed'
      and not exists (select 1 from public.quality_rework_resolutions r where r.source_inspection_id = q.id)), 0)
    + greatest(coalesce((select sum(case when f.status in ('completed', 'rejected') then f.rejection_weight_kg else 0 end
        - case when f.retry_of_finishing_job_id is not null then f.input_weight_kg else 0 end)
      from public.finishing_jobs f where f.production_job_id = p_job), 0), 0)
$$;

-- After a partial release: whether a final QC approval of coated output stays within the weight that is no longer held.
create function private.olo_coated_release_covers(p_company uuid, p_job uuid, p_finishing uuid, p_inspection uuid, p_kg numeric) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select p_finishing is not null and coalesce(p_kg, 0) <= 0.001
      + coalesce((select sum(f.output_weight_kg) from public.finishing_jobs f where f.company_id = p_company and f.production_job_id = p_job
          and f.status in ('completed', 'rejected') and f.received_date is not null), 0)
      - coalesce((select sum(q.quantity_checked_kg) from public.quality_inspections q where q.company_id = p_company and q.production_job_id = p_job
          and q.finishing_job_id is not null and q.id is distinct from p_inspection and q.status in ('approved', 'rejected', 'rework')
          and not exists (select 1 from public.quality_rework_resolutions r where r.source_inspection_id = q.id)), 0)
      - (c.scope_kg - c.released_accepted_kg - c.released_rejected_kg)
  from public.quality_containments c where c.company_id = p_company and c.production_job_id = p_job and c.status = 'partially_resolved'
$$;

revoke all on function private.olo_rejected_before_coating_kg(uuid, uuid), private.olo_uncoated_kg(uuid, uuid), private.olo_rejection_sources(uuid, uuid),
  private.olo_release_portions(uuid, uuid, numeric, numeric, text), private.olo_reduce_planned_coating(uuid, uuid, text),
  private.olo_guard_rejected_before_coating(), private.olo_hold_decided_kg(uuid), private.olo_coated_release_covers(uuid, uuid, uuid, uuid, numeric) from public, anon, authenticated, service_role;

-- Small changes to installed functions: every fragment must occur exactly once, or nothing is changed.
do $patch$
declare v_def text; p record;
begin
  for p in select * from (values
    ('private.olo_containment_command_b2__release(text,jsonb)', 1, 'v_profile_code text; v_order_number text;',
      'v_profile_code text; v_order_number text; v_receipt uuid; v_record boolean; v_coated boolean;'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 2, 'array[''id'',''decision'',''note'',''prior_approved_confirmed'']',
      'array[''id'',''decision'',''note'',''prior_approved_confirmed'',''rejected_from'']'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 3, 'v_plan := private.applicable_inspection_plan(v_company, c.profile_id) is not null;',
      E'v_coated := private.olo_job_qc_after_finishing(v_company, j.id);\n'
      '    -- A coated or anodized job gets its QC approval after coating, so releasing it here writes none.\n'
      '    v_plan := not v_coated and private.applicable_inspection_plan(v_company, c.profile_id) is not null;'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 4,
      'for v_result, v_kg in select x.k, x.kg from (values (''accepted'', v_acc), (''rejected'', v_rej)) x(k, kg) where x.kg > 0 loop',
      'for v_result, v_kg, v_receipt, v_record in select * from private.olo_release_portions(v_company, j.id, v_acc, v_rej, nullif(v_payload ->> ''rejected_from'', '''')) loop'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 5,
      E'insert into public.quality_inspections(company_id, production_job_id, profile_id, inspection_date, batch_number, quantity_checked_kg, status, inspector_name, notes)\n'
      '      values (v_company, j.id, j.profile_id, now(), v_code, v_kg, case when v_result = ''rejected'' then ''rejected'' when v_plan then ''pending'' else ''approved'' end, a ->> ''name'',\n'
      '        left(format(''%s under containment %s: %s'', initcap(v_result), c.containment_number, v_note), 1000))\n'
      '      returning id into v_insp;',
      E'v_insp := null;\n'
      '      if v_record then\n'
      '        insert into public.quality_inspections(company_id, production_job_id, finishing_job_id, profile_id, inspection_date, batch_number, quantity_checked_kg, status, inspector_name, notes)\n'
      '        values (v_company, j.id, v_receipt, j.profile_id, now(), v_code, v_kg, case when v_result = ''rejected'' then ''rejected'' when v_plan then ''pending'' else ''approved'' end, a ->> ''name'',\n'
      '          left(format(''%s under containment %s: %s'', initcap(v_result), c.containment_number, v_note), 1000))\n'
      '        returning id into v_insp;\n'
      '      end if;'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 6, 'perform set_config(''olo.containment_release'', '''', true);',
      E'if v_coated and v_rej > 0 then\n'
      '      perform private.olo_reduce_planned_coating(v_company, j.id, format(''%s: %s rejected before coating.'', c.containment_number, private.olo_fmt_kg(private.olo_rejected_before_coating_kg(v_company, j.id))));\n'
      '    end if;\n'
      '    perform set_config(''olo.containment_release'', '''', true);'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 7,
      E'        update public.containment_results set released_lot_id = v_child where containment_id = c.id and result = v_result and released_lot_id is null;\n      end if;\n    end loop;',
      E'        -- Rejected material in two places becomes two lots: each takes the results that fit its weight.\n'
      '        update public.containment_results set released_lot_id = v_child where id in (select fits.id from (\n'
      '          select r.id, sum(r.quantity_kg) over (order by r.recorded_at, r.id) running_kg from public.containment_results r\n'
      '          where r.containment_id = c.id and r.result = v_result and r.released_lot_id is null) fits where fits.running_kg <= v_kg + 0.0005);\n'
      '      end if;\n'
      '    end loop;\n'
      '    -- A result that covers two lots stays with the last one; no result may be released twice.\n'
      '    if c.inspection_mode = ''full_inspection'' then\n'
      '      update public.containment_results set released_lot_id = v_child where containment_id = c.id and result = ''rejected'' and released_lot_id is null;\n'
      '    end if;'),
    ('private.olo_containment_command_b2__release(text,jsonb)', 8, '''plan_results_required'', v_plan and v_acc > 0)',
      '''plan_results_required'', v_plan and v_acc > 0, ''final_qc_after_coating'', v_coated and v_acc > 0)'),
    ('private.olo_containment_command_b2__get(text,jsonb)', 1, '''can_record'', v_role in',
      E'''qc_after_coating'', private.olo_job_qc_after_finishing(v_company, j.id),\n'
      '      ''rejection_sources'', (select coalesce(jsonb_agg(jsonb_build_object(''source'', s.source, ''received_on'', s.received_on, ''room_kg'', s.room_kg) order by s.seq), ''[]''::jsonb)\n'
      '        from private.olo_rejection_sources(v_company, j.id) s),\n'
      '      ''can_record'', v_role in'),
    ('private.olo_containment_command_b2__open(text,jsonb)', 1, 'private.olo_qc_dispositioned_kg(j.id)', 'private.olo_hold_decided_kg(j.id)'),
    ('private.olo_containment_command_b2__candidates(text,jsonb)', 1, 'private.olo_qc_dispositioned_kg(pj.id)', 'private.olo_hold_decided_kg(pj.id)'),
    ('private.olo_guard_contained_material()', 1, 'if new.production_job_id is null or new.status = ''cancelled'' then return new; end if;',
      E'if new.production_job_id is null or new.status = ''cancelled'' then return new; end if;\n'
      '    -- Signing off a coating receipt queues its packing. The queue entry is not packed material; starting it is still stopped below.\n'
      '    if tg_op = ''INSERT'' and new.status = ''scheduled'' and new.finishing_job_id is not null then return new; end if;'),
    ('private.olo_guard_contained_material()', 2, E'if v_number is not null then\n      raise exception ''Job output is under QC containment',
      E'if v_number is not null and private.olo_coated_release_covers(v_company, new.production_job_id, new.finishing_job_id, new.id, new.quantity_checked_kg) is not true then\n'
      '      raise exception ''Job output is under QC containment'),
    ('public.validate_quality_production_link()', 1, 'if coalesce(v_job.finishing_type,''mill_finish'') <> ''mill_finish'' then',
      E'if coalesce(v_job.finishing_type,''mill_finish'') <> ''mill_finish'' and new.finishing_job_id is null and new.status = ''rejected''\n'
      '    and (coalesce(current_setting(''olo.containment_release'', true), '''') = ''on''\n'
      '      or exists (select 1 from public.material_lots l where l.quality_inspection_id = new.id and l.kind = ''rejected'')) then\n'
      '    -- Rejected by the release of a hold before the material was coated.\n'
      '    v_source_kg := private.olo_uncoated_kg(new.company_id, new.production_job_id);\n'
      '  elsif coalesce(v_job.finishing_type,''mill_finish'') <> ''mill_finish'' then'),
    ('public.validate_finishing_transition()', 1, 'if old.status = ''planned'' and new.status not in (''sent_to_vendor'', ''in_process'', ''rejected'') then',
      E'if old.status = ''planned'' and new.status not in (''sent_to_vendor'', ''in_process'', ''rejected'')\n'
      '      and not (new.status = ''not_required'' and coalesce(current_setting(''olo.containment_release'', true), '''') = ''on'') then'),
    ('private.olo_job_qc_source_kg(uuid,uuid,numeric)', 1, 'greatest(p_produced - coalesce(',
      'greatest(p_produced - private.olo_rejected_before_coating_kg(p_company, p_job) - coalesce('),
    ('private.fs_finishing_pack_capacity(public.finishing_jobs)', 1, 'and q.finishing_job_id is null and q.profile_stock_batch_id is null and q.status in (''rejected'',''rework'')',
      E'and q.finishing_job_id is null and q.profile_stock_batch_id is null and q.status in (''rejected'',''rework'')\n'
      '      and not exists(select 1 from public.material_lots l where (l.company_id,l.quality_inspection_id)=(q.company_id,q.id) and l.kind=''rejected'')')
  ) x(fn, seq, old_text, new_text) order by fn, seq loop
    v_def := replace(pg_get_functiondef(p.fn::regprocedure), E'\r', '');
    if (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text) <> 1 then
      raise exception 'Coated hold release: step % of % was not found exactly once', p.seq, p.fn;
    end if;
    execute replace(v_def, p.old_text, p.new_text);
  end loop;
end;
$patch$;

commit;
