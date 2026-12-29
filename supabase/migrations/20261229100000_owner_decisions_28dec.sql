-- Owner decisions of 28 Dec 2026 (FABLE_SUGGESTIONS FS-65 and FS-84), recorded as data.
-- Additive only: each insert runs only where the company has not decided yet, so a later owner decision made in the
-- app is never overwritten. Nothing is deleted, and auto purge stays off: the CA must confirm before any removal.
--
-- Decision 1 (FS-65): invoices bill ACTUAL weighed kg; the company default allowed difference is 3%.
-- Decision 6 (FS-84): business records and signed documents are kept 8 years (2922 days).
-- The decided_by / actor_id columns stay empty: this row was recorded from the owner's answer, not by a user session.

do $$
declare
  v_company uuid;
  v_reason constant text := 'Owner decision of 28 Dec 2026 (FS-65): invoices bill actual weighed kg, 3% allowed difference.';
begin
  select id into v_company from public.companies order by created_at limit 1;
  if v_company is null then
    raise notice 'owner_decisions_28dec: no company row, nothing recorded';
    return;
  end if;

  -- Decision 1: weight basis policy.
  if not exists (select 1 from public.weight_basis_policy where company_id = v_company and invoice_basis is not null) then
    insert into public.weight_basis_policy (company_id, invoice_basis, default_tolerance_percent, decided_by, decided_by_name, decided_at, reason)
    values (v_company, 'actual_weighed', 3, null, 'Owner (recorded from the 28 Dec 2026 answer)', now(), v_reason)
    on conflict (company_id) do update set invoice_basis = excluded.invoice_basis,
      default_tolerance_percent = excluded.default_tolerance_percent, decided_by_name = excluded.decided_by_name,
      decided_at = excluded.decided_at, reason = excluded.reason;

    insert into public.weight_basis_events (company_id, field, old_value, new_value, reason, actor_id, actor_name)
    values (v_company, 'invoice_basis', null, 'actual_weighed', v_reason, null, 'Owner (recorded from the 28 Dec 2026 answer)'),
           (v_company, 'default_tolerance_percent', null, '3', v_reason, null, 'Owner (recorded from the 28 Dec 2026 answer)');
  end if;

  -- Decision 6: retention. Only seeds a row that does not exist yet.
  insert into public.data_retention_settings (company_id, soft_delete_retention_days, export_retention_days, audit_log_retention_days, auto_purge_enabled)
  values (v_company, 2922, 2922, 2922, false)
  on conflict (company_id) do nothing;
end $$;
