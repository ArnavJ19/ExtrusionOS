begin;

-- Resolve the same session claims once per statement instead of once per row.
alter policy payments_finance_read on public.payments using (
  company_id = (select public.get_current_user_company_id())
  and (select public.get_current_user_role()) in ('owner', 'admin', 'accounts')
);

alter policy expense_ledger_finance_read on public.expense_ledger using (
  company_id = (select private.get_current_user_company_id())
  and (select private.get_current_user_role()) in ('owner', 'admin', 'accounts')
);

alter policy expense_payments_finance_read on public.expense_payments using (
  company_id = (select private.get_current_user_company_id())
  and (select private.get_current_user_role()) in ('owner', 'admin', 'accounts')
);

commit;
