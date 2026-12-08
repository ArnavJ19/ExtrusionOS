-- Two retest paths are live: the linked sample retest (20261124121000, start_quality_sample_retest, used by the job
-- quality page) and the reading retest (20261202100600, record_quality_sample_retest, used by the quality workstream).
-- The job hold accepted only the second, so a passing linked retest left the job and its stock blocked for good.
-- A failed reading now clears when either path has a passing retest. Same signature and grants.
create or replace function private.fs_quality_job_hold(p_company uuid, p_job uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when exists (
      select 1 from private.fs_quality_records q join public.lab_requests l on (l.company_id,l.id) = (q.company_id,q.id)
      where (q.company_id,q.job_id,q.kind,q.outcome) = (p_company,p_job,'laboratory','fail')
      and not exists (select 1 from public.lab_requests retest where retest.company_id=p_company and retest.production_job_id=p_job
        and retest.retest_of=l.id and retest.decision='release')
    ) then 'Laboratory nonconformance or retest remains unresolved'
    when exists (
      select 1 from public.qc_sample_requirements s join public.qc_sample_results r
        on (r.company_id,r.requirement_id) = (s.company_id,s.id)
      where (s.company_id,s.production_job_id,r.outcome) = (p_company,p_job,'fail')
        and not exists (select 1 from private.fs_quality_sample_retests q
          where (q.company_id,q.requirement_id,q.reading_id) = (r.company_id,s.id,r.id))
        and not exists (select 1 from private.fs_sampling_evidence e
          where e.company_id = s.company_id and e.retest_of = coalesce(s.retest_of, s.id) and e.passed)
    ) then 'An in-process measurement failed its inspection plan'
  end
$$;
revoke all on function private.fs_quality_job_hold(uuid, uuid) from public, anon, authenticated, service_role;
