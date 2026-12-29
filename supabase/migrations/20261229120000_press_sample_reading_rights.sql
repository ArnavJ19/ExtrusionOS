-- A failed press sample always said "Linked retest information could not be loaded" and never offered the retest. The page
-- reads two tables directly; both already have a row policy naming the company and the roles that may read them, but
-- 20261110100000 took the read grant away. Only the columns the page uses are opened. Samples, readings and retests are
-- still written through the command functions alone.
begin;
grant select (id, company_id, status, retest_of, retest_reason, due_at) on public.qc_sample_requirements to authenticated;
grant select (id, company_id, requirement_id, outcome) on public.qc_sample_results to authenticated;
commit;
