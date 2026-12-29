-- Owner decisions of 28 Dec 2026 (FABLE_SUGGESTIONS FS-65 and FS-84), recorded as data.
-- Additive only: the policy row is written only where the company has not decided yet, so a later owner decision made in
-- the app is never overwritten (the conflict update re-checks that under the row lock). Nothing is deleted, and auto purge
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
  v_old_tolerance numeric;
  v_rows integer;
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

  -- Decision 1: weight basis policy. Captures the prior tolerance so the audit trail is exact.
  select default_tolerance_percent into v_old_tolerance from public.weight_basis_policy where company_id = v_company;

  insert into public.weight_basis_policy (company_id, invoice_basis, default_tolerance_percent, decided_by, decided_by_name, decided_at, reason)
  values (v_company, 'actual_weighed', 3, null, v_actor, now(), v_reason)
  on conflict (company_id) do update set
    invoice_basis = excluded.invoice_basis,
    default_tolerance_percent = excluded.default_tolerance_percent,
    decided_by = excluded.decided_by,
    decided_by_name = excluded.decided_by_name,
    decided_at = excluded.decided_at,
    reason = excluded.reason
  where public.weight_basis_policy.invoice_basis is null;
  get diagnostics v_rows = row_count;

  if v_rows > 0 then
    insert into public.weight_basis_events (company_id, field, old_value, new_value, reason, actor_id, actor_name)
    values (v_company, 'invoice_basis', null, 'actual_weighed', v_reason, null, v_actor),
           (v_company, 'default_tolerance_percent', v_old_tolerance::text, '3', v_reason, null, v_actor);
  end if;

  -- Decision 6: retention. Only seeds a row that does not exist yet.
  insert into public.data_retention_settings (company_id, soft_delete_retention_days, export_retention_days, audit_log_retention_days, auto_purge_enabled)
  values (v_company, 2922, 2922, 2922, false)
  on conflict (company_id) do nothing;
end $$;
