begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A dated financial entry read the books lock without waiting for a month close that was still being saved. It then
-- waited on the company foreign key and was recorded inside the month that had just closed. A correction could be
-- recorded in the same way after its reopen window was closed again or had expired.
--   Posting       takes the shared company lock first, then reads the books lock and the reopen window.
--   Month close   already takes the exclusive company lock, so the two now run one after the other.
--   Close again   takes the same exclusive lock before it ends the window.
--   Expiry        uses the actual time, not the time the transaction started.
-- FOR KEY SHARE is the lock the company foreign key already takes on insert, so ordinary postings do not block each
-- other. An update that neither changes the date nor removes the entry is still unaffected and takes no lock.
create or replace function private.ap_open_reopen(p_company uuid, p_day date)
returns uuid language sql volatile security definer set search_path = public, private as $$
  select r.id from public.period_reopen_requests r
  where r.company_id = p_company and r.status = 'approved' and r.period_month = date_trunc('month', p_day)::date and r.window_ends_at > clock_timestamp()
  order by r.decided_at desc limit 1
$$;
revoke all on function private.ap_open_reopen(uuid, date) from public, anon, authenticated;

-- Later migrations have amended these two functions, so change only the reviewed lines of the installed definitions.
do $migration$
declare
  v_fix record; v_def text;
begin
  for v_fix in
    select * from (values
      (1, 'private.enforce_accounting_period_lock()',
       $a$  v_lock date := private.books_locked_through(v_company);$a$,
       $b$  v_lock date;$b$),
      (2, 'private.enforce_accounting_period_lock()',
       $a$  if v_lock is null then return case when tg_op = 'DELETE' then old else new end; end if;
$a$, ''),
      (3, 'private.enforce_accounting_period_lock()',
       $a$  -- The closed date this operation touches, if any.
$a$,
       $b$  if tg_op = 'UPDATE' and v_new is not distinct from v_old
    and not ((to_jsonb(old) ->> 'deleted_at') is null and (to_jsonb(new) ->> 'deleted_at') is not null) then return new; end if;
  -- Wait for a close or reclose in progress, then read its committed result.
  perform 1 from public.companies where id = v_company for key share;
  v_lock := private.books_locked_through(v_company);
  if v_lock is null then return case when tg_op = 'DELETE' then old else new end; end if;
  -- The closed date this operation touches, if any.
$b$),
      (4, 'private.ap5_previous_period(text,jsonb)',
       $a$    update public.period_reopen_requests set status = 'closed', closed_at = now()
$a$,
       $b$    perform 1 from public.companies where id = c.company_id for update;
    update public.period_reopen_requests set status = 'closed', closed_at = clock_timestamp()
$b$)
    ) f(step, target, old_text, new_text) order by step
  loop
    v_def := replace(pg_get_functiondef(v_fix.target::regprocedure), E'\r\n', E'\n');
    if length(v_def) - length(replace(v_def, v_fix.old_text, '')) <> length(v_fix.old_text) then
      raise exception 'Review the installed % before serializing period postings (step %)', v_fix.target, v_fix.step;
    end if;
    execute replace(v_def, v_fix.old_text, v_fix.new_text);
  end loop;
end
$migration$;

commit;
