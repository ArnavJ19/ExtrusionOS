-- QC reversal (Phase 4) admits only a status change on the reversed approval. Two later capture triggers broke that:
--  * the inspection identity trigger (20261124120000) re-stamped the inspector on every status change, so a reversal by
--    a different QA user rewrote the original inspector and the reversal was refused;
--  * the subject capture (20261202100100) backfills die, press, plan and specification on the first update of an
--    approval recorded before it existed, which a reversal also tripped over.
-- The identity trigger no longer stamps a reversal (the reversal record carries who reversed it), and the reversal guard
-- tolerates the one-time subject backfill of an older approval. Function bodies only; triggers and grants unchanged.

do $identity$
declare definition text := pg_get_functiondef('private.fs_capture_inspection_identity()'::regprocedure);
  anchor text := 'if tg_op = ''INSERT'' or new.status is distinct from old.status then';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Review the existing inspection identity trigger'; end if;
  execute replace(definition, anchor, 'if tg_op = ''INSERT'' or (new.status is distinct from old.status and new.status <> ''reversed'') then');
end
$identity$;

create or replace function private.olo_guard_quality_reversal() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_ignore text[];
begin
  if tg_op = 'DELETE' then
    if old.status = 'reversed' or old.reversal_id is not null then raise exception 'Reversed QC records and their reversal records are evidence and cannot be deleted' using errcode = '23514'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status = 'reversed' then raise exception 'Only the QC reversal action marks an approval reversed' using errcode = '42501'; end if;
    if new.reversal_id is not null and not private.qc_reversal_authorized(null, new.reversal_id) then
      raise exception 'QC reversal records must use the QC reversal action' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.reversal_id is distinct from old.reversal_id then raise exception 'The reversal link of a QC record cannot be changed' using errcode = '42501'; end if;
  if old.status = 'reversed' then raise exception 'A reversed QC approval is final; its reversal record carries the correction' using errcode = '23514'; end if;
  if new.status = 'reversed' then
    if old.status <> 'approved' or not private.qc_reversal_authorized(old.id, null) then
      raise exception 'Only the QC reversal action marks an approval reversed' using errcode = '42501';
    end if;
    v_ignore := array['status','updated_at'];
    -- An approval recorded before the subject capture gets its subject filled once, on this first update.
    if old.subject_captured_at is null then
      v_ignore := v_ignore || array['subject_captured_at','inspection_plan_id','specification_revision_id','die_id','press_id','inspector_user_id'];
    end if;
    if (to_jsonb(new) - v_ignore) is distinct from (to_jsonb(old) - v_ignore) then
      raise exception 'Reversing an approval changes only its status; the recorded values stay as they were' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.olo_guard_quality_reversal() from public, anon, authenticated;

-- The FS quality evidence rewrite of the plan-approval guard (20261202100100) dropped the Phase 4 exemption: the
-- retained part of a partly reversed approval carries the earlier approval (its plan results stay on the original
-- record), so it is not re-tested against the plan. Restored; everything else is the FS body as it was.
create or replace function private.guard_inspection_plan_approval() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare evaluation jsonb;
begin
  if new.status <> 'approved' or (tg_op = 'UPDATE' and old.status = 'approved') or new.resolution_id is not null then return new; end if;
  if tg_op = 'INSERT' and new.reversal_id is not null and private.qc_reversal_authorized(null, new.reversal_id) then return new; end if;
  if tg_op = 'INSERT' then
    if new.inspection_plan_id is not null then
      raise exception 'Record the inspection plan results before approving this inspection' using errcode = '23514';
    end if;
    return new;
  end if;
  evaluation := private.inspection_plan_evaluation(new.id);
  if evaluation->>'state' in ('incomplete','fail') then
    raise exception 'Inspection cannot be approved: % missing and % out-of-limit results',
      evaluation->>'missing', evaluation->>'failed' using errcode = '23514';
  end if;
  return new;
end;
$$;
