begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Lock history is ordered by when the decision is recorded, after the company
-- lock is acquired, rather than by the transaction's potentially earlier start.
alter table public.accounting_period_locks alter column set_at set default clock_timestamp();

-- Legacy Settings can advance the books lock after the existing close checks.
-- Corrections use the period-specific approval window without moving that lock.
do $migration$
declare definition text := replace(pg_get_functiondef('private.set_books_locked_through(date,text)'::regprocedure),chr(13),'');
  anchor constant text := $text$  perform 1 from public.companies where id=c.company_id for update;
  if private.books_locked_through(c.company_id) is null or p_locked_through>private.books_locked_through(c.company_id) then$text$;
begin
  if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
    raise exception 'Review the installed legacy books close command before preserving its lock date';
  end if;
  execute replace(definition,anchor,$text$  perform 1 from public.companies where id=c.company_id for update;
  if p_locked_through<private.books_locked_through(c.company_id) then
    raise exception 'AP: Use Month close to request a correction window for the specific month. The books lock cannot move back.' using errcode='23514';
  end if;
  if private.books_locked_through(c.company_id) is null or p_locked_through>private.books_locked_through(c.company_id) then$text$);
end
$migration$;

commit;
