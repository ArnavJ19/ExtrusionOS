-- AUD-001: restore canonical audit evidence for foundry chemistry.
--
-- 20261116091000 wrote 'foundry_chemistry_recorded' and 'foundry_chemistry_approved'
-- audit rows from inside private.record_foundry_chemistry_test and
-- private.approve_foundry_chemistry_test. 20261201200700 replaced both functions
-- with private.write_foundry_chemistry / private.review_foundry_sample, which
-- never wrote audit rows, so every chemistry path (manual, spectrometer file,
-- edge-agent instrument, idempotent approved recording) lost its audit trail.
--
-- The evidence now comes from row triggers on the authoritative table, so any
-- current or future writer produces exactly one audit row per recorded sample
-- and one per approval. Idempotent replays return the existing row without an
-- insert and therefore add no audit row. Additive only; no data is changed.

create or replace function private.fs_audit_chemistry_evidence() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (new.company_id, coalesce(new.tested_by, auth.uid()), 'foundry_chemistry_recorded', 'foundry_chemistry_test', new.id,
      jsonb_build_object('batch_id', new.foundry_batch_id, 'specification_id', new.specification_id,
        'sample_stage', new.sample_stage, 'result', new.result));
  elsif old.approved_at is null and new.approved_at is not null then
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (new.company_id, coalesce(new.approved_by, auth.uid()), 'foundry_chemistry_approved', 'foundry_chemistry_test', new.id,
      jsonb_build_object('batch_id', new.foundry_batch_id, 'specification_id', new.specification_id,
        'result', new.result, 'concession', new.concession_reason is not null));
  end if;
  return null;
end;
$$;
revoke all on function private.fs_audit_chemistry_evidence() from public, anon, authenticated;

drop trigger if exists fs_chemistry_audit_insert on public.foundry_chemistry_tests;
create trigger fs_chemistry_audit_insert after insert on public.foundry_chemistry_tests
  for each row execute function private.fs_audit_chemistry_evidence();

drop trigger if exists fs_chemistry_audit_approval on public.foundry_chemistry_tests;
create trigger fs_chemistry_audit_approval after update of approved_at on public.foundry_chemistry_tests
  for each row execute function private.fs_audit_chemistry_evidence();
