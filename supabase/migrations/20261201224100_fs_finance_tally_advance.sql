begin;

-- Applying an advance to an invoice changes its allocation status, not its cash voucher.
-- Compare the original hash as well as the alternate active status for earlier exports.
create function private.fs_tally_version_matches(p_exported text, p_current jsonb)
returns boolean language sql stable set search_path = '' as $$
  select p_exported = private.fs_tally_version(p_current)
    or (p_current ->> 'kind' = 'on_account' and p_current #>> '{data,status}' in ('open', 'applied')
      and p_exported = private.fs_tally_version(jsonb_set(p_current, '{data,status}',
        to_jsonb(case p_current #>> '{data,status}' when 'open' then 'applied' else 'open' end))))
$$;
revoke all on function private.fs_tally_version_matches(text, jsonb) from public, anon, authenticated;

create or replace function private.ap5_close_checklist(p_company uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v_old jsonb;
  v_end date := (p_month + interval '1 month - 1 day')::date;
  v_locked date := private.books_locked_through(p_company);
  v_items jsonb;
  v_total integer;
  v_exports text;
  r public.finance_tally_reconciliations%rowtype;
begin
  if v_end <= v_locked then
    return jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'blocking_count', 0, 'items', '[]'::jsonb,
      'fingerprint', md5('[]'), 'locked_through', v_locked, 'basis', 'This month is covered by the books lock.');
  end if;
  v_old := private.fs_close_base(p_company, p_month);
  select * into r from public.finance_tally_reconciliations where company_id = p_company and period_end = v_end
    order by recorded_at desc, id desc limit 1;
  v_exports := private.fs_tally_export_fingerprint(p_company, v_end);
  with blockers as (
    select 'einvoice' kind, 'Issued invoices missing an IRN' label, '/invoices/einvoice' href, i.id::text id,
      jsonb_build_array(i.id, i.invoice_date, i.updated_at, i.invoice_number) version
    from public.invoices i join public.einvoice_settings s on s.company_id = p_company and s.applicable
    where i.company_id = p_company and i.deleted_at is null and i.issued_at is not null and i.status not in ('draft', 'cancelled')
      and i.invoice_date between s.applicable_from and v_end
      and nullif(btrim(i.customer_snapshot ->> 'gst_number'), '') is not null
      and not exists (select 1 from public.invoice_irns x where x.company_id = p_company and x.invoice_id = i.id)
    union all
    select 'late_jobs', 'Open jobs past their planned finish', '/production/schedule', j.id::text,
      jsonb_build_array(j.id, j.status, j.planned_date, s.finish, s.version)
    from public.production_jobs j left join lateral (
      select max(planned_end_at) finish,
        jsonb_agg(jsonb_build_array(id, planned_end_at, updated_at) order by id) version
      from public.production_plan_slots where company_id = p_company and production_job_id = j.id and status in ('scheduled', 'released')
    ) s on true
    where j.company_id = p_company and j.status not in ('completed', 'cancelled')
      and coalesce((s.finish at time zone 'Asia/Kolkata')::date, j.planned_date) <= v_end
    union all
    select 'bank_debit', 'Unreconciled bank debits', '/payments/bank#bank-debits', l.id::text,
      jsonb_build_array(l.id, l.txn_date, l.amount, l.expense_payment_id, p.status)
    from public.bank_statement_lines l left join public.expense_payments p on p.company_id = p_company and p.id = l.expense_payment_id
    where l.company_id = p_company and l.direction = 'debit' and l.txn_date <= v_end
      and (l.state <> 'ignored' or l.ignored_reason = 'Debit: money paid out, not a customer receipt')
      and (l.expense_payment_id is null or p.status is distinct from 'posted')
    union all
    select 'tally_changed', 'Tally vouchers changed since export', '/invoices/tally', e.id::text,
      jsonb_build_array(e.voucher_kind, e.voucher_id, e.source_version, private.fs_tally_version(to_jsonb(x)))
    from public.tally_export_vouchers e left join private.ap4_tally_vouchers(p_company, p_month, v_end) x on x.kind = e.voucher_kind and x.id = e.voucher_id
    where e.company_id = p_company and e.status = 'exported' and e.voucher_date between p_month and v_end
      and (x.id is null or (e.source_version is not null and not private.fs_tally_version_matches(e.source_version, to_jsonb(x))))
    union all
    select 'tally_trial', 'Tally trial balance needs reconciliation', '/invoices/tally?period_end=' || v_end::text || '#tally-reconciliation', 'period',
      jsonb_build_array(v_end, r.id, v_exports, r.export_fingerprint)
    where (r.id is null or r.export_fingerprint is distinct from v_exports)
      and (v_exports <> md5('[]') or exists (select 1 from private.ap4_tally_vouchers(p_company, p_month, v_end))
        or exists (select 1 from private.fs_tally_customer_rows(p_company, v_end, '{}'::jsonb)))
    union all
    select 'tally_trial', 'Tally trial balance needs reconciliation', '/invoices/tally?period_end=' || v_end::text || '#tally-reconciliation', x.customer_id::text,
      jsonb_build_array(x.customer_id, x.ledger, x.eos, x.tally, x.state, r.id)
    from private.fs_tally_customer_rows(p_company, v_end, r.trial_balance) x where r.id is not null and x.state <> 'Matched'
  ), grouped as (
    select kind, label, href, count(*) count, jsonb_agg(version order by id) versions from blockers group by kind, label, href
  ), all_items as (
    select value item from jsonb_array_elements(v_old -> 'items')
    union all select to_jsonb(g) from grouped g
  )
  select coalesce(jsonb_agg(item order by item ->> 'kind'), '[]'), coalesce(sum((item ->> 'count')::int), 0)
  into v_items, v_total from all_items;
  return v_old || jsonb_build_object('items', v_items, 'blocking_count', v_total, 'fingerprint', md5(v_items::text));
end $$;
revoke all on function private.ap5_close_checklist(uuid, date) from public, anon, authenticated;

commit;
