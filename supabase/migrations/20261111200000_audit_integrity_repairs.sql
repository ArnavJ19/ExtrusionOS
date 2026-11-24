-- Correct the November audit mass, receipt, stock and invitation invariants.
begin;
set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.complete_production_job_atomic(p_job_id uuid, p_actual_weight_kg numeric, p_actual_pieces integer, p_actual_meters numeric, p_scrap_weight_kg numeric, p_remarks text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_company_id uuid := private.get_current_user_company_id();
  v_job record;
  v_actual_meters numeric;
  v_linked_billet_count integer := 0;
  v_input_weight_kg numeric := 0;
  v_existing_scrap_kg numeric := 0;
  v_accounted_weight_kg numeric := 0;
  v_tolerance_kg numeric := 0;
  v_has_allocation_requirement boolean := false;
begin
  if v_company_id is null or auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if private.get_current_user_role() not in (
    'owner', 'admin', 'factory_manager', 'production_manager', 'production'
  ) then
    raise exception 'Permission denied for production completion' using errcode = '42501';
  end if;

  select id, company_id, order_id, profile_id, die_id, status, pieces,
    length_per_piece_m, job_number, required_billet_count
  into v_job
  from public.production_jobs
  where id = p_job_id and company_id = v_company_id
  for update;
  if not found then
    raise exception 'Production job not found for this company';
  end if;
  if v_job.status <> 'in_progress' then
    raise exception 'Start the production job before recording final output';
  end if;
  if coalesce(p_actual_weight_kg, 0) <= 0 then
    raise exception 'Actual output weight must be greater than zero';
  end if;
  if coalesce(p_actual_pieces, 0) < 0 then
    raise exception 'Actual pieces cannot be negative';
  end if;
  if coalesce(v_job.pieces, 0) > 0 and coalesce(p_actual_pieces, 0) <= 0 then
    raise exception 'Actual pieces are required for a piece-planned production job';
  end if;
  if coalesce(p_scrap_weight_kg, 0) < 0 then
    raise exception 'Scrap weight cannot be negative';
  end if;

  perform 1
  from public.foundry_billets
  where company_id = v_company_id
    and production_job_id = p_job_id
    and status in ('issued', 'consumed')
  for update;

  select count(*), coalesce(sum(coalesce(measured_weight_kg, weight_kg)), 0)
  into v_linked_billet_count, v_input_weight_kg
  from public.foundry_billets
  where company_id = v_company_id
    and production_job_id = p_job_id
    and status in ('issued', 'consumed');

  select exists (
    select 1
    from public.order_billet_requirements requirement
    where requirement.company_id = v_company_id
      and requirement.order_id = v_job.order_id
      and requirement.profile_id = v_job.profile_id
      and requirement.billets_required > 0
      and requirement.status <> 'cancelled'
  ) into v_has_allocation_requirement;

  if v_linked_billet_count = 0 then
    if coalesce(v_job.required_billet_count, 0) > 0 or v_has_allocation_requirement then
      raise exception 'Physically issue the required billets to this production job before completion'
        using errcode = '23514';
    end if;
    -- EXOS-AUD-014: output without metal input needs an audited manager exception.
    if not exists (select 1 from public.production_input_exceptions exception_record
      where exception_record.company_id = v_company_id and exception_record.production_job_id = p_job_id) then
      raise exception 'Link the billets used by this job, or have a manager record an input exception, before completing it'
        using errcode = '23514';
    end if;
  else
    if exists (
      select 1
      from public.scrap_records
      where company_id = v_company_id
        and production_job_id = p_job_id
        and weight_kg < 0
    ) then
      raise exception 'Production scrap records cannot contain negative weight'
        using errcode = '23514';
    end if;
    select coalesce(sum(weight_kg), 0)
    into v_existing_scrap_kg
    from public.scrap_records
    where company_id = v_company_id
      and production_job_id = p_job_id;

    v_accounted_weight_kg := round((
      p_actual_weight_kg + v_existing_scrap_kg + coalesce(p_scrap_weight_kg, 0)
    )::numeric, 3);
    v_tolerance_kg := greatest(0.5, round((v_input_weight_kg * 0.01)::numeric, 3));

    if abs(v_input_weight_kg - v_accounted_weight_kg) > v_tolerance_kg then
      raise exception 'Billet mass balance failed: linked input % kg, accounted output and scrap % kg, tolerance % kg',
        v_input_weight_kg, v_accounted_weight_kg, v_tolerance_kg
        using errcode = '23514';
    end if;
  end if;

  v_actual_meters := coalesce(
    p_actual_meters,
    case
      when coalesce(p_actual_pieces, 0) > 0 and coalesce(v_job.length_per_piece_m, 0) > 0
        then p_actual_pieces * v_job.length_per_piece_m
      else 0
    end
  );
  if v_actual_meters < 0 then
    raise exception 'Actual metres cannot be negative';
  end if;

  update public.production_jobs
  set actual_quantity_kg = p_actual_weight_kg,
      actual_pieces = coalesce(p_actual_pieces, 0),
      actual_meters = v_actual_meters,
      status = 'completed',
      remarks = case
        when coalesce(btrim(p_remarks), '') = '' then remarks
        when coalesce(btrim(remarks), '') = '' then btrim(p_remarks)
        else concat(remarks, E'\nCompletion: ', btrim(p_remarks))
      end,
      updated_at = now()
  where id = p_job_id and company_id = v_company_id;

  if coalesce(p_scrap_weight_kg, 0) > 0 then
    insert into public.scrap_records(
      company_id, order_id, production_job_id, profile_id, die_id,
      scrap_type, weight_kg, reason, recorded_date, recorded_by, notes
    ) values (
      v_company_id, v_job.order_id, v_job.id, v_job.profile_id, v_job.die_id,
      'process_scrap', p_scrap_weight_kg, 'Production completion loss',
      current_date, auth.uid(),
      concat('Recorded while completing ', coalesce(v_job.job_number, v_job.id::text))
    );
  end if;

  return p_job_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_production_completion_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_auth private.production_completion_authorizations%rowtype;
  v_correction private.production_output_correction_authorizations%rowtype;
  v_input numeric := 0;
  v_scrap numeric := 0;
  v_tol numeric := 0.5;
begin
  if tg_op = 'DELETE' then
    if old.status = 'completed' then raise exception 'Completed production evidence cannot be deleted'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status = 'completed' then raise exception 'Use the audited production completion workflow'; end if;
    return new;
  end if;

  if old.status = 'completed' then
    select * into v_correction from private.production_output_correction_authorizations
    where transaction_id = txid_current() and job_id = old.id and company_id = old.company_id and actor_id = auth.uid()
    for update;
    if not found then
      if new.status is distinct from old.status
        or (to_jsonb(new) - array['remarks','updated_at']) is distinct from (to_jsonb(old) - array['remarks','updated_at']) then
        raise exception 'Completed production job evidence is immutable outside the audited correction workflow';
      end if;
      return new;
    end if;
    if new.status is distinct from 'completed'
      or new.actual_quantity_kg is distinct from v_correction.expected_weight_kg
      or new.actual_pieces is distinct from v_correction.expected_pieces
      or new.actual_meters is distinct from v_correction.expected_meters
      or (to_jsonb(new) - array['actual_quantity_kg','actual_pieces','actual_meters','updated_at'])
        is distinct from (to_jsonb(old) - array['actual_quantity_kg','actual_pieces','actual_meters','updated_at']) then
      raise exception 'Correction is limited to audited completed output fields';
    end if;
    perform 1 from public.finishing_jobs where company_id = old.company_id and production_job_id = old.id for update;
    perform 1 from public.quality_inspections where company_id = old.company_id and production_job_id = old.id for update;
    perform 1 from public.packaging_jobs where company_id = old.company_id and production_job_id = old.id for update;
    if exists (select 1 from public.quality_inspections where company_id = old.company_id and production_job_id = old.id and status <> 'pending')
      or exists (select 1 from public.finishing_jobs where company_id = old.company_id and production_job_id = old.id and status not in ('planned','not_required'))
      or exists (select 1 from public.packaging_jobs where company_id = old.company_id and production_job_id = old.id and status <> 'scheduled')
      or exists (select 1 from public.packaging_material_movements movement join public.packaging_jobs package on package.id = movement.packaging_job_id
        where movement.company_id = old.company_id and package.production_job_id = old.id)
      or exists (select 1 from public.packing_list_items where company_id = old.company_id and source_line_id = old.id) then
      raise exception 'Completed output cannot be corrected after downstream QC, finishing, packaging, or dispatch evidence exists';
    end if;
    if exists (select 1 from public.quality_inspections where company_id = old.company_id and production_job_id = old.id
      and status = 'pending' and quantity_checked_kg > new.actual_quantity_kg + 0.001) then
      raise exception 'Corrected output is below the quantity already assigned to pending QC';
    end if;
    select coalesce(sum(coalesce(measured_weight_kg, weight_kg)), 0) into v_input from public.foundry_billets
    where company_id = old.company_id and production_job_id = old.id and status in ('issued','consumed');
    select coalesce(sum(weight_kg), 0) into v_scrap from public.scrap_records
    where company_id = old.company_id and production_job_id = old.id;
    v_tol := greatest(0.5, round((v_input * 0.01)::numeric, 3));
    if v_input > 0 and abs(v_input - round((new.actual_quantity_kg + v_scrap)::numeric, 3)) > v_tol then
      raise exception 'Corrected output would violate billet mass balance';
    end if;
    insert into public.production_output_corrections(company_id, production_job_id, changed_by, reason,
      prior_weight_kg, prior_pieces, prior_meters, corrected_weight_kg, corrected_pieces, corrected_meters)
    values (old.company_id, old.id, auth.uid(), v_correction.reason, old.actual_quantity_kg, old.actual_pieces,
      old.actual_meters, new.actual_quantity_kg, new.actual_pieces, new.actual_meters);
    update public.finishing_jobs set input_weight_kg = new.actual_quantity_kg, updated_at = now()
    where company_id = old.company_id and production_job_id = old.id and status = 'planned';
    update public.quality_inspections set quantity_checked_kg = new.actual_quantity_kg, updated_at = now()
    where company_id = old.company_id and production_job_id = old.id and status = 'pending'
      and abs(quantity_checked_kg - old.actual_quantity_kg) <= 0.001;
    update public.packaging_jobs set profile_weight_kg = new.actual_quantity_kg,
      pieces = new.actual_pieces, profile_length_m = new.actual_meters, updated_at = now()
    where company_id = old.company_id and production_job_id = old.id and status = 'scheduled';
    return new;
  end if;

  if new.status = 'completed' then
    select * into v_auth from private.production_completion_authorizations
    where transaction_id = txid_current() and job_id = new.id and company_id = new.company_id and actor_id = auth.uid()
    for update;
    if not found or new.actual_quantity_kg is distinct from v_auth.expected_weight_kg
      or new.actual_pieces is distinct from v_auth.expected_pieces
      or new.actual_meters is distinct from v_auth.expected_meters then
      raise exception 'Only the validated completion workflow can record final production output' using errcode = '42501';
    end if;
    select coalesce(sum(coalesce(measured_weight_kg, weight_kg)), 0) into v_input from public.foundry_billets
    where company_id = new.company_id and production_job_id = new.id and status in ('issued','consumed');
    select coalesce(sum(weight_kg), 0) into v_scrap from public.scrap_records
    where company_id = new.company_id and production_job_id = new.id;
    v_tol := greatest(0.5, round((v_input * 0.01)::numeric, 3));
    if v_input > 0 and abs(v_input - round((new.actual_quantity_kg + v_scrap + v_auth.expected_scrap_kg)::numeric, 3)) > v_tol then
      raise exception 'Billet mass balance failed: linked input % kg, accounted output and scrap % kg, tolerance % kg',
        v_input, new.actual_quantity_kg + v_scrap + v_auth.expected_scrap_kg, v_tol using errcode = '23514';
    end if;
  end if;
  return new;
end;
$function$;

create or replace function public.link_billets_to_production_job()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if new.status = 'completed'
     and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    if coalesce(new.actual_quantity_kg, 0) <= 0 then
      raise exception 'Capture actual production output before completing the job'
        using errcode = '23514';
    end if;

    update public.foundry_billets
    set status = 'consumed', updated_at = now()
    where company_id = new.company_id
      and production_job_id = new.id
      and status = 'issued';

    if coalesce(new.finishing_type, 'mill_finish') = 'mill_finish' then
      insert into public.packaging_jobs(
        company_id, packaging_number, order_id, production_job_id,
        scheduled_date, pieces, profile_weight_kg, profile_length_m,
        status, notes, created_by
      )
      select
        new.company_id,
        concat('PKG-', to_char(current_date, 'YYYY'), '-', substring(new.id::text, 1, 8)),
        new.order_id,
        new.id,
        current_date,
        coalesce(nullif(new.actual_pieces, 0), new.pieces, 0),
        new.actual_quantity_kg,
        coalesce(nullif(new.actual_meters, 0), coalesce(new.length_per_piece_m, 0) * coalesce(nullif(new.actual_pieces, 0), new.pieces, 0)),
        'scheduled',
        'Mill-finish output queued after extrusion. Complete QC release and issue packaging materials.',
        auth.uid()
      where not exists (
        select 1 from public.packaging_jobs existing
        where existing.company_id = new.company_id
          and existing.production_job_id = new.id
      )
      on conflict (company_id, packaging_number) do nothing;
    else
      insert into public.finishing_jobs(
        company_id, order_id, production_job_id, finishing_type,
        planned_date, input_weight_kg, output_weight_kg,
        rejection_weight_kg, status, remarks
      )
      select
        new.company_id,
        new.order_id,
        new.id,
        new.finishing_type,
        current_date,
        new.actual_quantity_kg,
        0,
        0,
        'planned',
        'Auto-created after extrusion. Record send, receipt, accepted output, and finishing QC.'
      where not exists (
        select 1 from public.finishing_jobs existing
        where existing.company_id = new.company_id
          and existing.production_job_id = new.id
          and existing.status <> 'rejected'
      );
    end if;

    perform private.advance_order_stage(
      new.company_id,
      new.order_id,
      'extruded',
      concat('Production job ', coalesce(new.job_number, new.id::text), ' completed with ', new.actual_quantity_kg, ' kg actual output; route ', coalesce(new.finishing_type, 'mill_finish'), '.')
    );
  end if;
  return new;
end;
$$;

create or replace function private.record_foundry_cast_result(p_batch_id uuid, p_good_count integer, p_measured_good_kg numeric, p_dross_kg numeric, p_reject_reason text)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_company_id uuid := private.get_current_user_company_id();
  v_role text := private.get_current_user_role();
  v_batch public.foundry_batches%rowtype;
  v_rejected integer;
  v_theoretical numeric;
  v_lot uuid;
  v_id uuid;
  v_charged numeric;
begin
  if v_company_id is null or auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if v_role not in ('owner','admin','factory_manager','production_manager','production') then
    raise exception 'Permission denied to record a cast result' using errcode = '42501';
  end if;
  select * into v_batch from public.foundry_batches where id = p_batch_id and company_id = v_company_id for update;
  if not found then raise exception 'Foundry batch not found for this company' using errcode = '23514'; end if;
  if v_batch.status not in ('cast','homogenizing') then
    raise exception 'A cast result is recorded after casting and before release (batch is %)', v_batch.status using errcode = '23514';
  end if;
  if exists (select 1 from public.foundry_cast_results r where r.foundry_batch_id = p_batch_id) then
    raise exception 'The cast result of this batch is already recorded' using errcode = '23514';
  end if;
  if p_good_count is null or p_good_count < 0 or p_good_count > v_batch.billet_count then
    raise exception 'Good billet count must be between 0 and the planned % billets', v_batch.billet_count using errcode = '23514';
  end if;
  if coalesce(p_measured_good_kg, 0) < 0 or (p_good_count > 0 and coalesce(p_measured_good_kg, 0) <= 0) then
    raise exception 'Give the measured weight of the good billets' using errcode = '23514';
  end if;
  v_rejected := v_batch.billet_count - p_good_count;
  if v_rejected > 0 and length(btrim(coalesce(p_reject_reason, ''))) < 5 then
    raise exception 'Give the reason for the % rejected billet(s)', v_rejected using errcode = '23514';
  end if;
  if exists (select 1 from public.foundry_billets b where b.foundry_batch_id = p_batch_id and b.source_type = 'in_house'
      and b.billet_number > p_good_count and (b.status not in ('planned','cast') or b.order_id is not null or b.production_job_id is not null)) then
    raise exception 'Billets above the good count are already allocated or issued; reject them individually instead' using errcode = '23514';
  end if;
  v_theoretical := round(coalesce(v_batch.billet_weight_density_kg, 0) * p_good_count, 3);
  if p_good_count > 0 and abs(p_measured_good_kg - v_theoretical) > greatest(v_theoretical * 0.15, 1) then
    raise exception 'Measured good weight % kg is more than 15%% away from the theoretical % kg; re-weigh before recording', p_measured_good_kg, v_theoretical
      using errcode = '23514';
  end if;

  v_charged := coalesce(v_batch.scrap_aluminium_kg, 0) + coalesce(v_batch.external_aluminium_kg, 0);
  if v_charged <= 0 or p_measured_good_kg is null
    or p_measured_good_kg::text in ('NaN','Infinity','-Infinity')
    or coalesce(p_dross_kg, 0)::text in ('NaN','Infinity','-Infinity')
    or coalesce(p_dross_kg, 0) < 0
    or (p_good_count = 0 and p_measured_good_kg <> 0)
    or round(p_measured_good_kg + coalesce(p_dross_kg, 0)
      + coalesce(v_batch.billet_weight_density_kg, 0) * v_rejected, 3) > round(v_charged, 3) then
    raise exception 'Cast mass balance failed: good billets, rejects and dross must not exceed charged metal'
      using errcode = '23514';
  end if;

  update public.foundry_billets set status = 'scrap', rejected_reason = btrim(p_reject_reason), updated_at = now()
  where foundry_batch_id = p_batch_id and company_id = v_company_id and source_type = 'in_house'
    and billet_number > p_good_count and status in ('planned','cast');
  if p_good_count > 0 then
    update public.foundry_billets set measured_weight_kg = round(p_measured_good_kg / p_good_count, 3), updated_at = now()
    where foundry_batch_id = p_batch_id and company_id = v_company_id and source_type = 'in_house'
      and billet_number <= p_good_count and status <> 'cancelled';
  end if;
  if v_rejected > 0 then
    insert into public.foundry_aluminium_scrap(company_id, scrap_number, scrap_source, weight_kg, available_weight_kg, scrap_quality, status,
      received_date, origin_reference, created_by, alloy, scrap_category)
    values (v_company_id, private.next_business_number_locked('public.foundry_aluminium_scrap'::regclass, 'scrap_number', v_company_id, 'SCR', current_date),
      'in_house', round(coalesce(v_batch.billet_weight_density_kg, 0) * v_rejected, 3), round(coalesce(v_batch.billet_weight_density_kg, 0) * v_rejected, 3),
      'clean', 'available', current_date, concat('Casting rejects from batch ', v_batch.batch_number), auth.uid(), v_batch.alloy, 'casting_reject')
    returning id into v_lot;
  end if;
  v_charged := coalesce(v_batch.scrap_aluminium_kg, 0) + coalesce(v_batch.external_aluminium_kg, 0);
  insert into public.foundry_cast_results(company_id, foundry_batch_id, planned_billet_count, good_billet_count, rejected_billet_count,
    measured_good_weight_kg, theoretical_good_weight_kg, dross_kg, charged_kg, melt_loss_kg, reject_reason, reject_scrap_lot_id, recorded_by)
  values (v_company_id, p_batch_id, v_batch.billet_count, p_good_count, v_rejected, coalesce(p_measured_good_kg, 0), v_theoretical,
    coalesce(p_dross_kg, 0), nullif(v_charged, 0),
    case when v_charged > 0 then round(v_charged - coalesce(p_measured_good_kg, 0) - coalesce(p_dross_kg, 0) - coalesce(v_batch.billet_weight_density_kg, 0) * v_rejected, 3) end,
    nullif(btrim(coalesce(p_reject_reason, '')), ''), v_lot, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function private.valid_chemistry_composition(p jsonb)
returns boolean language plpgsql immutable set search_path = pg_catalog as $$
declare e record; total numeric := 0;
begin
  if p is null or jsonb_typeof(p) <> 'object' or p = '{}'::jsonb then return false; end if;
  for e in select * from jsonb_each(p) loop
    if jsonb_typeof(e.value) <> 'number' then return false; end if;
    if e.value::text::numeric < 0 or e.value::text::numeric > 100 then return false; end if;
    total := total + e.value::text::numeric;
  end loop;
  return total > 0 and total <= 100;
end;
$$;
revoke all on function private.valid_chemistry_composition(jsonb) from public, anon, authenticated;
-- NOT VALID retains historic evidence, while every new record and approval is checked.
alter table public.foundry_chemistry_tests add constraint chemistry_composition_possible
  check (private.valid_chemistry_composition(composition)) not valid;

create or replace function private.guard_foundry_batch_release()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if new.status in ('ready','issued') and old.status not in ('ready','issued') then
    if not exists (select 1 from public.foundry_cast_results r where r.foundry_batch_id = new.id) then
      raise exception 'Record the cast result (good billets, measured weight, rejects) before releasing the batch' using errcode = '23514';
    end if;
    if not exists (select 1 from public.foundry_chemistry_tests t where t.foundry_batch_id = new.id and t.result = 'pass'
        and t.approved_at is not null and private.valid_chemistry_composition(t.composition)
        and t.tested_at = (select max(t2.tested_at) from public.foundry_chemistry_tests t2 where t2.foundry_batch_id = new.id)) then
      raise exception 'The latest chemistry test of this batch must be an approved pass before release' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create or replace function private.ap3_bank_import(p_company uuid, p_actor uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  v_stmt uuid; v_fp text := p ->> 'file_fingerprint'; v_profile uuid; r jsonb; v_date date; v_credit numeric; v_debit numeric; v_dir text; v_amount numeric; v_line uuid;
  v_new integer := 0; v_dup integer := 0; v_credits integer := 0; v_errors jsonb := '[]'::jsonb; v_no integer; v_narr text; v_ref text; v_class text;
  v_exact integer := 0; v_likely integer := 0; v_unknown integer := 0; v_min date; v_max date; v_existing uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('bank-import:' || p_company::text, 0));
  if coalesce(v_fp, '') !~ '^[0-9a-f]{32,64}$' then raise exception 'AP: The file fingerprint is missing.'; end if;
  if jsonb_typeof(p -> 'rows') <> 'array' or jsonb_array_length(p -> 'rows') not between 1 and 3000 then raise exception 'AP: A statement must have 1 to 3,000 rows.'; end if;
  select id into v_existing from public.bank_statements where company_id = p_company and file_fingerprint = v_fp;
  if v_existing is not null then return jsonb_build_object('statement_id', v_existing, 'already_imported', true); end if;
  if p ? 'profile' and jsonb_typeof(p -> 'profile') = 'object' then
    insert into public.bank_format_profiles(company_id, name, header_signature, mapping, date_format, created_by)
      values (p_company, private.ap_text(p -> 'profile' ->> 'name', 'Format name', 3, 80), p -> 'profile' ->> 'header_signature', p -> 'profile' -> 'mapping',
        p -> 'profile' ->> 'date_format', p_actor)
      on conflict (company_id, header_signature) do update set name = excluded.name, mapping = excluded.mapping, date_format = excluded.date_format, updated_at = clock_timestamp()
      returning id into v_profile;
  end if;
  insert into public.bank_statements(company_id, profile_id, source_name, file_fingerprint, account_label, imported_by)
    values (p_company, v_profile, private.ap_text(p ->> 'source_name', 'File name', 1, 200), v_fp, nullif(left(btrim(coalesce(p ->> 'account_label', '')), 80), ''), p_actor)
    returning id into v_stmt;
  for r in select value from jsonb_array_elements(p -> 'rows') loop
    v_no := coalesce((r ->> 'line_no')::integer, 0);
    begin
      v_date := (r ->> 'txn_date')::date;
      v_credit := nullif(r ->> 'credit', '')::numeric; v_debit := nullif(r ->> 'debit', '')::numeric;
    exception when others then
      v_errors := v_errors || jsonb_build_object('line_no', v_no, 'error', 'Unreadable date or amount'); continue;
    end;
    v_narr := left(btrim(coalesce(r ->> 'narration', '')), 500); v_ref := nullif(left(btrim(coalesce(r ->> 'reference', '')), 80), '');
    if v_date is null or v_date < date '2000-01-01' or v_date > private.ist_today() + 1 then v_errors := v_errors || jsonb_build_object('line_no', v_no, 'error', 'Date is missing or out of range'); continue; end if;
    if (coalesce(v_credit, 0) > 0) = (coalesce(v_debit, 0) > 0) then v_errors := v_errors || jsonb_build_object('line_no', v_no, 'error', 'Needs exactly one of credit or debit'); continue; end if;
    if v_narr = '' then v_errors := v_errors || jsonb_build_object('line_no', v_no, 'error', 'Narration is empty'); continue; end if;
    v_dir := case when coalesce(v_credit, 0) > 0 then 'credit' else 'debit' end;
    v_amount := round(case when v_dir = 'credit' then v_credit else v_debit end, 2);
    if v_amount > 999999999999.99 then v_errors := v_errors || jsonb_build_object('line_no', v_no, 'error', 'Amount is too large'); continue; end if;
    v_line := null;
    insert into public.bank_statement_lines(company_id, statement_id, line_no, txn_date, narration, reference, direction, amount, dedupe_key, remitter, state, ignored_reason)
      values (p_company, v_stmt, greatest(v_no, 1), v_date, v_narr, v_ref, v_dir, v_amount,
        md5(v_date::text || '|' || v_dir || '|' || v_amount::text || '|' || case when v_ref is not null then lower(v_ref) else v_fp || ':' || v_no::text end), private.ap3_remitter(v_narr),
        case when v_dir = 'debit' then 'ignored' else 'unmatched' end, case when v_dir = 'debit' then 'Debit: money paid out, not a customer receipt' end)
      on conflict (company_id, dedupe_key) do nothing returning id into v_line;
    if v_line is null then v_dup := v_dup + 1; continue; end if;
    v_new := v_new + 1;
    v_min := least(coalesce(v_min, v_date), v_date); v_max := greatest(coalesce(v_max, v_date), v_date);
    if v_dir = 'credit' then
      v_credits := v_credits + 1;
      v_class := private.ap3_bank_match_line(p_company, v_line, null);
      if v_class = 'exact' then v_exact := v_exact + 1; elsif v_class = 'likely' then v_likely := v_likely + 1; else v_unknown := v_unknown + 1; end if;
    end if;
  end loop;
  update public.bank_statements set line_count = jsonb_array_length(p -> 'rows'), new_lines = v_new, duplicate_lines = v_dup, credit_lines = v_credits,
    period_from = v_min, period_to = v_max where id = v_stmt;
  return jsonb_build_object('statement_id', v_stmt, 'already_imported', false, 'rows', jsonb_array_length(p -> 'rows'), 'new_lines', v_new, 'duplicates', v_dup,
    'credits', v_credits, 'exact', v_exact, 'likely', v_likely, 'unknown', v_unknown, 'errors', v_errors);
end;
$$;

create or replace function public.sync_packaging_purchase_inventory_and_expense()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_material_code text;
  v_material_name text;
  v_material_type text;
  v_material_unit text;
  v_item_id uuid;
  v_expense_id uuid;
  v_base numeric(14,2);
  v_total numeric(14,2);
  v_payment_status text;
begin
  if pg_trigger_depth() > 1 then return coalesce(new, old); end if;

  if tg_op = 'DELETE' then
    update public.packaging_materials set current_stock = current_stock - old.quantity, updated_at = now()
      where id = old.material_id and company_id = old.company_id and current_stock >= old.quantity;
    if not found then raise exception 'Cannot reverse packaging already consumed' using errcode = '23514'; end if;
    perform private.retire_source_expense(old.company_id, old.expense_ledger_id, true, 'deleted');
    perform private.post_source_inventory_change(old.company_id, old.inventory_item_id, old.quantity, old.rate,
      old.inventory_item_id, 0, old.rate, coalesce(old.unit, 'meter'), 'packaging_material_purchases', old.id,
      private.business_today(), 'purchase_in', 'Packaging material purchase deleted');
    return old;
  end if;

  if tg_op = 'UPDATE' and new.material_id <> old.material_id then
    raise exception 'Material cannot be changed for an existing purchase record. Create a new purchase entry instead.';
  end if;
  select material_code, material_name, material_type, unit
    into v_material_code, v_material_name, v_material_type, v_material_unit
  from public.packaging_materials where id = new.material_id and company_id = new.company_id;
  if not found then raise exception 'Packaging material not found for this company'; end if;

  if coalesce(new.unit, v_material_unit) is distinct from v_material_unit then
    raise exception 'Packaging purchase unit must match the material unit' using errcode = '23514';
  end if;
  update public.packaging_materials
    set current_stock = current_stock + new.quantity - case when tg_op = 'UPDATE' then old.quantity else 0 end, updated_at = now()
    where id = new.material_id and company_id = new.company_id
      and current_stock + new.quantity - case when tg_op = 'UPDATE' then old.quantity else 0 end >= 0;
  if not found then raise exception 'Cannot reverse packaging already consumed' using errcode = '23514'; end if;

  v_item_id := public.ensure_inventory_item_for_expense_source(new.company_id,
    concat('PKG-', upper(regexp_replace(coalesce(v_material_code, 'MAT'), '[^a-zA-Z0-9]+', '-', 'g'))),
    concat('Packaging Material ', coalesce(v_material_name, '')), 'packing_material', coalesce(new.unit, v_material_unit, 'meter'));
  perform private.post_source_inventory_change(new.company_id,
    case when tg_op = 'UPDATE' then old.inventory_item_id end, case when tg_op = 'UPDATE' then old.quantity else 0 end,
    case when tg_op = 'UPDATE' then old.rate else 0 end, v_item_id, new.quantity, new.rate,
    coalesce(new.unit, v_material_unit, 'meter'), 'packaging_material_purchases', new.id,
    case when tg_op = 'INSERT' then coalesce(new.received_date, private.business_today()) else private.business_today() end,
    'purchase_in', case when tg_op = 'INSERT' then 'Packaging material purchase' else 'Packaging material purchase updated' end);

  v_base := case when coalesce(new.rate, 0) > 0 and coalesce(new.quantity, 0) > 0
    then round(new.quantity * new.rate, 2) else coalesce(new.base_amount, 0) end;
  v_total := round(v_base + coalesce(new.tax_amount, 0) + coalesce(new.freight_amount, 0) - coalesce(new.discount_amount, 0), 2);

  if v_total <= 0 then
    perform private.retire_source_expense(new.company_id, new.expense_ledger_id, false, 'set to zero');
    v_expense_id := new.expense_ledger_id;
  else
    v_expense_id := public.upsert_source_expense_v2(new.company_id, 'packaging', 'material_purchase',
      'packaging_material_purchases', new.id, new.purchase_number, 'packaging_material', coalesce(v_material_type, 'other'),
      new.vendor_id, concat('Packaging material purchase: ', coalesce(v_material_name, v_material_code, 'Material')),
      new.quantity, coalesce(new.unit, v_material_unit, 'meter'), coalesce(new.rate, 0), v_base, coalesce(new.tax_amount, 0),
      coalesce(new.freight_amount, 0), coalesce(new.discount_amount, 0), v_total, null, new.payment_method,
      new.invoice_number, new.invoice_date, new.due_date, v_item_id, null);
  end if;
  select payment_status into v_payment_status from public.expense_ledger where id = v_expense_id and company_id = new.company_id;

  update public.packaging_material_purchases
  set base_amount = v_base, total_amount = v_total, inventory_item_id = v_item_id, expense_ledger_id = v_expense_id,
      payment_status = coalesce(v_payment_status, payment_status), updated_at = now()
  where id = new.id and company_id = new.company_id
    and (base_amount, total_amount, inventory_item_id, expense_ledger_id, payment_status)
      is distinct from (v_base, v_total, v_item_id, v_expense_id, coalesce(v_payment_status, payment_status));
  return new;
end;
$$;

-- Omalco users enter through administrator invitations, never company bootstrap.
revoke all on function public.onboard_company_atomic(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.onboard_company_atomic(jsonb, jsonb) from public, anon, authenticated;
commit;

