-- Corrective follow-up to 20261229100000_owner_decisions_28dec (already applied to hosted; left unchanged).
-- Same decisions as FS-65 and FS-84. Idempotent: where the basis is already decided, it only puts back a saved tolerance
-- that the first file replaced with 3%.
-- Additive only: the policy is written only where the company has not decided yet, so a later owner decision made in the
-- app is never overwritten (checked under a row lock). Nothing is deleted, and auto purge
-- stays off: the CA must confirm before any removal.
--
-- Decision 1 (FS-65): invoices bill ACTUAL weighed kg; the company default allowed difference is 3%.
-- Decision 6 (FS-84): business records and signed documents are kept 8 years (2922 days).
-- The decided_by / actor_id columns stay empty: this row was recorded from the owner's answer, not by a user session.
-- The company is found by name, never by creation order: this workspace is for Omalco Extrusion only, and the migration
-- does nothing if that company is not present.

do $$
declare
  v_company uuid;
  v_old_basis text;
  v_old_tolerance numeric;
  v_new_tolerance numeric;
  v_actor constant text := 'Owner (recorded from the 28 Dec 2026 answer)';
  v_reason constant text := 'Owner decision of 28 Dec 2026 (FS-65): invoices bill actual weighed kg, 3% allowed difference.';
begin
  select id into v_company from public.companies
    where name = 'Omalco Extrusion' or legal_name ilike 'Omalco Extrusion%'
    order by created_at limit 1;
  if v_company is null then
    raise notice 'owner_decisions_28dec: Omalco Extrusion company not found, nothing recorded';
    return;
  end if;

  -- Decision 1: weight basis policy. The row is created if missing, then locked, so the prior values read here are
  -- the ones replaced, even if an owner saves in the app at the same moment.
  insert into public.weight_basis_policy (company_id) values (v_company) on conflict (company_id) do nothing;
  select invoice_basis, default_tolerance_percent into v_old_basis, v_old_tolerance
    from public.weight_basis_policy where company_id = v_company for update;

  if v_old_basis is null then
    -- An explicitly saved tolerance is kept; 3% is used only where none was set.
    v_new_tolerance := coalesce(v_old_tolerance, 3);

    update public.weight_basis_policy set
      invoice_basis = 'actual_weighed',
      default_tolerance_percent = v_new_tolerance,
      decided_by = null,
      decided_by_name = v_actor,
      decided_at = now(),
      reason = v_reason
    where company_id = v_company;

    insert into public.weight_basis_events (company_id, field, old_value, new_value, reason, actor_id, actor_name)
    values (v_company, 'invoice_basis', null, 'actual_weighed', v_reason, null, v_actor);

    if v_old_tolerance is distinct from v_new_tolerance then
      insert into public.weight_basis_events (company_id, field, old_value, new_value, reason, actor_id, actor_name)
      values (v_company, 'default_tolerance_percent', v_old_tolerance::text, v_new_tolerance::text, v_reason, null, v_actor);
    end if;
  else
    -- The first file replaced a saved tolerance with 3%. Put it back from that file's own audit entry, but only while the
    -- policy is still the one it wrote: a decision saved in the app since then carries the person who made it.
    select e.old_value::numeric into v_new_tolerance
      from public.weight_basis_events e
      join public.weight_basis_policy p on p.company_id = e.company_id
      where e.company_id = v_company and e.customer_id is null and e.field = 'default_tolerance_percent'
        and e.actor_id is null and e.actor_name = v_actor and e.reason = v_reason
        and e.old_value is not null and e.new_value = '3'
        and p.decided_by is null and p.decided_by_name = v_actor and p.default_tolerance_percent = 3
      order by e.recorded_at desc limit 1;

    if v_new_tolerance is distinct from v_old_tolerance and v_new_tolerance is not null then
      update public.weight_basis_policy set default_tolerance_percent = v_new_tolerance where company_id = v_company;
      insert into public.weight_basis_events (company_id, field, old_value, new_value, reason, actor_id, actor_name)
      values (v_company, 'default_tolerance_percent', v_old_tolerance::text, v_new_tolerance::text,
        'Saved allowed difference put back after the 28 Dec 2026 entry replaced it with 3%.', null, v_actor);
    end if;
  end if;

  -- Decision 6: retention. Only seeds a row that does not exist yet.
  insert into public.data_retention_settings (company_id, soft_delete_retention_days, export_retention_days, audit_log_retention_days, auto_purge_enabled)
  values (v_company, 2922, 2922, 2922, false)
  on conflict (company_id) do nothing;
end $$;
